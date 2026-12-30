// An element that comes or goes has the ones after it styled again. Those that
// look as they did keep their style, and so their boxes: a log that drops its
// oldest row isn't laid out again. What has rules of its own, such as a
// placeholder, still has to be new. KS_HOST names a native host; without it the
// Node host runs. --chromium checks the expected styles.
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
  // What the last element of the list has before and after a change.
  const cases = {
    'a rule that goes by the element before': ['.a+.b{padding:7px}', '<p class=a></p><p class=b></p>', 'list.firstChild.remove()', null, 'paddingTop', '7px', '0px'],
    'the same style from another rule': ['.a+.b{padding:7px}.b:first-child{padding:7px}', '<p class=a></p><p class=b></p>', 'list.firstChild.remove()', null, 'paddingTop', '7px', '7px'],
    'only a placeholder': ['input:first-child::placeholder{color:rgb(255, 0, 0)}input::placeholder{color:rgb(0, 0, 255)}', '<p></p><input placeholder=a>', 'list.firstChild.remove()', '::placeholder', 'color', 'rgb(0, 0, 255)', 'rgb(255, 0, 0)'],
    'only a selection': ['p:first-child::selection{color:rgb(255, 0, 0)}p::selection{color:rgb(0, 0, 255)}', '<p></p><p>a</p>', 'list.firstChild.remove()', '::selection', 'color', 'rgb(0, 0, 255)', 'rgb(255, 0, 0)'],
    'only what is before it': ['p+p::before{content:"a"}p::before{content:"b"}', '<p></p><p>a</p>', 'list.firstChild.remove()', '::before', 'content', '"a"', '"b"'],
    'only what would be before it': ['p+p::before{color:rgb(255, 0, 0)}p::before{color:rgb(0, 0, 255)}', '<p></p><p>a</p>', 'list.firstChild.remove()', '::before', 'color', 'rgb(255, 0, 0)', 'rgb(0, 0, 255)'],
    'a variable for what is in it': ['.a+.b{--v:7px}.b{--v:3px}b{display:block;padding:var(--v)}', '<p class=a></p><p class=b><b></b></p>', 'list.firstChild.remove()', 'b', 'paddingTop', '7px', '3px'],
    'what is in it only': ['.a+.b b{color:rgb(255, 0, 0)}b{color:rgb(0, 0, 255)}', '<p class=a></p><p class=b><b></b></p>', 'list.firstChild.remove()', 'b', 'color', 'rgb(255, 0, 0)', 'rgb(0, 0, 255)'],
    'a counter': ['p+p{counter-increment:n 4}', '<p></p><p>a</p>', 'list.firstChild.remove()', null, 'counterIncrement', 'n 4', 'none'],
  };
  for (const doctype of ['<!doctype html>', '']) {
    for (const [name, [css, html, change, part, property, ...wanted]] of Object.entries(cases)) {
      await page.setContent(`${doctype}<style>p{margin:0}${css}</style><div id=list>${html}</div>`);
      const got = await page.evaluate(([change, part, property]) => {
        const list = document.getElementById('list'), last = part === 'b' ? list.querySelector('b') : list.lastChild;
        const read = () => (list.offsetHeight, getComputedStyle(last, part === 'b' ? null : part)[property]);
        const was = read();
        new Function('list', change)(list);
        return [was, read()];
      }, [change, part, property]);
      assert.deepEqual(got, wanted, `${name}${doctype ? '' : ', without a doctype'}`);
    }
    // Check geometry apart from timing. After each rotation a different row
    // must lose its border and change the size inherited by its child.
    const item = '<div class=row><span></span></div>';
    await page.setContent(`${doctype}<style>
      .row{--h:8px}.row:first-child{--h:14px}.row+.row{border-top:1px solid}
      .row span{display:block;height:var(--h)}
    </style><main>${item.repeat(200)}</main>`);
    const sizes = await page.evaluate(() => {
      const list = document.querySelector('main');
      const read = () => [list.offsetHeight, list.firstChild.offsetHeight, list.lastChild.offsetHeight];
      const result = [read()];
      for (let i = 0; i < 3; i++) {
        list.append(list.firstChild);
        result.push(read());
      }
      return result;
    });
    assert.deepEqual(sizes, Array.from({length: 4}, () => [14 + 199 * 9, 14, 9]), 'rotating rows ' + doctype);
  }
  if (!reference) {
    for (const doctype of ['<!doctype html>', '']) {
      const row = `<div class=row>${'<b>a</b>'.repeat(40)}</div>`;
      await page.setContent(`${doctype}<style>.row{display:flex}.row+.row{border-top:1px solid}</style><div id=list>${row.repeat(200)}</div>`);
      const [all, both, first] = await page.evaluate(() => {
        const list = document.getElementById('list'), last = list.lastChild;
        const time = f => { const times = []; for (let i = 0; i < 15; i++) { const from = performance.now(); f(i); list.offsetHeight; times.push(performance.now() - from); } return times.sort((a, b) => a - b)[7]; };
        list.offsetHeight;
        return [time(i => list.style.width = `${400 + i}px`), time(() => { list.append(last.cloneNode(true)); list.firstChild.remove(); }), time(() => list.prepend(last.cloneNode(true)))];
      });
      console.log(`${doctype ? 'with' : 'without'} a doctype: a row at each end ${both.toFixed(1)} ms, one more at the top ${first.toFixed(1)}, a new layout ${all.toFixed(1)}`);
      assert.ok(both < all * 0.65, `a row at each end takes ${both.toFixed(1)} ms, a new layout ${all.toFixed(1)}`);
      assert.ok(first < all * 0.65, `a row at the top takes ${first.toFixed(1)} ms, a new layout ${all.toFixed(1)}`);
    }
  }
  console.log('ok styles that stay');
  await browser.close();
} finally {
  if (host) { host.kill(); await exited; }
}
