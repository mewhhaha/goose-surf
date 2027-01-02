// Differential tests for compact filled arrays (el_len > el_cap) in compiled code:
// compare cold/interpreted, compiled (both leaf jit_run_mem and served jit_run_served),
// and Node across overflow, NaN, -0, holes, getters/setters, frozen/sealed, resizing, and GC.
// KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {runInNewContext} from 'node:vm';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');

const pureSource = ['prelude', 'compact-array-jit'].map(n => readFileSync(`fixtures/js/${n}.js`, 'utf8')).join('\n');

const bothModes = String.raw`(() => {
  const show = v => Object.is(v, -0) ? '-0' : String(v);
  const noop = () => {};
  const out = [];
  // Exercise both leaf (jit_run_mem) and call-containing (jit_run_served) functions
  // before compilation (cold) and after compilation (hot).
  for (const withCall of [false, true]) {
    const call = withCall ? 'noop();' : '';
    const rw = new Function('noop',
      'return (a, n, base) => {\n' +
      '  for (let i = 0; i < n; i++) { ' + call + ' a[3 + i * 257] = base + i; }\n' +
      '  let s = 0, t = 0;\n' +
      '  for (let i = 0; i < n; i++) {\n' +
      '    ' + call + '\n' +
      '    const k = 3 + i * 257;\n' +
      '    s += a[k - 1] + a[k] + a[k + 1];\n' +
      '    if (a[k]) t++;\n' +
      '    if (a[k + 1]) t += 2;\n' +
      '  }\n' +
      '  return [s, t];\n' +
      '}'
    )(noop);
    const a1 = new Array(200000).fill(1);
    const cold = rw(a1, 10, 5);
    const a2 = new Array(200000).fill(1);
    for (let t = 0; t < 40; t++) rw(a2, 20, t);
    const hot = rw(a2, 500, 100);
    // Re-read with NaN, -0, same-as-fill value, and holes inside both leaf & served paths.
    a2[3] = -0;
    a2[260] = NaN;
    a2[517] = 1;
    delete a2[774];
    const readOne = new Function('noop',
      'return (a, k) => { let r; for (let i = 0; i < 60; i++) { ' + call + ' r = a[k]; } return r; }'
    )(noop);
    const truthOne = new Function('noop',
      'return (a, k) => { let c = 0; for (let i = 0; i < 60; i++) { ' + call + ' if (a[k]) c++; } return c; }'
    )(noop);
    out.push([
      withCall, cold, hot,
      show(readOne(a2, 3)), show(readOne(a2, 260)), show(readOne(a2, 4)),
      show(readOne(a2, 517)), show(readOne(a2, 774)),
      truthOne(a2, 3), truthOne(a2, 260), truthOne(a2, 4), truthOne(a2, 774),
    ]);
  }
  return out;
})()`;

try {
  const expectedPure = [];
  runInNewContext(pureSource, {console: {log: line => expectedPure.push(line)}});
  const expectedBoth = JSON.parse(JSON.stringify(runInNewContext(bothModes)));

  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();

  const gotPure = await page.evaluate(code => {
    const lines = [];
    Function('console', code)({log: line => lines.push(line)});
    return lines;
  }, pureSource);
  assert.deepEqual(gotPure, expectedPure);

  const gotBoth = await page.evaluate(bothModes);
  assert.deepEqual(gotBoth, expectedBoth);

  await browser.close();
  console.log('ok');
} finally {
  host.kill();
  await exited;
}
