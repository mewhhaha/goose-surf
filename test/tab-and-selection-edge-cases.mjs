// Wave 2 regression checks:
// 1. Popover opener inside scrollable container holding a shadow host falls
//    back to tabOrder() instead of swallowing stopAt() === undefined.
// 2. tabindex="0x10" parses as decimal 0 consistently on fast path and oracle.
// 3. Selection character/line movement does not step into elements directly
//    under <html> outside <body>.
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

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();

  // 1. Popover opener is a scrollable container holding a shadow host.
  const tabPopover = async oracle => {
    await page.setContent(`<!doctype html>
      <style>#sc { overflow: auto; height: 40px; width: 80px; } #sc > .tall { height: 200px; }</style>
      <button id="mover">move</button>
      <div id="sc">
        <div class="tall"></div>
        <div id="pop_moved" popover="manual"><div id="host"></div></div>
      </div>
      <div id="pop1" popover="manual"><button id="p1">p1</button></div>
      <div id="pop2" popover="manual"><button id="p2">p2</button></div>
      <button id="after"${oracle ? ' focusgroup="none"' : ''}>after</button>`);
    await page.evaluate(() => {
      document.getElementById('host').attachShadow({mode: 'open'}).innerHTML = '<span>plain</span>';
      document.getElementById('pop_moved').showPopover({source: document.getElementById('mover')});
      const sc = document.getElementById('sc');
      document.getElementById('pop1').showPopover({source: sc});
      document.getElementById('pop2').showPopover({source: sc});
      document.getElementById('p1').focus();
    });
    await page.keyboard.press('Tab');
    return page.evaluate(() => document.activeElement?.id || null);
  };
  const fastPop = await tabPopover(false);
  const oraclePop = await tabPopover(true);
  assert.equal(fastPop, 'p2');
  assert.equal(oraclePop, 'p2');

  // 2. tabindex="0x10" parses in base 10 (= 0) on both fast path and tabOrder() oracle.
  const tabHex = async oracle => {
    await page.setContent(`<!doctype html>
      <button id="b0"${oracle ? ' focusgroup="none"' : ''}>0</button>
      <button id="bhex" tabindex="0x10">hex</button>
      <button id="b1" tabindex="1">1</button>`);
    const visited = [];
    for (let i = 0; i < 3; i++) {
      await page.keyboard.press('Tab');
      visited.push(await page.evaluate(() => document.activeElement?.id || null));
    }
    return visited;
  };
  assert.deepEqual(await tabHex(false), ['b1', 'b0', 'bhex']);
  assert.deepEqual(await tabHex(true), ['b1', 'b0', 'bhex']);

  // 3. Elements directly under <html> outside <body> are excluded from runHolds().
  await page.setContent('<!doctype html><style>body { font: 16px/20px monospace; }</style><body><p id="b">hello</p></body>');
  const outsideRes = await page.evaluate(() => {
    const outside = document.createElement('div');
    outside.id = 'outside';
    outside.textContent = 'world';
    document.documentElement.append(outside);

    const sel = getSelection();
    sel.collapse(outside.firstChild, 1);
    sel.modify('move', 'forward', 'character');
    const charFromOutside = [sel.focusNode === outside.firstChild, sel.focusOffset];

    sel.collapse(outside.firstChild, 1);
    sel.modify('move', 'forward', 'word');
    const wordFromOutside = [sel.focusNode === outside.firstChild, sel.focusOffset];

    const bText = document.getElementById('b').firstChild;
    sel.collapse(bText, 1);
    sel.modify('move', 'forward', 'line');
    const lineFromBody = [sel.focusNode === bText, sel.focusOffset, sel.focusNode === outside.firstChild];

    return {charFromOutside, wordFromOutside, lineFromBody};
  });
  assert.deepEqual(outsideRes, {
    charFromOutside: [true, 1],
    wordFromOutside: [true, 1],
    lineFromBody: [true, 5, false],
  });

  console.log('ok Wave 2 tab order and selection edge cases');
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
