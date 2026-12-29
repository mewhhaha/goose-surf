// DataView accessors must give what Node gives, whatever the buffer, offset and
// value, and decodeAudioData() must read every kind of WAV sample.
// KS_HOST names a native host; without it the Node host runs.
// --chromium checks the expectations in the browser CHROMIUM names.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const reference = process.argv.includes('--chromium');
const native = process.env.KS_HOST;
let host, browser;

// Random programs, the same ones here and in the page.
function programs([from, count, half]) {
  let seed = 0;
  const random = n => { seed = Math.imul(seed ^ seed >>> 15, 0x2c1b3c6d) + 0x9e3779b9 | 0; return (seed >>> 8) % n; };
  const pick = list => list[random(list.length)];
  const kinds = ['Uint8', 'Int8', 'Uint16', 'Int16', 'Uint32', 'Int32', 'Float32', 'Float64', 'BigInt64', 'BigUint64', ...(half ? ['Float16'] : [])];
  const show = v => typeof v === 'bigint' ? v + 'n' : Object.is(v, -0) ? '-0' : String(v);
  const all = [];
  for (let round = from; round < from + count; round++) {
    seed = round * 7919 + 1;
    const log = [], size = pick([0, 1, 7, 8, 16, 40]), max = size + random(24);
    const how = random(4), buffer = how === 0 ? new ArrayBuffer(size) : how === 1 ? new ArrayBuffer(size, {maxByteLength: max})
      : how === 2 ? new SharedArrayBuffer(size) : new SharedArrayBuffer(size, {maxByteLength: max});
    const bytes = new Uint8Array(buffer), start = random(size + 1);
    for (let i = 0; i < size; i++) bytes[i] = pick([random(256), 255, 127, 128, 0]);
    const view = random(2) ? new DataView(buffer, start) : new DataView(buffer, start, random(size - start + 1));
    // What page code can do to the buffer while an argument is converted.
    const upset = () => {
      try {
        if (how === 1) { if (random(4)) buffer.resize(random(max + 1)); else buffer.transfer(); }
        else if (how === 3) buffer.grow(Math.min(max, buffer.byteLength + random(5)));
        else if (how === 0 && !random(3)) buffer.transfer();
      } catch (e) { log.push(e.name); }
    };
    const odd = (name, v) => pick([
      {valueOf() { log.push(name); upset(); return v; }},
      {toString() { log.push(name + ' text'); return String(v); }, valueOf: 0},
      {[Symbol.toPrimitive](hint) { log.push(name + hint); if (!random(3)) throw new EvalError(); return v; }},
    ]);
    for (let step = 0; step < 12; step++) {
      const kind = pick(kinds), big = kind.startsWith('Big'), set = random(2);
      const near = random(Math.max(1, size - start + 2));
      let at = random(3) ? near : pick([-1, -0.5, near + 0.9, NaN, undefined, null, '1', 'x', true, 2 ** 31, 2 ** 32, 2 ** 32 + 1, 2 ** 53 - 1, 2 ** 53, -Infinity, Infinity, 1n, Symbol()]);
      if (!random(6)) at = odd('offset', near);
      let value = big
        ? pick([0n, -1n, 1n, 2n ** 63n, 2n ** 64n - 1n, -(2n ** 63n) - 1n, 2n ** 200n + 12345678901234567890n, -(2n ** 65n) + 7n, '12', '-0x1', true, 5, undefined, null, BigInt(random(1 << 24)) ** 3n])
        : pick([0, -0, 1, -1, 1.5, 255, 256, -129, 32768, 65535.9, 2 ** 31, -(2 ** 31) - 1, 2 ** 32 + 5, 2 ** 53, -(2 ** 63), 2 ** 64 + 4096, 1e300, NaN, Infinity, -Infinity, 1e-45, 5e-324, 65504, 65519.99, 65520, 2 ** -25, 16777217, '7', ' 0x10 ', 'x', undefined, null, true, 3n, Symbol(), (random(1 << 24) - 8e6) / 977]);
      // The bits of a NaN are up to the engine.
      if (kind.startsWith('Float') && !/^(bigint|symbol)$/.test(typeof value) && Number.isNaN(+value)) value = 1;
      if (!random(6)) value = odd('value', value);
      const order = pick([undefined, true, false, 0, 1, '', 'x', null, {}]);
      let result;
      try {
        const args = set ? [at, value, order] : [at, order];
        if (!random(5)) args.pop();
        result = show(view[(set ? 'set' : 'get') + kind](...args));
      } catch (e) { result = e.name; }
      log.push(kind + result);
      if (!random(8)) upset();
      for (const name of ['byteLength', 'byteOffset']) try { log.push(view[name]); } catch (e) { log.push(e.name); }
      log.push(new Uint8Array(view.buffer.detached ? 0 : buffer).join());
    }
    all.push(log.join(' '));
  }
  return all;
}

// What Node's DataView can't tell: whose view it is, and what it is made of.
function objects() {
  const p = DataView.prototype, out = [], fail = f => { try { f(); return 'nothing'; } catch (e) { return e.constructor === TypeError ? 'TypeError' : e.name; } };
  out.push(Object.getOwnPropertyNames(p).filter(n => !/Float16/.test(n)).sort().join());
  for (const n of ['getInt16', 'setBigInt64']) { const d = Object.getOwnPropertyDescriptor(p, n); out.push([d.writable, d.enumerable, d.configurable, d.value.name, d.value.length, 'prototype' in d.value, fail(() => new d.value(0))].join()); }
  const view = new DataView(new ArrayBuffer(8), 2);
  const log = {valueOf() { out.push('converted'); return 0; }};
  for (const x of [undefined, 1, {}, new Uint8Array(8), new ArrayBuffer(8), p, Object.create(view), new Proxy(view, {})])
    out.push(fail(() => p.getInt8.call(x, log)) + fail(() => Reflect.get(p, 'byteLength', x)) + ArrayBuffer.isView(x));
  class Mine extends DataView { sum() { return this.getUint8(0) + this.getUint8(1); } }
  const mine = new Mine(Uint8Array.of(1, 2, 3).buffer, 1);
  mine.note = 'kept';
  mine.getInt8 = () => 'own';
  out.push(mine.sum(), mine instanceof DataView, Object.keys(mine).join(), mine.getInt8(), String(mine), JSON.stringify(view));
  const copy = structuredClone({mine, again: mine, buffer: mine.buffer});
  out.push(copy.mine === copy.again, copy.mine.buffer === copy.buffer, copy.mine.constructor === DataView, copy.mine.byteOffset, copy.mine.getUint8(1), Object.keys(copy.mine).length);
  const follows = structuredClone(new DataView(new ArrayBuffer(4, {maxByteLength: 9}), 1));
  follows.buffer.resize(9);
  out.push(follows.byteLength);
  const get = p.getUint8, real = p.getUint8;
  p.getUint8 = function (at) { return 100 + get.call(this, at); };
  const read = () => { let sum = 0; for (let i = 0; i < 300; i++) sum += view.getUint8(0); return sum; };
  out.push(read()); p.getUint8 = real; out.push(read());
  // The bytes of a view outlive the names of its buffer.
  const kept = Array.from({length: 200}, (_, i) => { const v = new DataView(new ArrayBuffer(4096)); v.setUint32(4092, i); return v; });
  for (let i = 0; i < 200000; i++) if ([{i}].length !== 1) throw Error();
  return [...out, kept.every((v, i) => v.getUint32(4092) === i && v.buffer.byteLength === 4096)];
}

// A view belongs to its class in every document of the site.
function frames() {
  const frame = document.body.appendChild(document.createElement('iframe')), w = frame.contentWindow;
  const theirs = new w.DataView(new w.ArrayBuffer(4)), ours = new DataView(new ArrayBuffer(4));
  DataView.prototype.setInt16.call(theirs, 0, 258);
  let error;
  try { w.DataView.prototype.getInt8.call(ours, 9); } catch (e) { error = e; }
  const out = [w.DataView.prototype.getInt8.call(theirs, 1), ArrayBuffer.isView(theirs), error instanceof w.RangeError, error instanceof RangeError];
  frame.remove();
  return out;
}

// One hot loop meets views of its own class, of a subclass and with properties.
function mixed() {
  class Reader extends DataView { get size() { return this.byteLength + 1; } getUint8(at) { return super.getUint8(at) + 100; } }
  const make = C => { const v = new C(new ArrayBuffer(2)); v.setUint8(0, 7); return v; };
  const plain = make(DataView), sub = make(Reader), own = make(DataView), late = make(DataView), counts = {};
  own.getUint8 = () => 50; own.size = 60;
  Object.defineProperty(late, 'size', {configurable: true, get() { return this.getUint8(0) + 70; }});
  const views = [plain, sub, own, late], proto = DataView.prototype, real = proto.getUint8;
  const read = v => [v.getUint8(0), v.size, v.byteLength].join();
  for (let i = 0; i < 40000; i++) {
    if (i === 10000) late.getUint8 = () => 80;
    if (i === 20000) proto.getUint8 = () => 90;
    if (i === 30000) { proto.getUint8 = real; delete late.getUint8; delete own.size; }
    const key = `${i % 4}: ${read(views[i % 4])}`;
    counts[key] = (counts[key] || 0) + 1;
  }
  return Object.entries(counts).map(([key, n]) => `${key} x${n}`);
}

// Fifty milliseconds here, more than ten times as many through JavaScript.
function many() {
  const view = new DataView(new ArrayBuffer(200000)), start = performance.now();
  let sum = 0;
  for (let i = 0; i < 100000; i++) view.setInt16(i * 2, i & 1023, true);
  for (let i = 0; i < 100000; i++) sum += view.getInt16(i * 2, true);
  return [sum, performance.now() - start];
}

async function sound({tag, bits, channels, extra, shift, rate}) {
  const width = bits / 8, align = channels * width + extra, frames = 64, head = 36 + shift + 8;
  const buffer = new ArrayBuffer(head + frames * align), view = new DataView(buffer), text = (s, at) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text('RIFF', 0); view.setUint32(4, buffer.byteLength - 8, true); text('WAVEfmt ', 8); view.setUint32(16, 16 + shift, true);
  view.setUint16(20, tag, true); view.setUint16(22, channels, true); view.setUint32(24, 8000, true); view.setUint32(28, 8000 * align, true);
  view.setUint16(32, align, true); view.setUint16(34, bits, true); text('data', head - 8); view.setUint32(head - 4, frames * align, true);
  const want = [];
  for (let c = 0; c < channels; c++) for (let i = 0; i < frames; i++) {
    const x = Math.fround(Math.sin(i * (c + 1)) * 0.9), at = head + i * align + c * width, full = 2 ** (bits - 1), n = Math.round(x * full);
    if (tag === 3) { if (bits === 32) view.setFloat32(at, x, true); else view.setFloat64(at, x, true); want.push(x); continue; }
    if (bits === 8) view.setUint8(at, n + 128);
    else for (let b = 0; b < width; b++) view.setUint8(at + b, n >> b * 8);
    want.push(Math.fround(n / full));
  }
  const got = await new OfflineAudioContext(1, 1, rate).decodeAudioData(buffer);
  const data = Array.from({length: channels}, (_, c) => [...got.getChannelData(c)]).flat();
  // At twice the rate every other sample is one of the file.
  const step = rate / 8000, kept = data.filter((_, i) => i % step === 0), between = step === 1 || data[1] === Math.fround((want[0] + want[1]) / 2);
  return got.numberOfChannels === channels && between && kept.length === want.length && kept.every((v, i) => v === want[i]) || [data.slice(0, 4), want.slice(0, 4)];
}

try {
  if (reference) browser = await chromium.launch({executablePath: process.env.CHROMIUM, args: ['--enable-features=SharedArrayBuffer']});
  else {
    host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
    const [line] = await once(host.stdout, 'data');
    browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  }
  const page = await browser.newPage();
  await page.setContent('<!doctype html><body>');
  const half = 'getFloat16' in DataView.prototype, first = +(process.env.FIRST ?? 0), total = +(process.env.COUNT ?? 2000);
  for (let from = first; from < first + total; from += 500) {
    const args = [from, 500, half], here = programs(args), there = await page.evaluate(programs, args);
    here.forEach((log, i) => {
      const a = there[i].split(' '), b = log.split(' '), at = b.findIndex((word, k) => word !== a[k]);
      assert.ok(there[i] === log, `program ${from + i} after ${b.slice(Math.max(0, at - 6), at).join(' ')}: ${a[at]} for ${b[at]}`);
    });
  }
  const numbers = await page.evaluate(() => {
    const view = new DataView(new ArrayBuffer(8)), hex = () => view.getBigUint64(0).toString(16).padStart(16, '0'), out = [];
    for (const little of [false, true]) for (const kind of ['Float16', 'Float32', 'Float64']) for (const x of [NaN, -0, -Infinity, 1.5, 65519, 65520, 2 ** -24]) {
      view.setBigUint64(0, 0n); view['set' + kind](0, x, little); out.push(hex() + ' ' + view['get' + kind](0, little));
    }
    return out.filter(s => /^(7e|fe|007e|7fc|0000c07f|7ff8|.*f87f )/.test(s) || s.endsWith('65504')).concat(out.length);
  });
  assert.deepEqual(numbers, ['7e00000000000000 NaN', '7bff000000000000 65504', '7fc0000000000000 NaN', '7ff8000000000000 NaN', '007e000000000000 NaN', 'ff7b000000000000 65504', '0000c07f00000000 NaN', '000000000000f87f NaN', 42]);
  if (!reference) assert.deepEqual(await page.evaluate(() => [undefined, 'x', {}].map(x => { const v = new DataView(new ArrayBuffer(8)); v.setFloat64(0, x); return v.getBigUint64(0).toString(16); })), Array(3).fill('7ff8000000000000'));
  assert.deepEqual(await page.evaluate(objects), objects());
  assert.deepEqual(await page.evaluate(mixed), mixed());
  assert.deepEqual(await page.evaluate(frames), [2, true, true, false]);
  for (const [tag, bits] of [[1, 8], [1, 16], [1, 24], [1, 32], [3, 32], [3, 64]]) for (const channels of [1, 2]) for (const extra of [0, 1, bits / 8]) for (const shift of [0, 2, 4]) for (const rate of [8000, 16000]) {
    const what = {tag, bits, channels, extra, shift, rate};
    if (!reference) assert.equal(await page.evaluate(sound, what), true, JSON.stringify(what));
  }
  const [sum, time] = await page.evaluate(many);
  assert.equal(sum, Array.from({length: 100000}, (_, i) => i & 1023).reduce((a, b) => a + b));
  assert.ok(time < 500, `${time} ms for 200000 calls`);
  console.log('ok dataview');
} finally {
  if (reference) await browser?.close();
  host?.kill();
}
process.exit();
