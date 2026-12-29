// BigInts of every size give the same results here as in Node, stay while
// something holds them, and go when nothing does. KS_HOST names a native host,
// without it the Node host runs, and with KS_REAL Chromium does.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const real = !!process.env.KS_REAL, native = process.env.KS_HOST;
const seed = +(process.env.KS_SEED || 1), rounds = +(process.env.KS_ROUNDS || 6);

// The results of n random operations of a kind as text, the same in Node and in the page.
const work = (seed, kind, n) => {
  let state = seed >>> 0;
  const below = m => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = Math.imul(state ^ state >>> 15, 1 | state);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) % m;
  };
  // Sizes around the edges of what is kept apart: 30 bits, and one, two, three limbs of 32.
  const sizes = [1, 8, 29, 30, 31, 32, 33, 62, 63, 64, 65, 95, 96, 97, 128, 129, 256, 521, 2100, 5000];
  // Long runs of ones and zeros are where carries and guesses of a quotient go wrong.
  const digit = [() => 'f', i => i ? '0' : '1', () => below(8) ? 'f' : '0', () => below(8) ? '0' : 'f', () => below(16).toString(16)];
  const big = (max = sizes.length) => {
    const bits = sizes[below(max)], d = digit[below(5)];
    let v = BigInt('0x' + Array.from({length: Math.ceil(bits / 4)}, (_, i) => d(i)).join(''));
    const edge = below(8);
    if (edge === 0) v = 1n << BigInt(bits);
    if (edge === 1) v = (1n << BigInt(bits)) - 1n;
    if (edge === 2) v = BigInt(below(5));
    return below(2) ? -v : v;
  };
  const number = () => [NaN, Infinity, below(100) - 50, below(2 ** 32) / 7, -(2 ** below(1024)), Number(big(18)) + below(3) - 1][below(6)];
  const out = [];
  const put = (...tries) => {
    for (const f of tries) {
      try { const v = f(); out.push(typeof v === 'bigint' ? v.toString(16) + 'n' : String(v)); } catch (e) { out.push(e.name); }
    }
  };
  const kinds = {
    arithmetic() {
      const a = big(), b = below(6) ? big() : a + BigInt(below(3) - 1);
      put(() => a + b, () => a - b, () => b - a, () => a * b, () => a * a, () => a / b, () => a % b, () => (a * b + a) / b, () => (a * b - b) % a,
        () => a & b, () => a | b, () => a ^ b, () => -a, () => ~a, () => { let x = a; return x++ + --x; }, () => a ** BigInt(below(12)), () => a ** -1n);
    },
    loop() {
      const p = big() || 7n;
      let a = big(12), b = big(12), hits = 0;
      for (let i = 0; i < 200; i++) {
        a = (a * b + BigInt(i)) % p; b ^= a;
        if (a < 0n) a = -a;
        if (a === b) hits++;
        b = (b << 3n) - (a >> 2n) & 0xffffffffffffffffffffn | 1n;
        if (a == 5 || b < 100) hits += 2;
      }
      put(() => a, () => b, () => hits);
    },
    shifts() {
      const a = big(), n = BigInt(below(below(2) ? 200 : 5200)), limbs = 32n * BigInt(below(9)), bits = below(below(3) ? 140 : 6000);
      put(() => a << n, () => a >> n, () => a << -n, () => a >> -n, () => a << limbs, () => a >> limbs, () => a >> (1n << 70n), () => a << (1n << 70n), () => a >>> n,
        () => BigInt.asIntN(bits, a), () => BigInt.asUintN(bits, a), () => BigInt.asIntN(64, a), () => BigInt.asUintN(64, a), () => BigInt.asIntN(a.toString(2).length, a),
        () => BigInt.asUintN(2 ** 53 - 1, 5n), () => BigInt.asIntN(-1, a));
    },
    comparisons() {
      const a = big(), b = below(3) ? big() : a + BigInt(below(3) - 1), same = BigInt(String(a)), x = number(), near = Number(a) + below(3) - 1, t = String(below(2) ? a : x);
      put(() => a < b, () => a <= b, () => a == b, () => a === b, () => a === same, () => a == same, () => Object.is(a, same), () => a < x, () => a >= x, () => x == a, () => a === x,
        () => a > near, () => a == near, () => a == t, () => a < t, () => t <= a, () => !a, () => a == true, () => a == '', () => a < 'x', () => a < undefined, () => [b, same].indexOf(a),
        () => { switch (a) { case b: return 'b'; case same: return 'same'; default: return 'none'; } }, () => [b, a, same, 3n, -2n, 5].sort((p, q) => p < q ? -1 : p > q ? 1 : 0).join());
    },
    text() {
      const a = big(), up = a < 0n ? -a : a, radix = 2 + below(35), eval1 = eval;
      put(() => a.toString(), () => a.toString(radix), () => a.toString(2), () => a.toString(32), () => a.toString(1), () => 'k' + a, () => BigInt(` ${a}\n`),
        () => BigInt('0b' + up.toString(2)), () => BigInt('0o' + up.toString(8)), () => BigInt('0X' + up.toString(16).toUpperCase()), () => BigInt('00' + up), () => BigInt(a + 'n'), () => BigInt(a + '.0'), () => BigInt(''), () => BigInt('0x'), () => BigInt('-0x1'),
        () => eval1(up + 'n') === up, () => eval1('0x' + up.toString(16) + 'n') === up, () => ({[up]: 4})[String(up)], () => JSON.stringify([a]));
    },
    numbers() {
      const a = big(), x = number();
      put(() => Number(a), () => Number(a << BigInt(below(1100))), () => BigInt(x), () => BigInt(Math.trunc(x)), () => +a, () => a + 1, () => a | 0, () => Math.max(a), () => Object(a) + 1n, () => Object(a) == a, () => typeof a + typeof Object(a), () => BigInt(true), () => BigInt(null));
    },
    collections() {
      const keys = Array.from({length: 40}, () => below(3) ? big(12) : BigInt(below(20) - 10)), copy = x => BigInt(String(x));
      const map = new Map(keys.map((x, i) => [x, i])), set = new Set(keys);
      put(() => map.size, () => set.size, () => [...map].join('|'), () => keys.map(x => map.get(copy(x))).join(), () => keys.map(x => set.has(x + 1n)).join(), () => map.has(Number(keys[0])),
        () => keys.filter(() => below(2)).map(x => map.delete(copy(x))).join() + [...map.keys()], () => [...new Set([0n, -0n, 0, -0])].length);
    },
    arrays() {
      const a = big(), b = big(), little = !!below(2), at = below(16), signed = new BigInt64Array(4), unsigned = new BigUint64Array(signed.buffer), view = new DataView(new ArrayBuffer(24));
      signed[0] = a; unsigned[1] = b; signed[3] = -1n;
      put(() => signed.join(), () => unsigned.join(), () => signed.indexOf(BigInt.asIntN(64, a)), () => unsigned.includes(BigInt.asUintN(64, b)), () => signed.sort().join(), () => unsigned.sort().join(),
        () => { view.setBigInt64(at, a, little); view.setBigUint64(at >> 1, b, !little); return [view.getBigInt64(at, little), view.getBigUint64(3), new Uint8Array(view.buffer)].join(); },
        () => structuredClone(new Map([[a, {b}]])).get(a).b, () => { signed[0] = 1; }, () => new BigInt64Array([1]), () => signed.fill(b).join());
    },
  };
  for (let i = 0; i < n; i++) kinds[kind]();
  return out;
};
const kinds = ['arithmetic', 'loop', 'shifts', 'comparisons', 'text', 'numbers', 'collections', 'arrays'];

// Puts a number into everything that can hold one. check() then says which of them are wrong.
const hold = () => {
  const n = i => 2n ** 200n + BigInt(i) * 1234567890123456789n;
  const object = {x: n(1)}, array = [n(2), 4n], map = new Map([[n(3), n(4)]]), set = new Set([n(5)]), boxed = Object(n(6)), weak = new WeakMap([[object, n(7)]]), bound = (x => x).bind(null, n(8));
  const args = (function () { return arguments; })(n(9)), settled = Promise.resolve(n(10)), key = Symbol('key');
  const counter = (() => { let count = n(11); return () => count; })(), steps = (function* () { const kept = n(12); yield 0; yield kept; })();
  const constant = () => 123456789012345678901234567890123456789n, one = class { static #kept = n(13); static get kept() { return one.#kept; } };
  let resolve;
  const later = new Promise(done => resolve = done).then(() => n(15));
  steps.next(); object[key] = n(14); object.deep = {deeper: [{x: n(16)}]};
  window.check = async () => {
    resolve();
    const found = [object.x, array[0], map.get(n(3)), set.has(n(5)) && n(5), boxed.valueOf(), weak.get(object), bound(), args[0], await settled, counter(), steps.next().value, one.kept, object[key], await later, object.deep.deeper[0].x];
    const wanted = [1, 2, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16].map(n);
    return [...found.map((x, i) => x === wanted[i]), constant() === BigInt('123456789012345678901234567890123456789')];
  };
};
// Many numbers that nobody keeps, of 255 bits.
const churn = ([n, x]) => { const p = 2n ** 255n - 19n; for (let i = 0; i < n; i++) x = (x * x + 3n) % p; return String(x); };
// Numbers that are only on the way: in a call, in a sort, in a callback.
const nested = () => {
  const deep = (n, a) => n ? deep(n - 1, a * 3n + BigInt(n)) - a : a;
  let sum = 0n, last = 1n;
  for (let i = 0; i < 150; i++) sum ^= deep(200, BigInt(i));
  const sorted = Array.from({length: 3000}, (_, i) => BigInt(i * 7919 % 3001) ** 9n).sort((x, y) => { last = x * y; return x < y ? -1 : x > y ? 1 : 0; });
  last = 1n; // engines compare in an order of their own
  return [sum.toString(36), sorted.every((x, i) => !i || sorted[i - 1] <= x), 'a'.repeat(9000).replace(/a/g, () => String((last = last * 7n % (2n ** 127n - 1n) + 5n) % 10n))].join();
};
// Waves of numbers in one task that go, all but the last of each, with collections before the next wave.
const waves = () => {
  const last = [];
  let made = 0;
  for (let wave = 0; wave < 12; wave++) {
    let numbers = [];
    for (let i = 0; i < 400000; i++) numbers.push(1n << 40n | BigInt(i));
    last.push(numbers.at(-1));
    numbers = null;
    for (let i = 0; i < 600000; i++) made += {i, list: [i]}.list.length;
  }
  return made + last.join();
};
// Numbers of 2 MiB. Neither the loop nor what reduce runs calls anything else.
const huge = () => {
  const x = (1n << 2n ** 24n) - 1n;
  let y = 0n;
  for (let i = 0; i < 300; i++) { y = y + x; y = y ^ x; y = y - x; y = -y; y = y & x; }
  const z = Array.from({length: 300}, () => 0).reduce(z => (-((z + x) ^ x) - x) & x, 0n);
  return String(y % 1000000007n) + String(z % 1000000007n);
};
// Hot enough for compiled code, with numbers that are equal but not the same.
const found = () => {
  const list = Array.from({length: 8}, (_, i) => 1n << BigInt(20 + i * 20));
  const map = new Map(list.map((number, i) => [number, i]));
  const find = (number, i) => [list.includes(number), list.indexOf(number), map.get(number), map.has(number),
    Object.is(number, list[i]), number === list[i], number !== list[i]].join();
  const seen = new Set();
  for (let i = 0; i < 20000; i++) seen.add(find((1n << BigInt(19 + i % 8 * 20)) * 2n, i % 8));
  return [...seen].join('\n');
};
const limits = () => [() => 1n << 2n ** 30n, () => 1n << 2n ** 70n, () => 2n ** 2n ** 40n, () => { const x = 1n << 2n ** 29n + 5n; return x * x; }, () => BigInt.asUintN(2 ** 53 - 1, -5n)]
  .map(f => { try { return typeof f(); } catch (e) { return e.name; } }).join();
// A frame and a worker have their own heaps or their own seeds.
const elsewhere = async () => {
  const frame = document.createElement('iframe');
  frame.srcdoc = '<script>var there = 3n ** 100n, sum = x => 7n ** 90n + x</script>';
  await new Promise(done => { frame.onload = done; document.body.append(frame); });
  const {there} = frame.contentWindow, sum = frame.contentWindow.sum(there);
  frame.remove();
  const worker = new Worker(URL.createObjectURL(new Blob(['onmessage = e => postMessage({x: e.data.x * 3n, map: new Map([[e.data.x, -e.data.x]])})'])));
  const x = -(2n ** 200n), back = await new Promise((done, failed) => { worker.onmessage = e => done(e.data); worker.onerror = e => failed(Error(e.message)); worker.postMessage({x}); });
  worker.terminate();
  return [there === 3n ** 100n, sum === 7n ** 90n + there, back.x === x * 3n, back.map.get(x) === -x];
};

const host = !real && spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
const exited = host && once(host, 'exit');
let browser;
try {
  if (real) browser = await chromium.launch({executablePath: process.env.CHROMIUM});
  else browser = await chromium.connectOverCDP(/ws:\S+/.exec(String((await once(host.stdout, 'data'))[0]))[0]);
  const page = await browser.newPage(), cdp = await page.context().newCDPSession(page);
  page.setDefaultTimeout(30000);
  const collect = () => cdp.send('HeapProfiler.collectGarbage');
  await page.setContent('<!doctype html><title>numbers</title><body>');
  await page.evaluate(hold);
  await collect();

  await page.evaluate(`window.work = ${work}`);
  let results = 0;
  for (const kind of kinds) {
    for (let i = 0; i < rounds; i++) {
      const at = seed * 1000 + i, wanted = work(at, kind, 40), got = await page.evaluate(([at, kind]) => work(at, kind, 40), [at, kind]);
      assert.equal(got.length, wanted.length, kind);
      wanted.forEach((x, j) => assert.ok(got[j] === x, `${kind}, seed ${at}, result ${j}: ${got[j].slice(0, 90)} instead of ${x.slice(0, 90)}`));
      results += wanted.length;
    }
  }
  console.log(`ok ${results} results are the same as in Node (seed ${seed})`);

  assert.equal(await page.evaluate(churn, [40000, 12345678901234567890n]), churn([40000, 12345678901234567890n]));
  assert.equal(await page.evaluate(nested), nested());
  await collect();
  const kept = await page.evaluate(() => check());
  assert.deepEqual(kept, kept.map(() => true));
  assert.deepEqual(await page.evaluate(elsewhere), [true, true, true, true]);
  console.log('ok numbers stay while they are used');

  assert.equal(await page.evaluate(limits), 'RangeError,RangeError,RangeError,RangeError,RangeError');
  console.log('ok numbers that are too large are refused');

  assert.equal(await page.evaluate(found), found());
  console.log('ok equal numbers are found in compiled code');

  assert.equal(await page.evaluate(huge), huge());
  console.log('ok many huge numbers fit one after another');

  const used = async () => { await collect(); return (await cdp.send('Runtime.getHeapUsage')).usedSize; };
  await page.evaluate(churn, [2000, 3n ** 40n]);
  const before = await used();
  await page.evaluate(churn, [20000, 5n ** 40n]);
  // Three numbers of 32 to 64 bytes for each step. All of them would be over 2 MB.
  const grown = await used() - before;
  assert.ok(grown < 3e5, `${grown} bytes of numbers are left`);
  console.log('ok numbers go when they are not');

  if (!real) {
    const targetId = (await cdp.send('Target.getTargetInfo')).targetInfo.targetId;
    assert.equal(await page.evaluate(waves), waves());
    // A wave has 6.4 MB of numbers. The places of one serve the next.
    const {peakSize} = await cdp.send('Kitesurf.getMemoryStats', {targetId});
    assert.ok(peakSize < 11e7, `${peakSize} bytes at the peak`);
    console.log('ok places are used again within a task');
  }
} finally {
  if (real) await browser?.close();
  else {
    host.kill();
    await Promise.race([exited, delay(2000)]);
    if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
  }
}
process.exit();
