// Sizes of tracks and items in small grids, as in Chromium.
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
// The style of the grid and of its items, then the size of the grid and the
// place and size of each item.
const cases = [
  // A high item over a max-content row and rows of at least 10px makes the first one grow.
  ['grid-template-rows:max-content;grid-auto-rows:minmax(10px,auto)', ['grid-row:1/span 3;height:60px', 'grid-area:1/2'],
    '300 60, 0 0 150 60, 150 0 150 40'],
  ['grid-template-columns:max-content minmax(10px,auto) 1fr', ['grid-column:1/span 2;width:90px', 'grid-row:2'],
    '300 40, 0 0 90 20, 0 20 80 20'],
  ['grid-template-rows:minmax(10px,auto) min-content', ['grid-row:1/span 2;height:60px', 'grid-area:1/2', 'grid-area:2/2'],
    '300 70, 0 0 150 60, 150 0 150 20, 150 20 150 50'],
  // A second track of at most max-content or min-content does grow first, as in
  // css/css-grid/grid-model/grid-gutters-and-flex-content-001.html of WPT, unlike in Chromium.
  ['width:100px;column-gap:19px;grid-template-columns:min-content minmax(20px,min-content) 2fr',
    ['grid-column:2/span 2', 'grid-area:2/1/auto/span 2;width:40px', 'grid-area:3/1;width:0;height:0'],
    '100 60, 19 0 81 20, 0 20 40 40, 0 60 0 0'],
  ['width:100px;column-gap:19px;grid-template-columns:max-content minmax(20px,max-content) 1fr',
    ['grid-column:2/span 2', 'grid-area:2/1/auto/span 2;width:90px', 'grid-area:3/1;width:0;height:0'],
    '100 40, 19 0 90 20, 0 20 90 20, 0 40 0 0'],
  // fit-content() tracks grow past what their own items need, up to their argument.
  ['grid-template-columns:fit-content(80px) 20px', ['width:10px', 'grid-column:span 2'],
    '300 60, 0 0 10 40, 0 40 72.3 20'],
  ['grid-template-columns:fit-content(40px) 20px', ['width:10px', 'grid-column:span 2'],
    '300 80, 0 0 10 40, 0 40 60 40'],
  ['grid-template-columns:fit-content(50px) fit-content(40px) 5px', ['width:10px', 'grid-column:span 3'],
    '300 60, 0 0 10 40, 0 40 72.3 20'],
  ['grid-template-columns:fit-content(80px) min-content 20px', ['width:10px', 'width:10px', 'grid-column:span 3'],
    '300 60, 0 0 10 40, 42.3 0 10 40, 0 40 72.3 20'],
  ['grid-template-columns:fit-content(80px) max-content 20px', ['width:10px', 'width:10px', 'grid-column:span 3'],
    '300 60, 0 0 10 40, 10 0 10 40, 0 40 72.3 20'],
  // A grid without explicit tracks ends with its last item.
  ['gap:5px', ['grid-row:-4'],
    '300 20, 0 0 300 20'],
  ['grid-auto-rows:60px', ['grid-row:auto/-3'],
    '300 60, 0 0 300 60'],
  ['', ['grid-column:auto/-3'],
    '300 20, 0 0 300 20'],
  ['', ['grid-column:auto/-2', ''],
    '300 20, 0 0 150 20, 150 0 150 20'],
  ['gap:5px;grid-auto-flow:column', ['', 'grid-area:auto/1/-4'],
    '300 45, 0 25 300 20, 0 0 300 20'],
  ['gap:5px;grid-template-rows:20px', ['grid-row:-4'],
    '300 50, 0 0 300 20'],
  // An item with a ratio gets its width from its row in a second look at the columns.
  ['grid-template-columns:auto auto', ['aspect-ratio:2'],
    '300 93.1, 0 0 243.1 121.5'],
  ['grid-template-columns:auto auto', ['aspect-ratio:2', ''],
    '300 75, 0 0 188.9 94.4, 188.9 0 111.1 94.4'],
  ['grid-template-columns:auto auto;align-items:start', ['aspect-ratio:2'],
    '300 93.1, 0 0 186.1 93.1'],
  ['grid-template-columns:auto auto;align-items:stretch', ['aspect-ratio:2', 'height:90px'],
    '300 90, 0 0 203.9 101.9, 203.9 0 96.1 90'],
  ['grid-template-columns:min-content', ['aspect-ratio:2'],
    '300 40, 0 0 80 40'],
  ['grid-template-columns:min-content;justify-items:start', ['aspect-ratio:2', 'height:50px'],
    '300 90, 0 0 76.1 38.1, 0 38.1 72.3 50'],
  ['grid-template-columns:auto auto;height:100px', ['aspect-ratio:2'],
    '300 100, 0 0 250 125'],
  ['grid-template-columns:auto auto;grid-auto-rows:60px;justify-items:end', ['aspect-ratio:2'],
    '300 60, 90 0 120 60'],
  ['grid-template-columns:auto auto;grid-template-rows:20%', ['aspect-ratio:2', '', 'aspect-ratio:2'],
    '300 150, 0 0 188.9 94.4, 188.9 0 111.1 30, 0 30 188.9 94.4'],
  ['grid-template-rows:20% 1fr;grid-template-columns:auto auto', ['aspect-ratio:2'],
    '300 93.1, 0 0 243.1 121.5'],
  ['height:200px;align-content:space-between;grid-auto-columns:auto', ['grid-row:span 2;aspect-ratio:2', 'grid-row:3'],
    '300 200, 0 0 330 165, 0 180 330 20'],
  ['display:inline-grid', ['aspect-ratio:2'],
    '80 40, 0 0 80 40'],
  ['display:inline-grid', ['aspect-ratio:2;width:50%'],
    '80 40, 0 0 40 40'],
  ['display:inline-grid;height:100px', ['aspect-ratio:2', 'aspect-ratio:2'],
    '100 100, 0 0 100 50, 0 50 100 50'],
  ['display:inline-grid;grid-auto-rows:60px;justify-items:end', ['aspect-ratio:2'],
    '120 60, 0 0 120 60'],
  ['display:inline-grid;grid-template-columns:auto auto', ['aspect-ratio:2', 'height:100px', 'aspect-ratio:2;margin-top:auto'],
    '272.3 168.1, 0 0 200 100, 200 0 72.3 100, 0 100 200 100'],
];
try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  await page.setContent(`<!doctype html><style>
    body { margin: 0; font: 20px/20px monospace }
    p { margin: 0 }
  </style>`);
  const got = await page.evaluate(cases => cases.map(([style, items]) => {
    document.body.innerHTML = `<main style="display: grid; width: ${style.includes('inline') ? 'auto' : '300px'}; ${style}">${
      items.map(s => `<p style="${s}">one by</p>`).join('')}</main>`;
    const main = document.querySelector('main'), o = main.getBoundingClientRect();
    return [[o.width, o.height], ...[...main.children].map(e => {
      const r = e.getBoundingClientRect();
      return [r.x - o.x, r.y - o.y, r.width, r.height];
    })];
  }), cases);
  const wrong = cases.flatMap(([style, items, want], i) =>
    want.split(', ').every((box, j) => box.split(' ').every((v, k) => Math.abs(v - got[i][j][k]) < 0.2)) ? [] :
      [`${style} {${items.join('} {')}}: ${got[i].map(b => b.map(v => +v.toFixed(1)).join(' ')).join(', ')} instead of ${want}`]);
  assert.deepEqual(wrong, []);

  // Items with a ratio have their columns measured again by the rows. Grids
  // in such items must not double that at each level.
  const slower = await page.evaluate(() => {
    const time = (levels, copies) => {
      let html = 'text';
      for (let i = 0; i < levels; i++) html = `<div style="display:inline-grid"><div style="aspect-ratio:2">${html}</div><i>x</i></div>`;
      document.body.innerHTML = html.repeat(copies);
      const start = performance.now();
      for (let i = 0; i < 10; i++) { document.body.style.fontSize = 14 + i + 'px'; document.body.offsetHeight; }
      return performance.now() - start;
    };
    const best = (...a) => Math.min(...[1, 2, 3, 4, 5].map(() => time(...a)));
    return best(12, 10) / best(4, 30);
  });
  // As many grids each time. With twice the work at each level it is over 80.
  assert.ok(slower < 12, `12 levels take ${slower.toFixed(1)} times as long as the same grids in 4 levels`);
  await browser.close();
} finally {
  host.kill();
  await exited;
}
console.log(`PASS ${cases.length} grids on the ${native ? 'native' : 'Node'} host`);
