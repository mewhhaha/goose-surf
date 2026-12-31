// Compiled loops over typed arrays and strings give what Node gives, without leaving
// compiled code at each element. KS_HOST names a native host; without it the Node host runs.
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
const show = v => Object.is(v, -0) ? '-0' : String(v), out = [];
const kinds = [Uint8Array, Int8Array, Uint8ClampedArray, Uint16Array, Int16Array, Uint32Array, Int32Array, Float32Array, Float64Array, BigInt64Array, BigUint64Array];
const values = [0, -0, 1, -1, 0.5, 1.5, 254.5, 255.5, 300, -129, 40000, 2 ** 31, 2 ** 32 + 5, -1e10, 1e300, NaN, Infinity, '12', null, true];
const put = (a, at, v, n) => { for (let i = 0; i < n; i++) a[at] = v; };
const get = (a, at, n) => { let r; for (let i = 0; i < n; i++) r = a[at]; return r; };
const half = v => v / 2;
const add = (a, n) => { for (let i = 0; i < n; i++) a[i & 7] += half(i); };
for (const Kind of kinds) {
  const big = Kind.name.startsWith('Big'), a = new Kind(8);
  for (const v of values) { put(a, 3, big ? BigInt.asIntN(70, 10n ** 20n) * -7n : v, 300); out.push(show(get(a, 3, 300))); }
  for (const at of [0, 7, 8, -1, 1.5, NaN, -0, 2 ** 32, 1e300, Infinity]) { put(a, at, big ? 5n : 5, 300); out.push(show(get(a, at, 300))); }
  if (!big) add(a, 3000);
  out.push(a.join(), Object.keys(a).join());
}
// The buffer shrinks, grows and is taken away in the middle of a loop.
for (const fixed of [undefined, 4]) {
  const buffer = new ArrayBuffer(64, {maxByteLength: 128}), a = new Int16Array(buffer, 8, fixed);
  let line = '';
  for (let i = 0; i < 4000; i++) {
    if (i === 1000) buffer.resize(13);
    if (i === 2000) buffer.resize(128);
    if (i === 3000) buffer.transfer();
    a[i % 5] = i;
    if (i % 250 < 5) line += show(a[i % 5]) + ' ';
  }
  out.push(line);
}
const text = 'aé€\\ud83d\\ude00'.repeat(400);
const read = s => { let r = 0, last; for (let i = 0; i < s.length; i++) { last = s[i]; if (last === 'a') r++; } return r + show(last) + s[s.length] + s[-1] + s[0.5]; };
out.push(read(text), read(text + 'b'), read(''));
// The bits of these numbers look like those of other kinds of value.
const lengths = s => { let n = 0; for (let t = 0; t < 400; t++) for (let i = 0; i < s.length; i++) n++; return n; };
for (let k = 0; k < 12; k++) for (let low = 0; low < 40; low++) out.push(lengths(1 + k * 2 ** -20 + low * 2 ** -52));
out.push(lengths('abc'));
// The length of a typed array, while it and what it inherits change in the middle of a loop.
const sum = (a, at, change) => { let n = 0, s = 0; for (let i = 0; i < a.length; i++) { if (i === at) change(a); s += a.length; if (++n > 5000) break; } return n + ':' + s; };
const plus = (a, at, change) => { let n = 0; for (let i = 0; i < a.length; i++) { n += i & 3; if (i === at) change(a); if (n > 9000) break; } return n; };
const none = () => {};
for (const run of [sum, plus]) {
  for (const Kind of [Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array, BigInt64Array, BigUint64Array]) {
    out.push(run(new Kind(1000), 0, none), run(new Kind(new ArrayBuffer(8000), 8, 900), 0, none), run(new Kind(0), 0, none));
    for (const fixed of [undefined, 600]) for (const size of [0, 7, 3001, 9600]) {
      const buffer = new ArrayBuffer(8000, {maxByteLength: 9600});
      out.push(run(new Kind(buffer, 8, fixed), 400, () => buffer.resize(size)));
    }
    const lost = new ArrayBuffer(8000);
    out.push(run(new Kind(lost), 400, () => lost.transfer()));
  }
  out.push(run(new (class extends Uint8Array {})(1000), 0, none), run(new (class extends Uint8Array { get length() { return 700; } })(1000), 0, none));
  out.push(run(new Uint8Array(1000), 400, a => Object.defineProperty(a, 'length', {value: 500})));
  out.push(run(new Uint8Array(1000), 400, a => { a.other = 1; }));
  out.push(run(new Uint8Array(1000), 400, a => Object.setPrototypeOf(a, {length: 450})), run(new Uint8Array(1000), 400, a => Object.setPrototypeOf(a, null)));
  out.push(run(new Uint8Array(1000), 400, () => Object.defineProperty(Uint8Array.prototype, 'length', {get() { return 650; }, configurable: true})), run(new Int8Array(1000), 0, none));
  delete Uint8Array.prototype.length;
  out.push(run(new Uint8Array(1000), 0, none));
}
const typed = Object.getPrototypeOf(Uint8Array.prototype), kept = Object.getOwnPropertyDescriptor(typed, 'length');
for (const run of [sum, plus]) {
  out.push(run(new Uint8Array(1000), 400, () => Object.defineProperty(typed, 'length', {get() { return 550; }, configurable: true})));
  Object.defineProperty(typed, 'length', kept);
  out.push(run(new Uint8Array(1000), 400, () => { delete typed.length; }));
  Object.defineProperty(typed, 'length', kept);
}
JSON.stringify(out);
`;

// How much longer each loop takes than the same loop over a plain array.
const costs = `
const loop = a => { let s = 0; for (let i = 0; i < a.length; i++) { a[i] = (a[i] + i * 7) & 255; s += a[i]; } return s; };
const count = s => { let n = 0; for (let i = 0; i < s.length; i++) if (s[i] === 'a') n++; return n; };
const time = (run, on) => { let best = Infinity; for (let i = 0; i < 7; i++) { const from = performance.now(); run(on); best = Math.min(best, performance.now() - from); } return best; };
const text = 'abcdefgh'.repeat(25000);
JSON.stringify([time(loop, new Uint8Array(200000)) / time(loop, Array(200000).fill(0)), time(count, text) / time(count, [...text])]);
`;

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  assert.deepEqual(JSON.parse(await page.evaluate(results)), JSON.parse(runInNewContext(results)));
  const [bytes, characters] = JSON.parse(await (await browser.newPage()).evaluate(costs));
  assert(bytes < 4, `typed elements take ${bytes.toFixed(1)} times as long as elements of a plain array`);
  assert(characters < 5, `characters take ${characters.toFixed(1)} times as long as elements of a plain array`);
  await browser.close();
  console.log('ok');
} finally {
  host.kill();
  await exited;
}
