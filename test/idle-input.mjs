// An idle callback doesn't start right behind a key, a click or a touch, when more
// input is likely on its way, but once that has been quiet for a frame's time. Its
// own timeout still counts. KS_HOST names a native host; without it the Node host runs.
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
  const page = await browser.newPage();
  await page.setContent('<!doctype html><textarea></textarea>');
  await page.evaluate(() => {
    window.log = [];
    window.options = undefined;
    let last = 0;
    for (const type of ['keydown', 'keyup', 'input', 'mousemove', 'mousedown', 'mouseup', 'touchstart', 'touchend'])
      addEventListener(type, () => {
        last = performance.now();
        // What an editor does with its spare time, up to the end of it.
        requestIdleCallback(deadline => {
          log.push([type, performance.now() - last, deadline.didTimeout]);
          while (deadline.timeRemaining() > 0);
        }, options);
      }, true);
  });
  const during = async f => {
    await page.evaluate(() => { log = []; });
    await f();
    await page.waitForFunction(() => log.length && new Promise(done => requestIdleCallback(() => done(true))));
    return page.evaluate(() => log);
  };
  const cdp = await page.context().newCDPSession(page);
  for (const [name, f] of Object.entries({
    typing: async () => { await page.focus('textarea'); await page.keyboard.type('some words'); },
    'text of an input method': async () => { for (const c of 'words') await page.keyboard.insertText(c); },
    'a mouse': async () => { for (let i = 0; i < 5; i++) await page.mouse.click(20 + i, 20); },
    'a finger': async () => {
      for (let i = 0; i < 5; i++) {
        await cdp.send('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: [{x: 20, y: 20}]});
        await cdp.send('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []});
      }
    },
  })) {
    const ran = await during(f);
    const early = ran.filter(([, after]) => after < 15);
    assert.ok(ran[0][1] >= 15 && ran.length >= 5, `${name}: ${JSON.stringify(ran)}`);
    assert.deepEqual(early, [], `${name}: ${JSON.stringify(ran)}`);
    assert.ok(ran.every(([, , timedOut]) => !timedOut), `${name}: ${JSON.stringify(ran)}`);
  }

  await page.evaluate(() => { options = {timeout: 3}; });
  const forced = await during(() => page.keyboard.press('a'));
  assert.ok(forced.some(([, after, timedOut]) => timedOut && after < 15), JSON.stringify(forced));

  // Without input nothing waits.
  const quiet = await page.evaluate(() => new Promise(done => setTimeout(() => {
    const from = performance.now();
    requestIdleCallback(() => done(performance.now() - from));
  }, 50)));
  assert.ok(quiet < 15, `${quiet} ms`);
  await browser.close();
  console.log('ok');
} finally {
  host.kill();
  await exited;
}
