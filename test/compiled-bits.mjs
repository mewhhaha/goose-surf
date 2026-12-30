// Bit operations on undefined, null, booleans, NaN and large numbers in
// compiled code: the results are compared with Node's. KS_HOST names a native
// host; without it the Node host runs.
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

const results = String.raw`(() => {
const lines = [], none = () => 0;
const show = v => typeof v === 'number' ? (Object.is(v, -0) ? '-0' : String(v)) : typeof v === 'string' ? v : v === null ? 'null' :
  Array.isArray(v) ? v.length + '[' + Array.from({length: v.length}, (_, i) => i in v ? show(v[i]) : 'hole') + ']' : typeof v;
const attempt = (f, ...a) => { try { return show(f(...a)); } catch (e) { return 'threw ' + e.name; } };
// Each function runs a few times first, then often enough to be compiled.
const both = (name, f, ...sets) => {
  for (const a of sets) lines.push(name + ' new ' + attempt(f, ...a()));
  for (let i = 0; i < 200; i++) attempt(f, ...sets[0]());
  for (const a of sets) lines.push(name + ' compiled ' + attempt(f, ...a()));
};

const valued = {valueOf() { lines.push('valueOf'); return 6; }};
const values = [1, undefined, null, true, false, NaN, Infinity, -Infinity, 0, -0, -1, 2.5, -2.5, 31, 32, 33, 2147483647, 2147483648, -2147483649, 4294967295, 4294967296,
  -4294967297.5, 9007199254740993, 1e21, -1e300, 5e-324, '3', '', 'x', 3n, Symbol('s'), valued, [], [7], {}];
for (const op of ['&', '|', '^', '<<', '>>', '>>>']) {
  const one = new Function('a', 'b', 'return a ' + op + ' b');
  both(op, one, ...values.flatMap(a => values.map(b => () => [a, b])));
  for (const call of ['', 'none();']) {
    const f = body => new Function('none', 'return (v, a) => {' + body + '}')(none);
    both(op + call + 'loop', f('let s = 0; for (let i = 0; i < 40; i++) { ' + call + ' s = (s * 3 + (v ' + op + ' i)) | 0; s = (s * 5 + (i ' + op + ' v)) | 0; } return s'), ...values.map(v => () => [v]));
    for (const k of ['1', '31', '255', '-1', '0']) both(op + call + k, f('let s = 0; for (let i = 0; i < 40; i++) { ' + call + ' s += v ' + op + ' ' + k + '; } return s'), ...values.map(v => () => [v]));
    both(op + call + 'element', f('let s = 0; for (let i = 0; i < 40; i++) { ' + call + ' s += a[i & 7] ' + op + ' 3; } return s'), () => [0, [1, , 3]], () => [0, []], () => [0, [undefined, null, true, NaN, 1e21]]);
  }
}
return JSON.stringify(lines);
})()`;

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
