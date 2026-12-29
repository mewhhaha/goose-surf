// Plain blocks are laid out in place after a change without a doctype too, in
// the time of what changed. What that leaves is compared with a new layout of
// the page, for the percentage heights and the least height of body that only
// such pages have, and for random pages. KS_HOST names a native host; without
// it the Node host runs. --chromium checks the expected sizes.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const reference = process.argv.includes('--chromium');
const native = process.env.KS_HOST;
const host = reference ? null : spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = host && once(host, 'exit');
try {
  const browser = reference ? await chromium.launch({executablePath: process.env.CHROMIUM})
    : await chromium.connectOverCDP(/ws:\S+/.exec(String((await once(host.stdout, 'data'))[0]))[0]);
  const page = await browser.newPage({viewport: {width: 600, height: 500}});
  await page.addInitScript(() => {
    // The boxes of all elements, and then of a page that is laid out from nothing.
    globalThis.sizes = () => [...document.body.querySelectorAll('*'), document.body, document.documentElement].map(e => {
      const r = e.getBoundingClientRect();
      return `${e.id || e.localName} ${[r.x, r.y, r.width, r.height].map(v => Math.round(v * 100) / 100)}`;
    });
    globalThis.fresh = () => {
      document.documentElement.style.display = 'none';
      document.documentElement.offsetHeight;
      document.documentElement.style.display = '';
      return sizes();
    };
  });
  await page.goto('about:blank');
  // Name, page, and steps with the height of #x after each.
  const cases = [
    ['body fills the page', '<body id=x><p id=t>a</p>', [['t.style.height="700px"', 700], ['t.style.height="20px"', 484 - 16], ['t.style.height="600px"', 600]]],
    ['a percentage of the page', '<div><div id=t>a</div><div id=x style="height:50%">b</div></div>', [['t.textContent="other"', 242], ['t.style.height="50px"', 242]]],
    ['a percentage of a height that goes', '<div id=t style="height:200px"><div><div id=x style="height:50%">b</div></div></div>', [['t.style.height="100px"', 50], ['t.style.height="auto"', 242], ['t.style.height="484px"', 242], ['t.style.height="50px"', 25]]],
    ['a percentage of body', '<body><div id=x style="height:50%">b</div>', [['document.body.style.height="300px"', 150], ['document.body.style.height=""', 242]]],
    ['a table', '<div id=t style="height:200px"><table id=x cellpadding=0 cellspacing=0 height=50%><tr><td>b</table></div>', [['t.style.height="100px"', 50], ['t.style.height="300px"', 150]]],
    ['with a length added, of a height that comes', '<div id=t><div id=x style="height:calc(50% + 10px)">b</div><div>c</div></div>', [['t.style.height="484px"', 252]]],
    ['with a length added', '<div id=t style="height:484px"><div id=x style="height:calc(50% + 10px)">b</div></div>', [['t.style.height="300px"', 160], ['t.style.height="100px"', 60], ['t.style.height="484px"', 252]]],
  ];
  for (const [name, html, steps] of cases) {
    await page.setContent(`<style>p{margin:16px 0}</style>${html}`);
    for (const [k, [step, wanted]] of steps.entries()) {
      const [height, now, all] = await page.evaluate(step => {
        sizes();
        eval(step);
        const now = sizes();
        return [document.getElementById('x').getBoundingClientRect().height, now, fresh()];
      }, step);
      assert.equal(height, wanted, `${name}, step ${k + 1}: ${step}`);
      assert.deepEqual(now, all, `${name}, step ${k + 1}: ${step}`);
    }
  }

  if (!reference) {
    for (let seed = 1; seed <= 60; seed++) {
      const wrong = await page.evaluate(seed => {
        let s = seed * 7919;
        const n = m => (s = (s * 1103515245 + 12345) & 0x7fffffff, (s >> 8) % m), pick = (...a) => a[n(a.length)];
        const height = () => pick('auto', '50%', '50%', '100%', '30px', '484px', 'calc(50% + 7px)');
        const style = () => pick('', '', `height:${height()}`, `height:${height()};padding:${n(9)}px`, `min-height:${height()}`, `max-height:${pick('50%', '20px')}`, `margin:${n(20)}px 0`, `width:${pick('50%', '200px')}`, 'overflow:hidden', 'line-height:30px');
        const make = d => d > 4 || !n(3) ? pick('text', 'some <b>bold</b> text', '<b></b>', '<img width=20 height=10>')
          : Array.from({length: 1 + n(3)}, () => pick(`<div style="${style()}">${make(d + 1)}</div>`, `<div style="${style()}">${make(d + 1)}</div>`, `<p style="${style()}">${make(d + 1)}</p>`, d < 3 ? `<table height=${pick('50%', '40')}><tr><td height=${pick('50%', '20')}>${make(d + 2)}</table>` : '')).join('');
        document.open();
        document.write(`${n(4) ? '' : '<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN" "http://www.w3.org/TR/html4/loose.dtd">'}<body style="${style()}">${make(0)}`);
        document.close();
        sizes();
        for (let k = 0; k < 8; k++) {
          const all = [...document.body.querySelectorAll('div,p'), document.body], e = all[n(all.length)];
          const step = pick(() => e.style.height = height(), () => e.style.height = height(), () => e.style.width = pick('', '50%', '90px'), () => e.style.padding = `${n(9)}px`, () => e.append(` more ${k}`), () => e.style.marginTop = `${n(30)}px`,
            () => { const w = document.createTreeWalker(e, 4).nextNode(); if (w) w.data = 'word '.repeat(n(60)); });
          step();
          const now = sizes(), all2 = fresh(), at = now.findIndex((v, i) => v !== all2[i]);
          if (at >= 0) return `step ${k} (${step}): ${now[at]}, laid out from nothing ${all2[at]}\n${document.documentElement.outerHTML}`;
        }
        return '';
      }, seed);
      assert.equal(wrong, '', `random page ${seed}`);
    }
  }

  // One of 2,000 blocks changes, beside a new layout of all.
  const large = await browser.newPage();
  await large.setContent(`<div id=list>${'<div>some text of a message</div>'.repeat(2000)}</div>`);
  const [all, ...few] = await large.evaluate(() => {
    const row = document.getElementById('list').children[1000], text = row.lastChild;
    const time = f => {
      const times = [];
      for (let k = 0; k < 7; k++) { const start = performance.now(); f(k); document.body.offsetHeight; times.push(performance.now() - start); }
      return times.sort((a, b) => a - b)[3];
    };
    return [time(k => document.body.style.fontSize = `${10 + k}px`), time(k => text.data = ` text ${k}`), time(k => row.style.height = `${20 + k}px`), time(k => row.style.width = `${200 + k}px`)];
  });
  if (!reference) {
    for (const [k, name] of ['a text', 'a height', 'a width'].entries()) {
      assert(few[k] < all / 5, `${name} takes ${few[k].toFixed(2)} ms, the whole page ${all.toFixed(2)}`);
    }
  }
  await browser.close();
  console.log(`ok layout without a doctype: ${few.map(t => t.toFixed(2)).join(' ')} ms, the whole page ${all.toFixed(2)}`);
} finally {
  if (host) { host.kill(); await exited; }
}
