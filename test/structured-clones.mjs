// Clones of random values, by every way that a page copies data, against the
// value they were made of, and what can't be cloned. A clone of many records
// must not cost much more than JSON does. KS_HOST names a native host;
// without it the Node host runs. --chromium checks the expectations in the
// browser CHROMIUM names.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const reference = process.argv.includes('--chromium');
const native = process.env.KS_HOST;
const from = Number(process.env.SEED || 1), values = Number(process.env.VALUES || 600);
let host, browser;

// Runs in the page before everything else.
function helpers() {
  // Writes down a value without recursion. Of a source, it writes what a
  // clone should have, of a copy, what is there, in terms of its realm.
  globalThis.describe = (root, realm) => {
    const seen = new Map(), out = [], todo = [root], source = !realm;
    const kinds = ['Array', 'Map', 'Set', 'Date', 'RegExp', 'ArrayBuffer', 'DataView', 'Blob', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Float64Array', 'BigInt64Array', 'RangeError', 'Number', 'String', 'BigInt'];
    const kindOf = v => { for (let p = v; p; p = Object.getPrototypeOf(p)) { const n = Object.hasOwn(p, 'constructor') && typeof p.constructor === 'function' && p.constructor.name; if (n && kinds.includes(n) && p === p.constructor.prototype) return n; } return 'Object'; };
    while (todo.length) {
      const v = todo.pop();
      if (typeof v !== 'object' || v === null) { out.push(typeof v === 'string' ? JSON.stringify(v) : typeof v === 'bigint' ? `${v}n` : Object.is(v, -0) ? '-0' : String(v)); continue; }
      if (seen.has(v)) { out.push(`#${seen.get(v)}`); continue; }
      seen.set(v, seen.size);
      const kind = kindOf(v), parts = [], view = ArrayBuffer.isView(v);
      if (!source && (Object.getPrototypeOf(v) !== realm[kind].prototype || !Object.isExtensible(v))) out.push('WRONG PROTOTYPE');
      out.push(kind);
      if (kind === 'Array') out.push(v.length);
      else if (kind === 'Map') { out.push(v.size); for (const [a, b] of v) parts.push(a, b); } else if (kind === 'Set') { out.push(v.size); parts.push(...v); }
      else if (kind === 'Date') out.push(+v); else if (kind === 'RegExp') out.push(String(v), source ? 0 : v.lastIndex);
      else if (kind === 'ArrayBuffer') out.push(v.resizable, v.maxByteLength, [...new Uint8Array(v)].join());
      else if (view) { out.push(v.byteOffset, v.byteLength); parts.push(v.buffer); }
      else if (kind === 'Blob') out.push(v.size, v.type);
      else if (kind === 'RangeError') { out.push(v.message); if (Object.hasOwn(v, 'cause')) parts.push(v.cause); }
      else if (kind !== 'Object') out.push(String(v));
      const named = kind === 'Array' || kind === 'Object';
      if (source) { if (named) for (const k of Object.keys(v)) { out.push(k); parts.push(v[k]); } }
      else if (kind !== 'RangeError' && !view && kind !== 'String') for (const k of Reflect.ownKeys(v)) {
        if (k === 'length' && kind === 'Array' || k === 'lastIndex' && kind === 'RegExp') continue;
        const d = Object.getOwnPropertyDescriptor(v, k);
        out.push(d.writable && d.enumerable && d.configurable && named ? k : `WRONG PROPERTY ${String(k)}`); parts.push(d.value);
      }
      todo.push(...parts.reverse());
    }
    return out.join(' ');
  };
  // A random value, and buffers in it that can move.
  globalThis.randomValue = (seed, realm) => {
    const random = n => { seed = Math.imul(seed ^ seed >>> 15, 0x2c1b3c6d) + 0x9e3779b9 | 0; return (seed >>> 8) % n; };
    const pick = list => list[random(list.length)];
    // Three of four values hold plain data only.
    const all = [], buffers = [], other = random(4) === 0;
    let left = 3 + random(60);
    class Point { #hidden = 1; constructor(x) { this.x = x; } get twice() { return this.x * 2; } }
    class List extends Array {} class Table extends Map {}
    const keep = o => { all.push(o); return o; };
    const text = () => pick(['', 'a', 'é', '一', '\ud800x', '__proto__', 'length', 'constructor', 'z'.repeat(random(600)), '-1', '01', '4294967295', '4294967294', String(random(40)), `key${random(9)}`]);
    const define = (o, k, v) => Reflect.defineProperty(o, k, {value: v, enumerable: random(9) > 0, writable: random(5) > 0, configurable: random(5) > 0});
    const make = [
      () => pick([undefined, null, true, false]), () => random(1000) - 500, text, text,
      () => pick([NaN, -0, Infinity, 1.5, 2 ** 53, -(2 ** 53), 2 ** 53 - 1, 1e300, -2147483649]),
      () => pick([0n, -1n, 2n ** 63n - 1n, -(2n ** 63n), ...(other ? [2n ** 63n, -(2n ** 90n)] : [])]),
      () => { const o = keep({}); for (let i = random(6); i--;) define(o, text(), value()); o[Symbol('no')] = 1; return o; },
      () => { const o = keep({}); for (let i = random(6); i--;) { const k = text(); if (k !== '__proto__') o[k] = value(); } return o; },
      () => { const o = keep({}); for (let i = 0; i < 40; i++) o[`p${i}`] = i % 9 ? i : value(); delete o[`p${random(40)}`]; o.p1 = value(); return o; },
      () => { const o = keep([]); for (let i = random(7); i--;) if (random(6)) o.push(value()); else o.length++; return o; },
      () => { const o = keep([value()]); o[random(20000)] = value(); o[random(100)] = value(); if (random(2)) o.name = value(); if (random(2)) o.length = 30000; return o; },
      () => { const o = keep([value(), value()]); define(o, '1', value()); return Object[pick(['freeze', 'seal', 'preventExtensions'])](o); },
      () => { const o = keep(new Map); for (let i = random(5); i--;) o.set(value(), value()); if (random(2)) o.delete(o.keys().next().value); o.own = 1; return o; },
      () => { const o = keep(new Set); for (let i = random(5); i--;) o.add(value()); return o; },
      () => keep(new Date(pick([0, 5e12, NaN, -1, 8.64e15]))),
      () => { const b = random(3) ? new ArrayBuffer(random(50)) : new ArrayBuffer(random(20), {maxByteLength: 64}); new Uint8Array(b).forEach((_, i, a) => { a[i] = random(256); }); buffers.push(b); return keep(b); },
      () => {
        if (!buffers.length) buffers.push(new ArrayBuffer(64));
        const b = pick(buffers), K = pick([Uint8Array, Uint8ClampedArray, Int16Array, Float64Array, BigInt64Array]), size = K.BYTES_PER_ELEMENT, room = Math.floor(b.byteLength / size), at = random(room + 1);
        return keep(b.byteLength % size || random(2) ? new K(b, at * size, random(room - at + 1)) : new K(b, at * size));
      },
      () => { const o = keep(new Point(1)); o.z = value(); return o; },
      () => { const o = keep(new List); o.push(value()); return o; },
      () => { const o = keep(Object.create(null)); o.k = value(); return o; },
      () => { const o = keep(new realm.Array), p = keep(new realm.Object); o.push(value()); p.list = o; return p; },
      () => keep(new RegExp(`a${random(4)}`, 'gi')),
      () => keep(new RangeError('no', random(2) ? {cause: value()} : {})),
      () => keep(Object(pick([1, 'text', 2n]))),
      () => keep(new Blob(['x'.repeat(random(9))], {type: 'a/b'})),
      () => { const o = keep({}); Object.defineProperty(o, 'got', {enumerable: true, get: () => 7}); return o; },
      () => keep(new DataView(new ArrayBuffer(16), random(4), random(9))),
      () => { const o = keep(new Table); o.set(1, value()); return o; },
    ];
    const value = () => {
      if (left-- <= 0) return random(9);
      if (all.length && random(7) === 0) return pick(all);
      return make[random(other ? make.length : make.length - 7)]();
    };
    return {root: [value(), value(), value()], moves: random(2) ? buffers.filter(() => random(2)) : []};
  };
}

async function copies(from, values) {
  const other = document.body.appendChild(document.createElement('iframe')).contentWindow;
  const url = URL.createObjectURL(new Blob([`(${helpers})(); onmessage = e => postMessage([describe(e.data, self), e.data]);`]));
  const worker = new Worker(url), {port1, port2} = new MessageChannel(), cast1 = new BroadcastChannel('q'), cast2 = new BroadcastChannel('q');
  const next = target => new Promise((ok, no) => { target.onmessage = e => ok(e.data); target.onmessageerror = () => no(new Error('messageerror')); });
  const sent = async (target, send) => { const reply = next(target); send(); return reply; };
  const ways = {
    structuredClone: async (v, moves) => describe(structuredClone(v, {transfer: moves}), window),
    port: async (v, moves) => describe(await sent(port2, () => port1.postMessage(v, moves)), window),
    window: async (v, moves) => describe(await sent(window, () => window.postMessage(v, '*', moves)), window),
    frame: async (v, moves) => describe(await sent(other, () => other.postMessage(v, '*', moves)), other),
    broadcast: async v => describe(await sent(cast2, () => cast1.postMessage(v)), window),
    worker: async (v, moves) => { const [there, back] = await sent(worker, () => worker.postMessage(v, moves)); return describe(back, window) === there ? there : 'WRONG WAY BACK'; },
  };
  let compared = 0;
  for (let seed = from; seed < from + values; seed++) for (const [way, copy] of Object.entries(ways)) {
    const {root, moves} = randomValue(seed, other), want = describe(root);
    const got = await copy(root, moves).catch(String);
    if (got !== want) { let at = 0; while (got[at] === want[at]) at++; return `value ${seed} by ${way}: ${got.slice(Math.max(0, at - 80), at + 120)} for ${want.slice(Math.max(0, at - 80), at + 120)}`; }
    if (way !== 'broadcast' && moves.some(b => !b.detached)) return `value ${seed} by ${way} left a buffer`;
    compared++;
  }
  worker.terminate(); cast1.close(); cast2.close(); URL.revokeObjectURL(url);
  return compared;
}

async function cases(levels) {
  const out = {}, error = f => { try { f(); return 'none'; } catch (e) { return e.name; } };
  // Nothing moves when a part can't be cloned, wherever it is.
  const bad = {function: () => {}, symbol: Symbol('s'), node: document.body, 'weak map': new WeakMap, proxy: new Proxy({}, {}), promise: Promise.resolve(), arguments: (function () { return arguments; })(1)};
  out.refused = Object.entries(bad).map(([name, v]) => { const b = new ArrayBuffer(8); return `${name}: ${error(() => structuredClone([b, {deep: new Map([[1, v]])}], {transfer: [b]}))} ${b.byteLength}`; });
  const gone = new ArrayBuffer(8), seenByGone = new Uint8Array(gone); structuredClone(gone, {transfer: [gone]});
  out.detached = [error(() => structuredClone(gone)), error(() => structuredClone([seenByGone])), error(() => structuredClone(1, {transfer: [gone]}))];
  out.shared = typeof SharedArrayBuffer === 'function' ? error(() => new MessageChannel().port1.postMessage(1, [new SharedArrayBuffer(8)])) : 'DataCloneError';
  // A getter runs once, in its turn, and may change what comes later.
  const log = [], late = {z: 1, y: 2}, changing = {a: 1, get b() { log.push('b'); delete late.z; late.x = 3; return 2; }, late, get c() { log.push('c'); return late.y; }};
  out.getters = [JSON.stringify(structuredClone(changing)), log.join()];
  let deep = {}; for (let i = 0; i < levels; i++) deep = i % 2 ? [deep] : {deep};
  let depth = 0; for (let v = structuredClone(deep); v; v = v[0] ?? v.deep) depth++;
  out.depth = depth;
  out.blob = Reflect.ownKeys(structuredClone(new Blob(['x'], {type: 'a/b'}))).length;
  // Order of messages, and a port that leaves with some that nobody read.
  const {port1, port2} = new MessageChannel(), heard = [], buffer = new Uint8Array([1, 2, 3]).buffer, long = 'long '.repeat(100);
  const shared = {n: 1}, first = {shared, again: shared, long}; first.self = first;
  port1.postMessage(first); port1.postMessage({buffer, view: new Uint8Array(buffer, 1)}, [buffer]); port1.postMessage('last'); first.shared.n = 2;
  const url = URL.createObjectURL(new Blob([`onmessage = ({data: port}) => { const got = []; port.onmessage = ({data}) => { got.push(data); if (data === 'last') postMessage([got[0].self === got[0] && got[0].shared === got[0].again, got[0].shared.n, got[0].long.length, got[1].view.buffer === got[1].buffer, String(got[1].view)]); }; };`]));
  const worker = new Worker(url), reply = new Promise(ok => { worker.onmessage = e => ok(e.data); });
  worker.postMessage(port2, [port2]);
  out.queued = await reply; worker.terminate(); URL.revokeObjectURL(url);
  // Garbage from many clones is collected while others are kept.
  const kept = []; for (let i = 0; i < 3000; i++) { const v = structuredClone({i, list: Array.from({length: 100}, (_, k) => ({k, text: `${i} ${k}`})), map: new Map([[i, new Date(i)]])}); if (i % 100 === 0) kept.push(v); }
  out.kept = kept.every((v, n) => v.i === n * 100 && v.list.every((e, k) => e.k === k && e.text === `${v.i} ${k}`) && +v.map.get(v.i) === v.i);
  return out;
}

// Against JSON in the same page, as machines differ.
function cost() {
  const records = Array.from({length: 20000}, (_, id) => ({id, name: `record ${id}`, tags: ['a', 'b'], place: {x: id / 2, y: -id}}));
  const best = work => { let least = Infinity; for (let i = 0; i < 5; i++) { const start = performance.now(); work(); least = Math.min(least, performance.now() - start); } return least; };
  return {clone: best(() => structuredClone(records)), json: best(() => JSON.parse(JSON.stringify(records)))};
}

const server = createServer((request, response) => { response.setHeader('content-type', 'text/html'); response.end('<!doctype html><body>'); }).listen(0, '127.0.0.1');
await once(server, 'listening');
try {
  if (reference) browser = await chromium.launch({executablePath: process.env.CHROMIUM});
  else {
    host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
    const [line] = await once(host.stdout, 'data');
    browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  }
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.evaluate(helpers);
  assert.equal(await page.evaluate(([program, helpers, from, values]) => (0, eval)(`${helpers}; (${program})(${from}, ${values})`), [String(copies), String(helpers), from, values]), values * 6);
  console.log('ok', values, 'random values by six ways');

  // Chromium's own stack ends long before the higher number.
  const levels = reference ? 1000 : 200000, got = await page.evaluate(cases, levels);
  console.log(JSON.stringify(got));
  assert.deepEqual(got, {
    refused: ['function', 'symbol', 'node', 'weak map', 'proxy', 'promise', 'arguments'].map(name => `${name}: DataCloneError 8`),
    detached: ['DataCloneError', 'DataCloneError', 'DataCloneError'], shared: 'DataCloneError',
    getters: ['{"a":1,"b":2,"late":{"y":2,"x":3},"c":2}', 'b,c'], depth: levels + 1, blob: 0,
    queued: [true, 1, 500, true, '2,3'], kept: true,
  });
  console.log('ok cases');

  // Each has 4,000 elements, of which one is there. With room for all, they
  // would take 1.9 GB. An array that was longer doesn't have that room.
  assert.equal(await page.evaluate(() => {
    const one = new Array(5000), many = []; one[7] = 'here'; one.length = 4000;
    for (let i = 0; i < 60000; i++) many.push(structuredClone(one));
    return many.filter(a => a.length === 4000 && a[7] === 'here' && !(6 in a) && Object.keys(a).length === 1).length;
  }), 60000);
  // On both sides of the length from which they are kept in little room.
  assert.deepEqual(await page.evaluate(() => {
    const wrong = [];
    for (const count of [0, 1, 7, 8, 9, 16, 17, 40]) for (const length of [40, 135, 136, 137, count * 32 + 135, count * 32 + 136, count * 32 + 137, 5000]) {
      const a = new Array(20000); a.length = length; for (let i = 0; i < Math.min(count, length); i++) a[Math.floor(i * length / count)] = i;
      const b = structuredClone(a); b.push('end');
      if (b.length !== length + 1 || Object.keys(b).join() !== [...Object.keys(a), length].join() || Object.keys(a).some(i => a[i] !== b[i])) wrong.push([count, length]);
    }
    return wrong;
  }), []);
  console.log('ok arrays with holes');

  const {clone, json} = await page.evaluate(cost);
  console.log(`20000 records: ${clone.toFixed(1)} ms, as JSON ${json.toFixed(1)} ms`);
  if (!reference) assert.ok(clone < json * 6, 'a clone costs far more than JSON');
  if (!reference) console.log('ok cost');
} finally {
  if (reference) await browser?.close();
  host?.kill();
}
process.exit();
