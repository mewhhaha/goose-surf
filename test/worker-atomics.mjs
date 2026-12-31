// Exercise the same isolated loopback document and worker tree on both hosts.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {SharedMemory} from '../host/shared-memory.mjs';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const server = createServer((req, res) => {
  if (req.url !== '/plain') {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  }
  if (req.url.endsWith('.js')) {
    res.setHeader('Content-Type', 'text/javascript');
    if (req.url === '/notify.js') return res.end('onmessage = e => Atomics.notify(new Int32Array(e.data), 0)');
    return res.end('(' + notifyAndTimeout + ')().then(value => postMessage(value))');
  }
  res.setHeader('Content-Type', 'text/html');
  res.end('<title>Shared memory</title>');
}).listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;
const otherOrigin = 'http://localhost:' + server.address().port;

// As in atomics-wait-async.https.any{,.worker}.html, enqueue before sending.
async function notifyAndTimeout() {
  const b = new SharedArrayBuffer(64), a = new Int32Array(b);
  const timeout = Atomics.waitAsync(a, 0, 0, 10);
  const expired = await timeout.value;
  const wait = Atomics.waitAsync(a, 0, 0);
  const worker = new Worker('notify.js');
  worker.postMessage(b);
  const result = await wait.value;
  worker.terminate();
  return [crossOriginIsolated, timeout.async, expired, wait.async, result];
}

function helpers() {
  globalThis.start = code => new Worker(URL.createObjectURL(new Blob([code], {type:'text/javascript'})));
  globalThis.next = w => new Promise((resolve, reject) => {
    w.onmessage = e => resolve(e.data);
    w.onmessageerror = () => reject(Error('messageerror'));
    w.onerror = e => reject(Error(e.message));
  });
  globalThis.trip = (w, data) => { const result = next(w); w.postMessage(data); return result; };
  globalThis.error = f => { try { f(); } catch (e) { return e.name; } };
}

async function clones() {
  const b = new SharedArrayBuffer(24), a = new Int32Array(b);
  a[1] = 7;
  const copy = structuredClone({b, a});
  copy.a[1]++;
  const wait = Atomics.waitAsync(a, 1, 8, 1000);
  const n = Atomics.notify(copy.a, 1);
  const local = [copy.b !== b, copy.a.buffer === copy.b, a[1], n, await wait.value];
  const worker = start(`onmessage = ({data:{b,a}}) => {
    const before = Atomics.add(a, 1, 3);
    new DataView(b).setUint32(12, 0xabcdef98, true);
    a[4] = -9;
    postMessage({b, before, same:a.buffer === b});
  }`);
  const back = await trip(worker, {b, a});
  worker.terminate();
  const view = new Int32Array(back.b);
  view[5] = 19;
  return [local, back.b !== b, back.before, back.same, a[1], new DataView(b).getUint32(12, true), a[4], a[5]];
}

async function backing() {
  const growable = new SharedArrayBuffer(4, {maxByteLength:16});
  const alias = structuredClone(growable);
  alias.grow(16);
  new Int32Array(alias)[3] = 45;
  const worker = start(`
    const b = new SharedArrayBuffer(8192);
    postMessage(b);
    onmessage = async () => {
      const a = new Uint8Array(b);
      a.set([12, 13, 14], 4095);
      a.copyWithin(1, 4095, 4098);
      const wait = Atomics.waitAsync(new Int32Array(b), 4, 0, 15);
      postMessage([wait.async, await wait.value]);
    };`);
  const b = await next(worker);
  const timed = await trip(worker, 'go');
  worker.terminate();
  const view = new Uint8Array(b);
  return [growable.byteLength, new Int32Array(growable)[3], timed,
    [...view.slice(1,4)], [...view.slice(4095,4098)], Atomics.notify(new Int32Array(b), 4)];
}

async function contention() {
  const b = new SharedArrayBuffer(8), a = new Int32Array(b);
  const workers = [0,1].map(() => start(`onmessage = ({data:b}) => {
    const a = new Int32Array(b);
    for (let i = 0; i < 50; i++) Atomics.add(a, 0, 1);
    postMessage(Atomics.compareExchange(a, 1, 0, 1));
  }`));
  const results = await Promise.all(workers.map(w => trip(w, b)));
  for (const w of workers) w.terminate();
  return [a[0], a[1], results.sort()];
}

async function queues() {
  const b = new SharedArrayBuffer(32), a = new BigInt64Array(b, 8);
  const expected = -(2n ** 60n) + 1n;
  a[0] = expected;
  const first = Atomics.waitAsync(a, 0, expected, 3000);
  const worker = start(`onmessage = async ({data:b}) => {
    const a = new BigInt64Array(b);
    const v = Atomics.load(a, 1);
    const w = Atomics.waitAsync(a, 1, v, 3000);
    postMessage([w.async, String(v)]);
    postMessage(await w.value);
  }`);
  // A store between wait and send must not invalidate an existing wait.
  a[0] = expected + 1n;
  const ready = await trip(worker, b);
  a[0] = expected;
  const reply = next(worker);
  const other = Atomics.waitAsync(a, 0, expected, 3000);
  const words = new Int32Array(b);
  const counts = [Atomics.notify(words, 0), Atomics.notify(a, 0, 0), Atomics.notify(words, 2, 1)];
  const result = await first.value;
  counts.push(Atomics.notify(a, 0), Atomics.notify(a, 0));
  const remote = await reply;
  worker.terminate();
  return [ready, counts, result, remote, await other.value, Atomics.waitAsync(a, 0, 0n), Atomics.waitAsync(a, 0, expected, 0)];
}

async function blocking() {
  const b = new SharedArrayBuffer(8), a = new Int32Array(b);
  const worker = start(`onmessage = ({data:b}) => {
    const a = new Int32Array(b);
    postMessage([Atomics.wait(a, 0, 1), Atomics.wait(a, 0, 0, 10)]);
    const result = Atomics.wait(a, 0, 0, 3000);
    postMessage([result, a[1]]);
  }`);
  const early = await trip(worker, b);
  const reply = next(worker);
  Atomics.store(a, 1, 42);
  // A ready message can arrive just before the worker enters wait.
  while (!Atomics.notify(a, 0)) await new Promise(resolve => setTimeout(resolve, 1));
  const result = await reply;
  worker.terminate();
  return [early, result, error(() => Atomics.wait(a, 0, 0))];
}

async function cleanup() {
  const b = new SharedArrayBuffer(4), a = new Int32Array(b), counts = [];
  for (const close of [false, true]) {
    const worker = start(`onmessage = ({data:b}) => {
      Atomics.waitAsync(new Int32Array(b), 0, 0);
      postMessage('ready');
      if (${close}) self.close();
    }`);
    await trip(worker, b);
    if (!close) worker.terminate();
    else await new Promise(resolve => setTimeout(resolve, 100));
    counts.push(Atomics.notify(a, 0));
  }
  return counts;
}

async function denied() {
  const b = new SharedArrayBuffer(8);
  const worker = new Worker('data:text/javascript,postMessage(crossOriginIsolated)');
  const isolated = await next(worker);
  const keep = new ArrayBuffer(8);
  const opaque = error(() => worker.postMessage({b, keep}, [keep]));
  worker.terminate();
  const transfer = error(() => structuredClone(b, {transfer:[b]}));
  const storage = await new Promise((resolve, reject) => {
    const request = indexedDB.open('shared', 1);
    request.onerror = () => reject(request.error);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore('store');
      resolve(error(() => store.put({view:new Int32Array(b)}, 1)));
    };
    request.onsuccess = () => request.result.close();
  });
  return [isolated, opaque, keep.byteLength, transfer, storage];
}

async function iframeAndIsolation(crossUrl) {
  const f = document.createElement('iframe');
  f.src = '/sub';
  document.body.appendChild(f);
  await new Promise(r => { f.onload = r; });
  const sab1 = new SharedArrayBuffer(16);
  const w1 = start(`onmessage = ({data:b}) => {
    const a = new Int32Array(b);
    if (a[0] === 0) { a[0] = 0x11223344; postMessage('init'); return; }
    postMessage(Atomics.notify(a, 1));
  }`);
  await trip(w1, sab1);
  // Iframe allocates its own brokered buffer in the shared engine process.
  const sab2 = await f.contentWindow.eval(`(async () => {
    const b = new SharedArrayBuffer(16);
    const w = new Worker(URL.createObjectURL(new Blob(['onmessage = ({data:b}) => { new Int32Array(b)[0] = 0x55667788; postMessage(1); }'])));
    await new Promise(r => { w.onmessage = r; w.postMessage(b); });
    window._w2 = w;
    return b;
  })()`);
  f.contentWindow._sab1 = sab1;
  const readInIframe = f.contentWindow.eval('new Int32Array(_sab1)[0]');
  f.contentWindow.eval('new Int32Array(_sab1)[0] = 0x12345678');
  const sab2Unchanged = new Int32Array(sab2)[0];
  const sab1Updated = new Int32Array(sab1)[0];
  // Iframe can waitAsync on parent's brokered buffer and be woken by parent's worker.
  const iframeWait = f.contentWindow.eval('Atomics.waitAsync(new Int32Array(_sab1), 1, 0, 3000).value');
  const woken = await trip(w1, sab1);
  const waitResult = await iframeWait;
  // Removing iframe cancels any remaining iframe waiter.
  f.contentWindow.eval('Atomics.waitAsync(new Int32Array(_sab1), 1, 0, 3000)');
  f.contentWindow._w2.terminate();
  f.remove();
  const afterRemove = await trip(w1, sab1);
  // Non-isolated about:blank iframe reading brokered SAB must not corrupt bytes with "null".
  const blank = document.createElement('iframe');
  document.body.appendChild(blank);
  blank.contentWindow._sab1 = sab1;
  const blankRead = blank.contentWindow.eval('new Int32Array(_sab1)[0]');
  blank.remove();
  w1.terminate();
  // Cross-origin isolated iframe cannot receive SAB, and transferables stay intact.
  const xf = document.createElement('iframe');
  xf.src = crossUrl;
  document.body.appendChild(xf);
  await new Promise(r => { xf.onload = r; });
  const keep = new ArrayBuffer(8);
  const xErr = error(() => xf.contentWindow.postMessage({sab1, keep}, '*', [keep]));
  xf.remove();
  return [readInIframe, sab2Unchanged, sab1Updated, woken, waitResult, afterRemove, blankRead, xErr, keep.byteLength];
}

async function fastPathsAndApis() {
  const sab = new SharedArrayBuffer(264);
  const i32 = new Int32Array(sab);
  const u8 = new Uint8Array(sab);
  for (let i = 0; i < 256; i++) u8[i] = i;
  // Warm up callbacks so TypedArray leaf fast paths and JIT loops compile.
  const warm = new Int32Array([1, 2, 3, 4]);
  const inc = x => x + 1, gt = x => x > 50, eq99 = x => x === 99, sum = (a, b) => a + b;
  const hotRead = arr => { let v = 0; for (let i = 0; i < 200; i++) v = arr[1]; return v; };
  for (let i = 0; i < 150; i++) {
    warm.map(inc); warm.filter(gt); warm.some(eq99); warm.reduce(sum, 0); warm.reduceRight(sum, 0); hotRead(warm);
  }
  const w = start(`onmessage = ({data:m}) => {
    if (m.k === 'z') return postMessage(m.b.byteLength);
    if (m.k === 'w') {
      const u = new Uint8Array(m.b);
      let all256 = true;
      for (let i = 0; i < 256; i++) if (u[i] !== i) all256 = false;
      const a = new Int32Array(m.b);
      a[0] = 10; a[1] = 99; a[2] = 99; a[3] = 20;
      u[256] = 72; u[257] = 105; u[258] = 33; // "Hi!"
      u[260] = 110; u[261] = 117; u[262] = 108; u[263] = 108; // ASCII "null"
      postMessage(all256);
      return;
    }
    if (m.k === 'r') {
      const u = new Uint8Array(m.b);
      postMessage([Array.from(u.subarray(16, 20)), Array.from(u.subarray(20, 23)), Array.from(u.subarray(24, 32))]);
      return;
    }
    if (m.k === 'a8') {
      const b = m.b;
      Atomics.add(new Int8Array(b, 0, 1), 0, -5);
      Atomics.sub(new Uint8Array(b, 1, 1), 0, 3);
      Atomics.and(new Int16Array(b, 2, 1), 0, 0x0f0f);
      Atomics.or(new Uint16Array(b, 4, 1), 0, 0xa0a0);
      Atomics.xor(new Int32Array(b, 8, 1), 0, 0x12345678);
      Atomics.exchange(new Uint32Array(b, 12, 1), 0, 0xdeadbeef);
      Atomics.add(new BigInt64Array(b, 16, 1), 0, -1000000000000n);
      Atomics.xor(new BigUint64Array(b, 24, 1), 0, 0xfedcba9876543210n);
      postMessage('ok');
    }
  }`);
  const zeroLen = await trip(w, {k:'z', b:new SharedArrayBuffer(0)});
  const all256 = await trip(w, {k:'w', b:sab});
  const sub = i32.subarray(0, 4);
  const reads = [
    Array.from(sub).join(),
    i32.indexOf(99), i32.lastIndexOf(99), i32.includes(99),
    Array.from(sub.map(inc)).join(), Array.from(sub.filter(gt)).join(),
    sub.some(eq99), sub.reduce(sum, 0), sub.reduceRight(sum, 0),
    hotRead(i32), u8.subarray(0, 4).toHex(),
    new TextDecoder().decode(u8.subarray(256, 259)),
    new Int32Array(sab, 260, 1)[0],
    new Int32Array(sab.slice(0, 16))[1],
  ];
  u8.subarray(16, 20).setFromHex('deadbeef');
  new TextEncoder().encodeInto('Ok!', u8.subarray(20, 24));
  crypto.getRandomValues(u8.subarray(24, 32));
  const rand = Array.from(u8.subarray(24, 32));
  const [seenHex, seenTxt, seenRand] = await trip(w, {k:'r', b:sab});
  // Overlapping TypedArray.prototype.set across cloned SAB aliases.
  const ov = new SharedArrayBuffer(16), ovAlias = structuredClone(ov);
  const u16 = new Uint16Array(ov, 0, 4); u16.set([1, 2, 3, 4]);
  const ovDst = new Uint8Array(ovAlias, 2, 4); ovDst.set(u16);
  // All 8 integer TypedArray types across worker.
  const b8 = new SharedArrayBuffer(32);
  new Int8Array(b8, 0, 1)[0] = 2; new Uint8Array(b8, 1, 1)[0] = 10;
  new Int16Array(b8, 2, 1)[0] = 0x1234; new Uint16Array(b8, 4, 1)[0] = 0x0505;
  new Int32Array(b8, 8, 1)[0] = 0x0f0f0f0f; new Uint32Array(b8, 12, 1)[0] = 1;
  new BigInt64Array(b8, 16, 1)[0] = 500n; new BigUint64Array(b8, 24, 1)[0] = 0x1111111111111111n;
  await trip(w, {k:'a8', b:b8});
  const res8 = [
    new Int8Array(b8, 0, 1)[0], new Uint8Array(b8, 1, 1)[0],
    new Int16Array(b8, 2, 1)[0], new Uint16Array(b8, 4, 1)[0],
    new Int32Array(b8, 8, 1)[0], new Uint32Array(b8, 12, 1)[0],
    String(new BigInt64Array(b8, 16, 1)[0]), String(new BigUint64Array(b8, 24, 1)[0]),
  ];
  w.terminate();
  return [zeroLen, all256, reads, seenHex, seenTxt, seenRand.join() === rand.join(), Array.from(ovDst), res8];
}

async function wasmAndPollution() {
  // Wasm shared memory structuredClone survives relocation on memory.grow.
  const mem = new WebAssembly.Memory({initial:1, maximum:4, shared:true});
  const clone = structuredClone(mem.buffer);
  new Int32Array(clone)[0] = 111;
  const spacer = new Uint8Array(4096); spacer[0] = 1;
  mem.grow(1);
  new Int32Array(mem.buffer)[0] = 222;
  const wasmAliased = new Int32Array(clone)[0];
  const w = start('onmessage = ({data:b}) => { Atomics.notify(new Int32Array(b), 0); postMessage("ok"); }');
  const wasmSendErr = error(() => w.postMessage(mem.buffer));
  const growSendErr = error(() => w.postMessage(new SharedArrayBuffer(4, {maxByteLength:16})));
  // TypedArray subclass with hostile getters.
  const sab = new SharedArrayBuffer(16);
  class BadI32 extends Int32Array {
    get byteOffset() { return 9999; }
    get length() { return 9999; }
    get buffer() { return new ArrayBuffer(4); }
    get [Symbol.toStringTag]() { return 'Function'; }
  }
  const bad = new BadI32(sab, 4, 2); bad[0] = 77;
  const cloned = structuredClone(bad);
  const subOk = [cloned instanceof Int32Array, cloned.byteOffset, cloned.length, cloned[0]];
  // Prototype & global pollution resilience.
  const orig = {
    setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout,
    Promise: globalThis.Promise, isSafeInteger: Number.isSafeInteger,
    toJSON: Object.prototype.toJSON,
  };
  let pollRes;
  try {
    Object.prototype.toJSON = () => 'POLLUTED';
    globalThis.setTimeout = () => { throw Error('polluted setTimeout'); };
    globalThis.clearTimeout = () => { throw Error('polluted clearTimeout'); };
    globalThis.Promise = function() { throw Error('polluted Promise'); };
    Number.isSafeInteger = () => false;
    const wait = Atomics.waitAsync(new Int32Array(sab), 0, 0, 2000);
    w.postMessage(sab);
    pollRes = await wait.value;
  } finally {
    if (orig.toJSON === undefined) delete Object.prototype.toJSON; else Object.prototype.toJSON = orig.toJSON;
    globalThis.setTimeout = orig.setTimeout; globalThis.clearTimeout = orig.clearTimeout;
    globalThis.Promise = orig.Promise; Number.isSafeInteger = orig.isSafeInteger;
    w.terminate();
  }
  return [wasmAliased, wasmSendErr, growSendErr, subOk, pollRes];
}

async function edgeCasesAndBounds() {
  // Detached ArrayBuffer throws TypeError; Infinity / 1e20 wrap modulo 2^32.
  const ab = new ArrayBuffer(8), dta = new Int32Array(ab);
  ab.transfer();
  const detachedErrs = [
    error(() => Atomics.load(dta, 0)),
    error(() => Atomics.store(dta, 0, 1)),
    error(() => Atomics.add(dta, 0, 1)),
    error(() => Atomics.compareExchange(dta, 0, 0, 1)),
  ];
  const sab = new SharedArrayBuffer(16), a = new Int32Array(sab);
  a[0] = 5;
  Atomics.add(a, 0, Infinity);
  const afterInf = a[0];
  Atomics.add(a, 0, 1e20);
  const after1e20 = a[0] === ((5 + (1e20 | 0)) | 0);
  const storedInf = Atomics.store(a, 1, Infinity);
  const storedVal = a[1];
  const notifyEdge = [
    Atomics.notify(a, 0, NaN), Atomics.notify(a, 0, -1), Atomics.notify(a, 0, -Infinity),
    Atomics.waitAsync(a, 0, a[0], -1), Atomics.waitAsync(a, 0, a[0], -Infinity),
  ];
  // Terminated and self-closed workers discard postMessage(sab) silently; remote MessagePort rejects without detaching.
  const wt = start(''); wt.terminate();
  const termErr = error(() => wt.postMessage(sab));
  const wc = start('postMessage("bye"); self.close();');
  await next(wc);
  await new Promise(r => setTimeout(r, 100));
  const closedErr = error(() => wc.postMessage(sab));
  // Calling self.postMessage(sab) in the same turn after self.close() must still deliver.
  const wAfter = start(`
    const c = new MessageChannel();
    c.port1.onmessage = () => postMessage('unexpected');
    const b = new SharedArrayBuffer(8);
    new Int32Array(b)[0] = 314;
    self.close();
    c.port2.postMessage('blocked');
    self.postMessage({tag:'after-close', b});
  `);
  const afterClose = await next(wAfter);
  const afterCloseVal = afterClose.tag === 'after-close' ? new Int32Array(afterClose.b)[0] : -1;
  const {port1, port2} = new MessageChannel();
  const wp = start('onmessage = e => { const p = e.data; p.onmessage = ev => postMessage(ev.data); }');
  wp.postMessage(port2, [port2]);
  const keep = new ArrayBuffer(8);
  const portErr = error(() => port1.postMessage({sab, keep}, [keep]));
  wp.terminate();
  // Terminating a worker blocked in infinite Atomics.wait cleans up its waiter.
  const wb = start('onmessage = ({data:b}) => { postMessage("go"); Atomics.wait(new Int32Array(b), 0, 0); }');
  const bBlock = new SharedArrayBuffer(8);
  await trip(wb, bBlock);
  await new Promise(r => setTimeout(r, 50));
  wb.terminate();
  const afterBlockedTerm = Atomics.notify(new Int32Array(bBlock), 0);
  return [detachedErrs, afterInf, after1e20, storedInf === Infinity, storedVal, notifyEdge,
    termErr ?? null, closedErr ?? null, afterCloseVal, portErr, keep.byteLength, afterBlockedTerm];
}

async function budgetAndAtomicity() {
  const w = start('onmessage = ({data:b}) => postMessage(Array.isArray(b) ? b.length : b.byteLength)');
  // Partial transfer failure must not leak 10 MiB into the broker.
  const sab10 = new SharedArrayBuffer(10 * 1024 * 1024);
  const detached = new ArrayBuffer(8); detached.transfer();
  const partialErr = error(() => w.postMessage({sab10, detached}, [detached]));
  // Multi-SAB message exceeding remaining 16 MiB cap must fail atomically without leaking the first SAB.
  const sab8 = new SharedArrayBuffer(8 * 1024 * 1024);
  const got8 = await trip(w, sab8);
  const sab6a = new SharedArrayBuffer(6 * 1024 * 1024), sab6b = new SharedArrayBuffer(6 * 1024 * 1024);
  const multiErr = error(() => w.postMessage([sab6a, sab6b]));
  // Remaining 8 MiB is still available if sab6a did not leak!
  const sab8b = new SharedArrayBuffer(8 * 1024 * 1024);
  const got8b = await trip(w, sab8b);
  const overCapErr = error(() => w.postMessage(new SharedArrayBuffer(1)));
  w.terminate();
  return [partialErr, got8, multiErr, got8b, overCapErr];
}

async function deadlinesAndHugeTimeouts() {
  const sab = new SharedArrayBuffer(16), i32 = new Int32Array(sab);
  const w = start(`onmessage = ({data:b}) => {
    const si = new Int32Array(b), li = new Int32Array(new SharedArrayBuffer(4));
    let sharedEarly = 0, localEarly = 0;
    for (let i = 0; i < 10; i++) {
      const t0 = performance.now();
      if (Atomics.wait(si, 1, 0, 20) !== 'timed-out') return postMessage({err:'shared'});
      if (performance.now() - t0 < 20) sharedEarly++;
      const t1 = performance.now();
      if (Atomics.wait(li, 0, 0, 20) !== 'timed-out') return postMessage({err:'local'});
      if (performance.now() - t1 < 20) localEarly++;
    }
    postMessage({sharedEarly, localEarly});
  }`);
  const workerRes = await trip(w, sab);
  let asyncEarly = 0;
  for (let i = 0; i < 10; i++) {
    const t0 = performance.now();
    if (await Atomics.waitAsync(i32, 0, 0, 20).value !== 'timed-out') throw new Error('async');
    if (performance.now() - t0 < 20) asyncEarly++;
  }
  const huge = [];
  for (const t of [Infinity, NaN, 2 ** 31, 2 ** 32, Number.MAX_SAFE_INTEGER, Number.MAX_VALUE]) {
    const r = Atomics.waitAsync(i32, 0, 0, t);
    let settled = null;
    r.value.then(v => { settled = v; });
    await new Promise(resolve => setTimeout(resolve, 15));
    const before = settled;
    const woken = Atomics.notify(i32, 0, 1);
    huge.push([r.async, before, woken, await r.value]);
  }
  w.terminate();
  return [asyncEarly, workerRes, huge];
}

const host = process.env.KS_HOST;
const child = spawn(host || process.execPath, [...(host ? [] : ['host/ks-serve.mjs']), '--port', '0'], {stdio:['ignore','pipe','inherit']});
let browser;
try {
  const [line] = await once(child.stdout, 'data');
  browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  await page.goto(origin);
  await page.evaluate(helpers);
  const expected = [true, true, 'timed-out', true, 'ok'];
  assert.deepEqual(await page.evaluate(notifyAndTimeout), expected);
  assert.deepEqual(await page.evaluate(() => next(new Worker('outer.js'))), expected);
  console.log('ok window and nested worker');
  assert.deepEqual(await page.evaluate(clones), [[true, true, 8, 1, 'ok'], true, 8, true, 11, 0xabcdef98, -9, 19]);
  assert.deepEqual(await page.evaluate(backing), [16,45,[true,'timed-out'],[12,13,14],[12,13,14],0]);
  assert.deepEqual(await page.evaluate(contention), [100, 1, [0, 1]]);
  console.log('ok wrapper identity, shared bytes, bulk copies and atomic updates');
  assert.deepEqual(await page.evaluate(queues), [[true, '-1152921504606846974'], [0,0,1,2,0], 'ok', 'ok', 'ok',
    {async:false, value:'not-equal'}, {async:false, value:'timed-out'}]);
  console.log('ok BigInt64 and Int32 byte offsets, FIFO and count');
  assert.deepEqual(await page.evaluate(blocking), [['not-equal','timed-out'], ['ok',42], 'TypeError']);
  assert.deepEqual(await page.evaluate(cleanup), [0, 0]);
  console.log('ok blocking wait, termination and close');
  assert.deepEqual(await page.evaluate(denied), [false, 'DataCloneError', 8, 'DataCloneError', 'DataCloneError']);
  assert.deepEqual(await page.evaluate(iframeAndIsolation, otherOrigin + '/sub'),
    [0x11223344, 0x55667788, 0x12345678, 1, 'ok', 0, 0x12345678, 'DataCloneError', 8]);
  assert.deepEqual(await page.evaluate(fastPathsAndApis), [
    0, true,
    ['10,99,99,20', 1, 2, true, '11,100,100,21', '99,99', true, 228, 228, 99, '0a000000', 'Hi!', 0x6c6c756e, 99],
    [0xde, 0xad, 0xbe, 0xef], [79, 107, 33], true, [1, 2, 3, 4],
    [-3, 7, 0x0204, 0xa5a5, 0x1d3b5977, 0xdeadbeef, '-999999999500', String(0x1111111111111111n ^ 0xfedcba9876543210n)],
  ]);
  assert.deepEqual(await page.evaluate(wasmAndPollution), [222, 'DataCloneError', 'DataCloneError', [true, 4, 2, 77], 'ok']);
  assert.deepEqual(await page.evaluate(edgeCasesAndBounds), [
    ['TypeError', 'TypeError', 'TypeError', 'TypeError'], 5, true, true, 0,
    [0, 0, 0, {async:false, value:'timed-out'}, {async:false, value:'timed-out'}],
    null, null, 314, 'DataCloneError', 8, 0,
  ]);
  assert.deepEqual(await page.evaluate(deadlinesAndHugeTimeouts), [
    0, {sharedEarly:0, localEarly:0},
    Array.from({length:6}, () => [true, null, 1, 'ok']),
  ]);
  console.log('ok iframe sharing, engine fast paths, Wasm clones, pollution resilience and Atomics edge cases');
  await page.reload();
  await page.evaluate(helpers);
  assert.deepEqual(await page.evaluate(budgetAndAtomicity), ['DataCloneError', 8388608, 'DataCloneError', 8388608, 'DataCloneError']);
  await page.reload();
  await page.evaluate(helpers);
  assert.equal(await page.evaluate(async () => {
    const w = start('onmessage = ({data:b}) => postMessage(b.byteLength)');
    const n = await trip(w, new SharedArrayBuffer(4 * 1024 * 1024));
    w.terminate();
    return n;
  }), 4 * 1024 * 1024);
  console.log('ok 16 MiB budget atomicity and navigation reclamation');
  await page.goto(origin + '/plain');
  await page.evaluate(helpers);
  assert.deepEqual(await page.evaluate(() => {
    const b = new SharedArrayBuffer(8), w = start('');
    const results = [crossOriginIsolated, error(() => structuredClone(b)), error(() => w.postMessage(b))];
    w.terminate();
    return results;
  }), [false, 'DataCloneError', 'DataCloneError']);
  console.log('ok opaque worker, transfer, IndexedDB and unisolated document');
  // Exercise broker protocol validation directly against forged renderer payloads.
  if (!host) {
    const mk = (orig, eng, br) => {
      const out = [];
      return {
        origin:orig, sharedMemory:br, workers:new Map(), closedSharedWorkers:null,
        engine:{owner:eng, answerDialog(accept, text) { out.push({accept, text}); }, fetched() {}},
        last() { return out.at(-1); },
        json() { const r = out.at(-1); return r.accept ? JSON.parse(r.text) : null; },
      };
    };
    const br = new SharedMemory(), ep = {}, ew1 = {}, ew2 = {};
    const f1 = mk('http://127.0.0.1:1', ep, br), f2 = mk('http://127.0.0.1:1', ep, br);
    const x1 = mk('http://localhost:1', {}, new SharedMemory());
    const w1 = mk('http://127.0.0.1:1', ew1, br), w2 = mk('http://127.0.0.1:1', ew2, br);
    f1.workers.set(1, w1); f1.workers.set(2, w2);
    br.answer(f1, null, {op:'share', child:1, value:'\u0100\0\0\0'});
    assert.equal(f1.json(), null);
    br.answer(f1, null, {op:'share', child:1, value:'\0\0\0\0\0\0\0\0'});
    assert.equal(f1.json(), 1);
    for (const req of [{op:'open', id:1}, {op:'bytes', id:1, offset:0, size:4}, {op:'notify', id:1, offset:0, size:4, count:1}, {op:'wait', id:1, offset:0, size:4, expected:'\0\0\0\0', timeout:null, ticket:1}]) {
      br.answer(w2, f1, req);
      if (req.op === 'bytes') assert.deepEqual(w2.last(), {accept:false, text:''});
      else assert.equal(w2.json(), null);
    }
    br.answer(x1, null, {op:'bytes', id:1, offset:0, size:4});
    assert.deepEqual(x1.last(), {accept:false, text:''});
    br.answer(f2, null, {op:'bytes', id:1, offset:0, size:4, value:'ABCD'});
    assert.deepEqual(f2.last(), {accept:true, text:''});
    for (const bad of [
      {op:'bytes', id:1, offset:-1, size:4}, {op:'bytes', id:1, offset:Number.MAX_SAFE_INTEGER, size:4},
      {op:'bytes', id:1, offset:0, size:4, value:'\u0100bcd'},
    ]) { br.answer(w1, f1, bad); assert.deepEqual(w1.last(), {accept:false, text:''}); }
    for (const bad of [
      {op:'notify', id:1, offset:1, size:4, count:1}, {op:'notify', id:1, offset:0, size:4, count:NaN},
      {op:'notify', id:1, offset:0, size:4, count:-1}, {op:'wait', id:1, offset:0, size:4, expected:'ABCD', timeout:null, ticket:true},
      {op:'wait', id:1, offset:0, size:4, expected:'ABCD', timeout:-1, ticket:1},
      {op:'wait', id:1, offset:0, size:4, expected:'ABCD', timeout:NaN, ticket:1},
      {op:'wait', id:1, offset:0, size:4, expected:'ABCD', timeout:Infinity, ticket:1},
    ]) { br.answer(w1, f1, bad); assert.equal(w1.json(), null); }
    br.answer(f1, null, {op:'wait', id:1, offset:0, size:4, expected:'ABCD', timeout:null, ticket:false});
    assert.equal(f1.json(), null);
    for (let i = 1; i <= 4096; i++) {
      br.answer(w1, f1, {op:'wait', id:1, offset:0, size:4, expected:'ABCD', timeout:null, ticket:i});
      assert.equal(w1.json(), 'waiting');
    }
    br.answer(w1, f1, {op:'wait', id:1, offset:0, size:4, expected:'ABCD', timeout:null, ticket:4097});
    assert.equal(w1.json(), null);
    br.release(w1); br.release(f1); br.release(f2);
    for (let i = 0; i < 4096; i++) { br.answer(f1, null, {op:'share', child:1, value:'a'}); assert.equal(f1.json(), i + 2); }
    br.answer(f1, null, {op:'share', child:1, value:'a'});
    assert.equal(f1.json(), null);
    br.release(w1); br.release(f1);
    br.answer(f1, null, {op:'share', child:1, value:'a'});
    assert.equal(f1.json(), 4098);
    br.release(w1); br.release(f1);
    console.log('ok broker forged-input rejection, waiter cap and 4096-store cap');
  }
} finally {
  await browser?.close();
  child.kill();
  server.close();
}
