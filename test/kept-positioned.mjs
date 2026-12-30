// Boxes stay from one layout to the next in what is positioned too, and beside it:
// a change there takes a part of the time that the whole page takes, and gives
// what a layout from scratch gives. KS_HOST names a native host; without it the
// Node host runs.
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
  const page = await browser.newPage({viewport: {width: 640, height: 480}});
  const rows = '<div style="display: flex; padding: 4px"><b>name</b><p>some text of a message</p></div>'.repeat(1500);
  const bar = '<div style="display: flex"><div style="display: flex"><i>x</i><i>y</i></div><p id=t>a</p></div>';
  const pages = {
    'all in a positioned box': `<div style="position: absolute; inset: 0; overflow: auto"><main>${rows}</main>${bar}</div>`,
    'each row positioned': `<div style="position: relative; height: 90px">${bar}${rows.replaceAll('display: flex', 'position: absolute; top: 50px')}</div>`,
    'a positioned bar over the page': `<div style="position: absolute; top: 9px; left: 50%">${bar}</div><main style="display: flex; flex-direction: column">${rows}</main>`,
    'a fixed bar in a positioned box': `<div style="position: absolute; width: 90%"><div style="position: fixed; bottom: 0">${bar}</div><main>${rows}</main></div>`,
  };
  const wrong = [];
  for (const [name, html] of Object.entries(pages)) {
    await page.setContent(`<!doctype html><style>body { font: 14px/1.3 Arial }</style><body>${html}`);
    const [few, all, bad] = await page.evaluate(() => {
      const t = document.getElementById('t'), changes = [];
      const time = f => {
        const list = [];
        for (let i = 0; i < 9; i++) { const from = performance.now(); f(i); document.body.offsetHeight; list.push(performance.now() - from); }
        return list.sort((a, b) => a - b)[4];
      };
      const look = () => [...document.body.querySelectorAll('*')].map(e => { const r = e.getBoundingClientRect(); return [e.localName, r.x, r.y, r.width, r.height, e.scrollHeight].join(); });
      document.body.offsetHeight;
      const few = time(i => t.textContent = 'text ' + 'more '.repeat(i));
      for (const change of [() => t.style.padding = '9px', () => t.before(document.createElement('hr')), () => t.parentNode.style.width = '300px', () => t.parentNode.firstChild.append('longer'), () => t.remove()]) {
        change();
        const kept = look();
        // Nothing is kept of a page with columns, nor from it to the next.
        const x = document.createElement('div');
        x.style.cssText = 'columns: 2; position: absolute';
        document.documentElement.append(x);
        document.body.offsetHeight;
        x.remove();
        const fresh = look(), at = fresh.findIndex((s, i) => s !== kept[i]);
        if (at >= 0 || kept.length !== fresh.length) changes.push(`${change}: ${kept[at]}, from scratch ${fresh[at]}`);
        for (let i = 0; i < 20; i++) { document.body.firstChild.style.zIndex = i; document.body.offsetHeight; }
      }
      const all = time(i => document.body.style.zoom = 1 + (1 + i % 2) / 10);
      return [few, all, changes];
    });
    console.log(`${name}: a text ${few.toFixed(1)} ms, the whole page ${all.toFixed(1)} ms`);
    wrong.push(...bad.map(s => `${name}, ${s}`));
    if (few > all * 0.2) wrong.push(`${name}: a text takes ${few.toFixed(1)} ms, the whole page ${all.toFixed(1)} ms`);
  }
  // A size that a positioned box had before: its lines are those of that size too.
  for (const style of ['position: absolute', 'position: absolute; right: 0; display: flex', 'position: fixed; width: 50%']) {
    await page.setContent(`<!doctype html><style>body { margin: 0; font: 14px/18px Arial }</style><div style="position: relative; transform: scale(1)"><div style="left: 0; ${style}"><p style="margin: 0">one two three four five six seven eight nine ten</p></div></div>`);
    const lines = await page.evaluate(() => {
      const around = document.querySelector('div'), range = document.createRange();
      range.selectNodeContents(around.querySelector('p').firstChild);
      return [100, 300, 100, 300, 60, 100, 300].map(w => { around.style.width = w + 'px'; around.offsetHeight; return range.getClientRects().length; });
    });
    const once = {100: lines[0], 300: lines[1]};
    [100, 300, 100, 300, 60, 100, 300].forEach((w, i) => { if (w in once && lines[i] !== once[w]) wrong.push(`${style}: ${lines[i]} lines at ${w}px, ${once[w]} the first time`); });
  }
  // An item that is measured once more, after the grid it is in has its size, keeps what it has.
  await page.setContent('<!doctype html><body><div><div style="display: grid; position: absolute; width: max-content; height: 40px"><div style="height: 50%"><div id=t style="height: 50%">some words of text</div></div></div><div style="position: sticky"></div></div>');
  const high = await page.evaluate(() => document.getElementById('t').offsetHeight);
  if (high !== 10) wrong.push(`half of 50% of 40px is ${high}px`);
  const around = await page.evaluate(() => document.getElementById('t').parentNode.offsetHeight);
  if (around !== 20) wrong.push(`50% of 40px is ${around}px`);
  // The same for an item in an item of a grid.
  await page.setContent('<!doctype html><style>body { margin: 0; font: 14px/18px Arial }</style><body><div style="display: grid; position: absolute; min-width: 40%"><span id=a style="display: grid; aspect-ratio: 2 / 1"><p id=b style="margin: 0; display: inline-flex; width: max-content; height: 50%">seven nine</p></span></div><div style="position: sticky"></div>');
  const [outer, inner] = await page.evaluate(() => ['a', 'b'].map(id => document.getElementById(id).offsetHeight));
  if (Math.abs(inner * 2 - outer) > 1) wrong.push(`half of ${outer}px is ${inner}px`);
  // Where a positioned box stands in the text goes by whether it was inline, though its style is that of a block.
  await page.setContent('<!doctype html><style>body { margin: 0; font: 14px/18px Arial }</style><body><div>some words of text<div id=t style="position: fixed; display: flex"></div></div>');
  const stands = await page.evaluate(() => {
    const t = document.getElementById('t');
    return ['flex', 'inline-flex', 'flex', 'inline-block', 'block'].map(d => { t.style.display = d; const {x, y} = t.getBoundingClientRect(); return x > 50 && y === 0 ? 'after' : x === 0 && y === 18 ? 'below' : `at ${x}, ${y}`; }).join(' ');
  });
  if (stands !== 'below after below after below') wrong.push(`a fixed box stands ${stands} the text`);
  assert.deepEqual(wrong, [], wrong.join('\n'));
  await browser.close();
  console.log('ok');
} finally {
  host.kill();
  await exited;
}
