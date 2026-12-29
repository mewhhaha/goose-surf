// What a script still holds stays as it was while the collector clears up around it,
// between tasks and in the middle of a script.
// KS_HOST names a native host, without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
let failed = 0;
try {
  let said = '';
  while (!/ws:\S+/.test(said)) said += String((await once(host.stdout, 'data'))[0]);
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(said)[0]);
  const check = async (name, run) => {
    const page = await browser.contexts()[0].newPage();
    try {
      await page.setContent('<!doctype html><title>objects</title><body>');
      const cdp = await page.context().newCDPSession(page);
      await run(page, () => cdp.send('HeapProfiler.collectGarbage'));
      console.log('ok   ' + name);
    } catch (e) {
      failed++;
      console.log(`FAIL ${name}: ${e.message}`);
    }
    await page.close();
  };

  // The scope of a block has ended when the function goes on after it.
  await check('a function that went on after waiting in a block', async page => {
    const got = await page.evaluate(async () => {
      const wait = async () => {
        var n = 0; const g = () => n;
        for (let j = 0; j < 3; j++) { const w = {a: 1}; if (w) await null; n += w.a; }
        while (n < 24000000) n += new Array(4000).fill(1).length;
        return g();
      };
      function* give() {
        var n = 0; const g = () => n;
        for (let j = 0; j < 3; j++) { const w = {a: 1}; if (w) yield j; n += w.a; }
        while (n < 24000000) n += new Array(4000).fill(1).length;
        yield g();
      }
      return [await wait(), [...give()].join()];
    });
    assert.deepEqual(got, [24000003, '0,1,2,24000003']);
  });
  await browser.close();
} finally { host.kill(); }
process.exit(failed ? 1 : 0);
