// Exercise the same isolated loopback document and worker tree on both hosts.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const server = createServer((req, res) => {
  if (req.url !== '/plain') {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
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
  await page.goto(origin + '/plain');
  await page.evaluate(helpers);
  assert.deepEqual(await page.evaluate(() => {
    const b = new SharedArrayBuffer(8), w = start('');
    const results = [crossOriginIsolated, error(() => structuredClone(b)), error(() => w.postMessage(b))];
    w.terminate();
    return results;
  }), [false, 'DataCloneError', 'DataCloneError']);
  console.log('ok opaque worker, transfer, IndexedDB and unisolated document');
} finally {
  await browser?.close();
  child.kill();
  server.close();
}
