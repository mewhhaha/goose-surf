// The remainder of -0 is -0, in compiled loops too. The results are compared with
// Node's. KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {runInNewContext} from 'node:vm';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');

const results = `
const show = v => Object.is(v, -0) ? '-0' : String(v);
const pairs = [[-0, 12], [0, 12], [-0, -12], [-12, 12], [7, 12], [-7, 12], [-0, 0.5], [2 ** 52, 3], [2 ** 53, 3], [NaN, 3], [3, 0], [3, Infinity]];
const byValue = (a, b) => { let r; for (let i = 0; i < 3000; i++) r = a % b; return r; };
const byConstant = a => { let r; for (let i = 0; i < 3000; i++) r = a % 12; return r; };
const own = a => { const o = {a}; let r; for (let i = 0; i < 3000; i++) r = o.a % 12; return r; };
const minus = () => -0;
const called = b => { let r, s; for (let i = 0; i < 3000; i++) { r = minus() % 12; s = minus() % b; } return show(r) + show(s); };
JSON.stringify([...pairs.map(([a, b]) => [byValue(a, b), byConstant(a), own(a)].map(show)), called(12)]);
`;

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  assert.deepEqual(JSON.parse(await page.evaluate(results)), JSON.parse(runInNewContext(results)));
  await browser.close();
  console.log('ok');
} finally {
  host.kill();
  await exited;
}
