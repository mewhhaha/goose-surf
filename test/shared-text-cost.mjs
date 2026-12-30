// Strings that share their text are counted once when the page decides about a
// collection, text of their own is still counted, and what is put together stays right.
// KS_HOST names a native host, without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');
try {
  let said = '';
  while (!/ws:\S+/.test(said)) said += String((await once(host.stdout, 'data'))[0]);
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(said)[0]);
  const page = await browser.contexts()[0].newPage();
  await page.setContent('<!doctype html><title>text</title><body>');
  const cdp = await page.context().newCDPSession(page);
  const stats = async () => JSON.parse(Object.values((await cdp.send('Kitesurf.getMemprofDump')).byTarget)[0].json);
  // How many collections run while a task repeats, and the most text there was between two of them.
  const repeat = async (times, task) => {
    await cdp.send('HeapProfiler.collectGarbage');
    const before = await stats();
    let most = 0;
    for (let i = 0; i < times; i++) {
      await page.evaluate(task, i);
      most = Math.max(most, (await stats()).textBytes - before.textBytes);
    }
    return {collections: (await stats()).collections - before.collections, most};
  };

  // 300 steps of up to 60,000 units come to 9 million, of which 60,000 are real.
  const grown = await repeat(12, i => {
    let s = '';
    for (let k = 0; k < 300; k++) s += String.fromCharCode(97 + (i + k) % 26).repeat(200);
    if (s.length !== 60000 || s[59999] !== String.fromCharCode(97 + (i + 299) % 26)) throw Error('wrong text');
  });
  assert(grown.collections <= 4, `${grown.collections} collections for 12 texts put together in pieces`);

  // Pieces cut from one text cost next to nothing either.
  const cut = await repeat(12, i => {
    const s = 'some words '.repeat(20000) + i;
    let n = 0;
    for (let k = 0; k < 100; k++) n += s.slice(k, k + 200000).length;
    if (n !== 20000000) throw Error('wrong length');
  });
  assert(cut.collections <= 6, `${cut.collections} collections for 12 texts cut in pieces`);

  // Text of its own is still given back, again and again.
  const fresh = await repeat(60, i => {
    let n = 0;
    for (let k = 0; k < 10; k++) n += (i + ':' + k + '-').repeat(20000).length;
    window.kept = n;
  });
  assert(fresh.collections >= 2, `${fresh.collections} collections for 60 rounds of new texts`);
  assert(fresh.most < 24 * 1024 * 1024, `${fresh.most} bytes of text at one time`);

  // The same when most of what is made shares its text, and little is kept.
  const long = await repeat(150, i => {
    let s = 'start ' + i;
    for (let k = 0; k < 2000; k++) s = k % 2 ? s + ' end ' + k : k + ' front ' + s;
    (window.pieces ??= []).push(s.slice(100, 400));
    if (pieces.length > 20) pieces.shift();
  });
  assert(long.collections >= 1, 'no collection in 150 rounds');
  assert(long.most < 24 * 1024 * 1024, `${long.most} bytes of text at one time`);

  // What is left of such texts stays as it was after collections.
  await page.evaluate(() => {
    let s = '';
    window.steps = [];
    for (let k = 0; k < 400; k++) { s += k + ','.repeat(150); if (k % 40 === 7) steps.push([k, s]); }
  });
  for (let i = 0; i < 3; i++) {
    await cdp.send('HeapProfiler.collectGarbage');
    assert.equal(await page.evaluate(() => {
      let ok = true;
      for (const [k, text] of steps) {
        let s = '';
        for (let j = 0; j <= k; j++) s += j + ','.repeat(150);
        ok &&= s === text && (text + 'x').length === s.length + 1;
      }
      steps.shift();
      return ok;
    }), true);
  }
  await browser.close();
  console.log('ok   sharedTextCost', JSON.stringify({grown, cut, fresh, long}));
} finally {
  if (host.exitCode === null) host.kill();
  await exited;
}
