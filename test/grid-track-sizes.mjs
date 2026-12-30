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
  await browser.close();
} finally {
  host.kill();
  await exited;
}
console.log(`PASS ${cases.length} grids on the ${native ? 'native' : 'Node'} host`);
