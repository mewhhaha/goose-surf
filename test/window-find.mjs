// window.find() selects the next place where the page shows a text, from the
// selection on.
// KS_HOST names a native host; without it the Node host runs. --chromium compares.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');

let host, exited, browser;
if (process.argv.includes('--chromium')) browser = await chromium.launch({executablePath: process.env.CHROMIUM});
else {
  const native = process.env.KS_HOST;
  host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
    {stdio: ['ignore', 'pipe', 'inherit']});
  exited = once(host, 'exit');
}
try {
  if (host) {
    const [line] = await once(host.stdout, 'data');
    browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  }
  const page = await browser.newPage();
  // Each search gives its answer and what is selected after it.
  const find = async (html, searches, before = '') => {
    await page.setContent('<!doctype html><body>' + html);
    return page.evaluate(([searches, before]) => {
      if (before) getSelection().setBaseAndExtent(a.firstChild, before[0], a.firstChild, before[1]);
      return searches.map(search => {
        const found = find(...search), s = getSelection();
        const at = n => n.parentNode.id + [...n.parentNode.childNodes].indexOf(n);
        return found && `${at(s.anchorNode)}:${s.anchorOffset} ${at(s.focusNode)}:${s.focusOffset}`;
      });
    }, [searches, before]);
  };
  const two = '<p id=a>one needle two needle</p><p id=b>a Needle x</p>', first = 'a0:4 a0:10', second = 'a0:15 a0:21', third = 'b0:2 b0:8';
  const n = 'needle';
  assert.deepEqual(await find(two, [[n], [n], [n], [n], ['zzz'], ['']]), [first, second, third, false, false, false]);
  assert.deepEqual(await find(two, [[n, true], [n, true], [n, true]]), [first, second, false], 'case');
  assert.deepEqual(await find(two, [[n, false, true]]), [false], 'backwards from the start');
  assert.deepEqual(await find(two, Array(4).fill([n, false, false, true])), [first, second, third, first], 'around');
  assert.deepEqual(await find(two, Array(4).fill([n, false, true, true])), [third, second, first, third], 'backwards and around');
  assert.deepEqual(await find(two, [[n]], [6, 6]), [second], 'from a caret');
  assert.deepEqual(await find(two, [[n, false, true]], [20, 20]), [first], 'backwards from a caret');
  assert.deepEqual(await find(two, [[n]], [0, 12]), [second], 'from the end of the selection');
  assert.deepEqual(await find('<p id=a>needles needle xneedle', [[n, false, false, false, true], [n, false, false, false, true]]), ['a0:8 a0:14', false], 'whole words');
  assert.deepEqual(await find('<p id=a>nee<b id=b>dl</b>e', [[n]]), ['a0:0 a2:1'], 'in parts');
  assert.deepEqual(await find('<p id=a>nee</p><p id=b>dle', [[n], ['nee dle']]), [false, false], 'not over paragraphs');
  assert.deepEqual(await find('<p id=a>nee  \n dle&nbsp;x', [['nee dle x'], ['nee  dle']]), ['a0:0 a0:12', false], 'spaces');
  assert.deepEqual(await find('<p style="display:none">needle</p><p style="visibility:hidden">needle</p><p id=a>needle', [[n], [n]]), ['a0:0 a0:6', false], 'only what shows');
  assert.deepEqual(await find('<p id=a>caf\u00e9 cafe', [['cafe'], ['cafe'], ['cafe', true, true]]), ['a0:0 a0:4', 'a0:5 a0:9', false], 'accents');
  assert.deepEqual(await find('<p id=a>I\u2019m nee&shy;dle', [["I'm"], [n]]), ['a0:0 a0:3', 'a0:4 a0:11'], 'quotes and soft hyphens');
  assert.deepEqual(await find('<p id=a>aaaaa', [['aa'], ['aa'], ['aa']]), ['a0:0 a0:2', 'a0:2 a0:4', false], 'no overlap');
  await page.setContent('<!doctype html><div style="height:5000px"></div><p>needle');
  assert.deepEqual(await page.evaluate(() => [find('needle'), scrollY > 0, String(getSelection()), find.length, find()]), [true, true, 'needle', 0, false]);
  console.log('ok window.find()');
} finally {
  await browser?.close().catch(() => {});
  host?.kill();
  await Promise.race([exited, delay(5000, undefined, {ref: false})]);
}
