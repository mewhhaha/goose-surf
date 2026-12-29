// Without a doctype a change lays out the boxes that it reaches and keeps the
// others, as on other pages. A share of a height can be of a box further out
// there, so what is kept also has to go by where the height is from. Small pages
// with known sizes, then random ones against a layout from nothing. KS_HOST
// names a native host; without it the Node host runs. --chromium checks the
// known sizes. --seed 100 --pages 50 tries other pages.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {parseArgs} from 'node:util';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const {values: opt} = parseArgs({options: {chromium: {type: 'boolean'}, seed: {type: 'string', default: '1'}, pages: {type: 'string', default: '60'}}});
const reference = opt.chromium;
const native = process.env.KS_HOST;
const host = reference ? null : spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = host && once(host, 'exit');
try {
  const browser = reference ? await chromium.launch({executablePath: process.env.CHROMIUM})
    : await chromium.connectOverCDP(/ws:\S+/.exec(String((await once(host.stdout, 'data'))[0]))[0]);
  const page = await browser.newPage({viewport: {width: 600, height: 500}});
  // The height of the paragraph in a box that gets this height, in a body of 200px.
  const wanted = {
    'height:calc(50% + 10px)': [['100%', 110], ['60px', 40], ['200px', 110]],
    'min-height:calc(20% + 1px)': [['100%', 41], ['60px', 40], ['200px', 41]],
    'max-height:calc(5% + 1px)': [['100%', 11], ['60px', 4], ['200px', 11]],
    'height:50%': [['100%', 100], ['auto', 100], ['60px', 30], ['auto', 100]],
    'height:-webkit-fill-available': [['100%', 200], ['auto', 40], ['200px', 200]],
  };
  for (const [style, steps] of Object.entries(wanted)) {
    await page.setContent(`<body style="height:200px;margin:0"><i style="display:flex">a</i><div id=t><p style="margin:0;line-height:20px;${style}">a<br>b</p></div><section style="display:flex">b</section>`);
    for (const [height, size] of steps) {
      assert.equal(await page.evaluate(height => {
        const t = document.getElementById('t');
        t.offsetHeight;
        t.style.height = height;
        return t.firstChild.offsetHeight;
      }, height), size, `${style} in a box of ${height}`);
    }
  }
  if (!reference) {
    for (let seed = +opt.seed; seed < +opt.seed + +opt.pages; seed++) {
      await page.setContent('');
      const wrong = await page.evaluate(seed => {
        let s = seed * 7919;
        const n = m => (s = (s * 1103515245 + 12345) & 0x7fffffff, (s >> 8) % m), pick = (...a) => a[n(a.length)];
        const height = () => pick('auto', 'auto', '50%', '100%', '60px', '200px', 'calc(50% + 7px)', '-webkit-fill-available');
        const style = () => pick('', '', '', `height:${height()}`, `height:${height()}`, `min-height:${height()}`, `display:flex;height:${height()}`, 'display:flex;flex-direction:column',
          'display:grid', 'overflow:hidden', 'position:relative', 'padding:5px', 'margin:9px 0', 'display:inline-block;width:50%', 'float:left;width:40%');
        const make = d => d > 4 || !n(3) ? pick('text', 'some <b>bold</b> text', '<i></i>') : Array.from({length: 1 + n(3)}, () => pick(`<div style="${style()}">${make(d + 1)}</div>`,
          `<p style="${style()}">${make(d + 1)}</p>`, d < 3 ? `<table height=50%><tr><td height=${pick('50%', '20')}>${make(d + 2)}</table>` : '')).join('');
        document.body.style.cssText = style();
        document.body.innerHTML = make(0);
        const look = () => [...document.querySelectorAll('*')].map(e => { const r = e.getBoundingClientRect(); return `${e.localName} ${e.style.cssText} ${r.x},${r.y},${r.width},${r.height} ${e.scrollHeight}`; });
        look();
        for (let i = 0; i < 12; i++) {
          const all = document.body.querySelectorAll('*'), e = all[n(all.length)] || document.body;
          const change = pick(() => e.style.height = height(), () => e.style.minHeight = height(), () => e.style.padding = pick('0', '4px'), () => e.append(` more ${i}`), () => e.style.cssText = style());
          change();
          const now = look();
          document.documentElement.style.display = 'none';
          document.body.offsetHeight;
          document.documentElement.style.display = '';
          const all2 = look(), at = all2.findIndex((x, k) => x !== now[k]);
          if (at >= 0) return `step ${i}: ${change}\n${now[at]}\n${all2[at]}\n${document.body.outerHTML}`;
        }
        return '';
      }, seed);
      assert.equal(wrong, '', `random page ${seed}`);
    }
    // One change among many rows takes a small part of the time of a new layout.
    await page.setContent(`<main>${'<div style="display:flex;padding:4px"><b>name</b><p>some text of a message</p></div>'.repeat(1500)}</main><p id=t>a</p>`);
    const [all, ...few] = await page.evaluate(() => {
      const t = document.getElementById('t'), main = document.querySelector('main');
      const time = f => { const list = []; for (let i = 0; i < 9; i++) { const from = performance.now(); f(i); document.body.offsetHeight; list.push(performance.now() - from); } return list.sort((a, b) => a - b)[4]; };
      document.body.offsetHeight;
      return [time(i => document.body.style.zoom = 1 + i % 2 / 10), time(i => main.children[700].lastChild.textContent = `text ${i}`), time(i => t.style.height = `${20 + i}px`), time(i => main.append(document.createElement('p')))];
    });
    for (const [i, name] of ['a text', 'a height', 'another paragraph'].entries()) assert.ok(few[i] < all * 0.4, `${name} takes ${few[i].toFixed(1)} ms, the whole page ${all.toFixed(1)}`);
    console.log(`ok boxes kept without a doctype (${opt.pages} random pages): ${few.map(ms => ms.toFixed(1)).join(' ')} ms, the whole page ${all.toFixed(1)}`);
  }
  await browser.close();
} finally {
  if (host) { host.kill(); await exited; }
}
