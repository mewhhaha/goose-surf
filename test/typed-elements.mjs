// Elements of typed arrays of every kind must read and write as in Node while
// their buffer grows, shrinks and is taken away.
// KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});

// Runs in Node and in the page.
function elements() {
  let seed = 7;
  const random = n => { seed = Math.imul(seed ^ seed >>> 15, 0x2c1b3c6d) + 0x9e3779b9 | 0; return (seed >>> 8) % n; };
  const kinds = [Uint8Array, Int8Array, Uint8ClampedArray, Uint16Array, Int16Array, Uint32Array, Int32Array, Float32Array, Float64Array, BigInt64Array, BigUint64Array];
  const values = [0, -0, 1, -1, 1.5, 127, 128, 255, 256, 65535, 1e5, 2 ** 31, 2 ** 32 + 5, -1e10, NaN, Infinity, '12', null];
  const show = v => Object.is(v, -0) ? '-0' : String(v);
  const out = [];
  for (let round = 0; round < 300; round++) {
    let buffer = new ArrayBuffer(64, {maxByteLength: 128});
    const views = kinds.map(Kind => {
      const from = random(3) * 8;
      return random(2) ? new Kind(buffer, from) : new Kind(buffer, from, 1 + random((64 - from) / Kind.BYTES_PER_ELEMENT));
    });
    const line = [];
    for (let step = 0; step < 12; step++) {
      const kind = random(10);
      if (kind === 0) buffer.resize(random(17) * 8);
      if (kind === 1 && !random(4)) buffer = buffer.transfer();
      for (const view of views) {
        const big = view instanceof BigInt64Array || view instanceof BigUint64Array;
        const at = random(6) ? random(view.length + 2) : random(130), value = values[random(values.length)];
        try { view[at] = big ? BigInt(at) * -3n : value; } catch (e) { line.push(e.name); }
        // A loop goes another way through the engine than one read.
        let all = '';
        for (let i = 0; i <= view.length; i += 1 + (view.length >> 3)) all += show(view[i]) + ' ';
        line.push(view.length, view.byteOffset, show(view[at]), at in view, all);
      }
    }
    out.push(line.join());
  }
  return out;
}

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  await page.setContent('<!doctype html><body>');
  const got = await page.evaluate(elements), want = elements();
  assert.equal(got.length, want.length);
  want.forEach((line, i) => assert.equal(got[i], line, `round ${i}`));

  // Issue #483 regressions: IsHTMLDDA (including TypedArray.from), AbstractModuleSource,
  // malformed hashbang/escape SyntaxError without crashing, and CDP-gated Kitesurf.setGcBinding.
  const hostChecks = await page.evaluate(() => {
    const dda = document.all;
    let ctorThrows = false;
    try { new dda(); } catch (e) { ctorThrows = e instanceof TypeError; }
    let fromThrows = false;
    try { Uint8Array.from({ [Symbol.iterator]: dda }); } catch (e) { fromThrows = e instanceof TypeError; }
    const syntaxErrors = ['#\\041', '#\\x21', '\\u0023\\u0021'].map(src => {
      try { eval(src); return null; } catch (e) { return e.name; }
    });
    const AMS = Object.getPrototypeOf(WebAssembly.Module);
    const tagDesc = Object.getOwnPropertyDescriptor(AMS.prototype, Symbol.toStringTag);
    return {
      typeofDDA: typeof dda,
      boolDDA: Boolean(dda),
      ifDDA: dda ? 1 : 0,
      eqNull: dda == null,
      eqUndef: dda == undefined,
      strictNull: dda === null,
      strictUndef: dda === undefined,
      callDDA: dda('missing'),
      ctorThrows,
      fromThrows,
      syntaxErrors,
      amsTagGetter: typeof tagDesc?.get === 'function' && tagDesc.get.name === 'get [Symbol.toStringTag]' && !tagDesc.enumerable && tagDesc.configurable,
      gcPresentBeforeCdp: '__test483Gc' in window,
    };
  });
  assert.deepEqual(hostChecks, {
    typeofDDA: 'undefined',
    boolDDA: false,
    ifDDA: 0,
    eqNull: true,
    eqUndef: true,
    strictNull: false,
    strictUndef: false,
    callDDA: null,
    ctorThrows: true,
    fromThrows: true,
    syntaxErrors: ['SyntaxError', 'SyntaxError', 'SyntaxError'],
    amsTagGetter: true,
    gcPresentBeforeCdp: false,
  });

  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Kitesurf.setGcBinding', {name: '__test483Gc'});
  await page.setContent('<!doctype html><body>');
  const beforeGc = (await cdp.send('Kitesurf.getMemoryStats')).byTarget;
  const beforeCount = Object.values(beforeGc)[0]?.collections ?? 0;
  const gcRan = await page.evaluate(() => {
    const fn = window.__test483Gc;
    if (typeof fn !== 'function') return false;
    fn();
    return true;
  });
  assert.equal(gcRan, true);
  const afterGc = (await cdp.send('Kitesurf.getMemoryStats')).byTarget;
  const afterCount = Object.values(afterGc)[0]?.collections ?? 0;
  assert.ok(afterCount > beforeCount, `Expected GC collections to increase (${beforeCount} -> ${afterCount})`);

  console.log('ok typed elements');
} finally {
  host.kill();
}
process.exit();
