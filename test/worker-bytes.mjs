// Messages to dedicated workers and back, and through ports and channels to
// them, which cross the host as bytes: what arrives, in which order, before the worker runs and after it has ended, and
// that a large buffer doesn't cost far more than other work on its bytes.
// KS_HOST names a native host; without it the Node host runs. --chromium
// checks the expectations in the browser CHROMIUM names.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const reference = process.argv.includes('--chromium');
const native = process.env.KS_HOST;
let host, browser;

// Runs in the page before everything else.
function helpers() {
  globalThis.start = (code, options) => new Worker(URL.createObjectURL(new Blob([code], {type: 'text/javascript'})), options);
  globalThis.echo = 'onmessage = e => { const move = e.data?.move ?? []; postMessage(e.data, move); }';
  globalThis.next = target => new Promise((done, failed) => { target.onmessage = e => done(e.data); target.onmessageerror = () => failed(new Error('messageerror')); target.onerror = e => failed(new Error(e.message)); });
  globalThis.trip = (worker, value, move) => { const answer = next(worker); worker.postMessage(value, move); return answer; };
  globalThis.sum = buffer => { let s = 0; for (const b of new Uint8Array(buffer)) s = Math.imul(s, 31) + b | 0; return s; };
  globalThis.filled = size => { const bytes = new Uint8Array(size); for (let i = 0; i < size; i++) bytes[i] = i * 7 + (i >> 8); return bytes.buffer; };
}

async function values() {
  const out = {}, worker = start(echo);
  // Around the sizes at which the way of sending changes, and all byte values.
  out.sizes = [];
  for (const size of [0, 1, 255, 256, 257, 65535, 65536, 65537, 3000001]) {
    const buffer = filled(size), before = sum(buffer), back = await trip(worker, {buffer, move: [buffer]}, [buffer]);
    out.sizes.push(buffer.byteLength === 0 && back.buffer instanceof ArrayBuffer && back.buffer === back.move[0] && back.buffer.byteLength === size && sum(back.buffer) === before);
  }
  const kept = filled(1000), copy = await trip(worker, {kept});
  out.copied = [kept.byteLength, copy.kept.byteLength, sum(copy.kept) === sum(kept)];

  const loop = {date: new Date(5), map: new Map([['a', [1n, -0, NaN]]]), sparse: [1, , 3], error: new RangeError('no'), text: '\ud800 \0 \n é 😀', long: '\n#B 5 {}\n😀'.repeat(50000)};
  loop.self = loop; loop.again = loop.map;
  const got = await trip(worker, loop);
  out.graph = [got.self === got, got.again === got.map, +got.date, [...got.map.get('a')].map(v => Object.is(v, -0) ? '-0' : String(v)).join(), 1 in got.sparse, got.sparse.length, got.error instanceof RangeError, got.error.message, got.text === loop.text, got.long === loop.long, Object.keys(got).join()];

  const resizable = new ArrayBuffer(8, {maxByteLength: 64});
  new Uint8Array(resizable)[7] = 9;
  const view = new Uint16Array(filled(20), 4, 3);
  const sized = await trip(worker, {resizable, view, tracks: new Uint8Array(resizable)}, [resizable]);
  sized.resizable.resize(16);
  out.buffers = [resizable.detached, sized.resizable.maxByteLength, sized.tracks.length, sized.tracks[7], sized.view.byteOffset, sized.view.join() === view.join(), sized.view.buffer.byteLength];

  const platform = await trip(worker, {blob: new Blob(['blob é'], {type: 'text/x-a'}), image: new ImageData(new Uint8ClampedArray([1, 2, 3, 4]), 1), rect: new DOMRect(1, 2, 3, 4)});
  out.platform = [await platform.blob.text(), platform.blob.type, [...platform.image.data].join(), platform.rect.bottom];

  // A port and a stream move there, together with a buffer, and work.
  const user = start('onmessage = async e => { const {port, stream, buffer} = e.data; let text = ""; for await (const part of stream) text += part; port.postMessage([text, buffer.byteLength, port === e.ports[0]]); }');
  const {port1, port2} = new MessageChannel(), stream = new ReadableStream({start(c) { c.enqueue('one '); c.enqueue('two'); c.close(); }}), buffer = filled(5000);
  const answer = next(port1);
  user.postMessage({port: port2, stream, buffer}, [port2, stream, buffer]);
  out.moved = [await answer, buffer.byteLength];

  // What can't be sent leaves everything where it was.
  const whole = filled(10), refused = [];
  for (const [value, move] of [[{whole, f() {}}, [whole]], [whole, [whole, whole]], [{s: Symbol()}, []]]) try { worker.postMessage(value, move); refused.push('sent'); } catch (error) { refused.push(error.name); }
  out.refused = [refused, whole.byteLength];
  let thrown;
  try { worker.postMessage({get x() { throw new Error('mine'); }}); } catch (error) { thrown = error.message; }
  out.thrown = [thrown, await trip(worker, 'still there')];
  return out;
}

async function order() {
  const out = {};
  // Every kind of message, sent before the worker has started.
  const slow = start('const until = performance.now() + 50; while (performance.now() < until); onmessage = e => { const d = e.data; postMessage(d.port ? "port" : d.buffer ? "b" + d.buffer.byteLength : d); }');
  const heard = [], done = new Promise(ok => { slow.onmessage = e => { heard.push(e.data); if (e.data === 'end') ok(); }; });
  for (let i = 0; i < 4; i++) {
    const {port1} = new MessageChannel(), buffer = filled(100000 * i + 1);
    slow.postMessage(i); slow.postMessage({port: port1}, [port1]); slow.postMessage({buffer}, [buffer]); slow.postMessage('x', {includeUserActivation: true});
  }
  slow.postMessage('end');
  await done;
  out.early = heard.join();

  // A worker closes itself: what it said before arrives, and nothing after.
  const closing = start('onmessage = e => { postMessage(new Uint8Array(70000)); postMessage("last"); close(); postMessage("late"); }'), said = [];
  closing.onmessage = e => said.push(e.data.length);
  closing.postMessage(1); closing.postMessage(2);
  await new Promise(ok => setTimeout(ok, 300));
  closing.postMessage(new Uint8Array(100000));
  out.closed = said.slice(0, 2).join();

  // Ended while much is on the way. Another one goes on.
  const ended = start(echo), other = start(echo);
  let after = 0;
  await trip(ended, 1);
  ended.onmessage = () => after++;
  for (let i = 0; i < 50; i++) ended.postMessage(new Uint8Array(100000));
  ended.terminate();
  ended.postMessage(new Uint8Array(100000));
  out.terminated = [(await trip(other, new Uint8Array(100000))).length, after];

  // A worker in a worker, and a module.
  const outer = start(`const inner = new Worker(URL.createObjectURL(new Blob(['onmessage = e => postMessage(e.data, [e.data.buffer])']))); inner.onmessage = e => postMessage(e.data, [e.data.buffer]); onmessage = e => inner.postMessage(e.data, [e.data.buffer]);`);
  const sent = new Uint8Array(filled(300000)), check = sum(sent.buffer);
  out.nested = sum((await trip(outer, sent, [sent.buffer])).buffer) === check;
  out.module = (await trip(start(echo, {type: 'module'}), {a: [1, {b: 2}]})).a[1].b;

  // Many at once keep their order.
  const many = start(echo), order = [];
  await new Promise(ok => { many.onmessage = e => { order.push(e.data.i ?? e.data); if (order.length === 3000) ok(); }; for (let i = 0; i < 3000; i++) many.postMessage(i % 3 ? {i} : i); });
  out.many = order.every((v, i) => v === i);
  for (const w of [slow, other, outer, many]) w.terminate();
  return out;
}

// A port in a worker, and broadcasts to workers.
async function channels() {
  const out = {}, far = start('onmessage = e => { const port = e.data; port.onmessage = e => port.postMessage(e.data, e.data?.move ?? []); }');
  const {port1, port2} = new MessageChannel(), buffer = filled(300000), check = sum(buffer);
  // Some are in the queue of the port when it leaves, the others follow it.
  const heard = [], done = new Promise(ok => { port1.onmessage = e => { heard.push(e.data); if (e.data === 'end') ok(); }; });
  port1.postMessage({buffer, move: [buffer]}, [buffer]);
  port1.postMessage({text: 'é'.repeat(300), at: new Date(3)});
  far.postMessage(port2, [port2]);
  const later = filled(70000), inner = new MessageChannel();
  port1.postMessage({move: [later], blob: new Blob(['abc'])}, [later]);
  port1.postMessage({move: [inner.port2]}, [inner.port2]);
  port1.postMessage('end');
  await done;
  const through = next(inner.port1);
  heard[3].move[0].postMessage(new Uint8Array([4, 5]));
  out.port = [sum(heard[0].buffer) === check, heard[0].buffer === heard[0].move[0], heard[1].text.length, +heard[1].at, heard[2].move[0].byteLength, await heard[2].blob.text(), (await through).join(), heard.length];

  const listen = 'const c = new BroadcastChannel("news"); c.onmessage = e => { const d = e.data; postMessage([d.bytes.length, d.bytes[1], d.map.get("k"), d.bytes.buffer === d.same].join()); }; postMessage("ready");';
  const workers = [start(listen), start(listen), start(`new Worker(URL.createObjectURL(new Blob([${JSON.stringify(listen)}]))).onmessage = e => postMessage(e.data);`)];
  await Promise.all(workers.map(next));
  const near = new BroadcastChannel('news'), from = new BroadcastChannel('news'), bytes = new Uint8Array(filled(200000));
  const all = Promise.all([...workers, near].map(next));
  from.postMessage({bytes, same: bytes.buffer, map: new Map([['k', 'v']])});
  const got = await all;
  out.cast = [...got.slice(0, 3), got[3].bytes.length];
  const speaker = start('new BroadcastChannel("news").postMessage({bytes: new Uint8Array(100000), map: new Map()})');
  out.heard = (await next(near)).bytes.length;
  for (const w of [far, speaker, ...workers]) w.terminate();
  near.close(); from.close();
  return out;
}

// Uploads and socket messages, which leave the page the same way, among
// messages to a worker. The test holds back requests to /late.
async function beside(sizes) {
  const worker = start(echo), socket = new WebSocket(location.href.replace('http', 'ws')), wrong = [];
  socket.binaryType = 'arraybuffer';
  await new Promise((done, failed) => { socket.onopen = done; socket.onerror = failed; });
  const bytes = (size, salt) => { const b = new Uint8Array(filled(size)); for (let i = 0; i < size; i += 97) b[i] ^= salt; return b; };
  const same = (a, b) => a.byteLength === b.byteLength && sum(a) === sum(b);
  const heard = [], back = [], jobs = [];
  worker.onmessage = e => heard.push(e.data);
  socket.onmessage = e => back.push(e.data);
  // Another origin has to allow the header first, so these bodies wait.
  const far = location.origin.replace('127.0.0.1', 'localhost') + '/far';
  const post = async (path, size, salt) => {
    const body = bytes(size, salt), got = await (await fetch(path, {method: 'POST', body, headers: path === far ? {'x-far': '1'} : {}})).arrayBuffer();
    if (!same(got, body.buffer)) wrong.push(`${path} ${size}`);
  };
  sizes.forEach((size, i) => {
    jobs.push(post('/late', size, i + 1));
    worker.postMessage(bytes(size, i + 50).buffer);
    socket.send(bytes(size, i + 100));
    jobs.push(post('/echo', size, i + 150));
    jobs.push(post(far, size, i + 200));
    worker.postMessage({i});
  });
  await Promise.all(jobs);
  while (heard.length < sizes.length * 2 || back.length < sizes.length) await new Promise(ok => setTimeout(ok, 10));
  sizes.forEach((size, i) => {
    if (!same(heard[i * 2], bytes(size, i + 50).buffer) || heard[i * 2 + 1].i !== i) wrong.push(`worker ${size}`);
    if (!same(back[i], bytes(size, i + 100).buffer)) wrong.push(`socket ${size}`);
  });
  socket.close();
  worker.terminate();
  return wrong;
}

// Against work on the same bytes in the same page, as machines differ.
async function cost() {
  const worker = start(echo), size = 4 << 20;
  await trip(worker, 1);
  const best = async work => { let least = Infinity; for (let i = 0; i < 5; i++) { const start = performance.now(); await work(); least = Math.min(least, performance.now() - start); } return least; };
  let buffer = filled(size);
  const there = await best(async () => { buffer = (await trip(worker, {move: [buffer]}, [buffer])).move[0]; });
  const text = 'x'.repeat(size), encode = await best(() => btoa(text));
  return {there, encode, size: buffer.byteLength};
}

// Runs `code` in a page whose client doesn't ask for network events. With
// those, the host reads every upload at once to describe it; without them, one
// that waits is only read later.
async function unwatched(endpoint, url, code) {
  const socket = new WebSocket(endpoint), answers = new Map();
  await once(socket, 'open');
  socket.onmessage = e => { const m = JSON.parse(e.data); answers.get(m.id)?.(m); };
  let id = 0;
  const send = (method, params, sessionId) => new Promise((done, failed) => {
    answers.set(++id, m => (m.error || m.result.exceptionDetails ? failed(new Error(JSON.stringify(m))) : done(m.result)));
    socket.send(JSON.stringify({id, method, params, sessionId}));
  });
  const {targetId} = await send('Target.createTarget', {url});
  const {sessionId} = await send('Target.attachToTarget', {targetId, flatten: true});
  const {result} = await send('Runtime.evaluate', {expression: code, awaitPromise: true, returnByValue: true}, sessionId);
  await send('Target.closeTarget', {targetId});
  socket.close();
  return result.value;
}

const server = createServer((request, response) => {
  if (request.url === '/far') for (const name of ['origin', 'headers', 'methods']) response.setHeader('access-control-allow-' + name, '*');
  if (request.method === 'OPTIONS') { response.end(); return; }
  if (request.method === 'POST') { request.pipe(response); return; }
  response.setHeader('content-type', 'text/html');
  response.end('<!doctype html><body>');
}).listen(0, '127.0.0.1');
// Sends every binary message back.
server.on('upgrade', (request, socket) => {
  const accept = createHash('sha1').update(request.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  let input = Buffer.alloc(0), parts = [];
  socket.on('error', () => {}).on('data', chunk => {
    input = Buffer.concat([input, chunk]);
    while (input.length >= 2) {
      let size = input[1] & 127, at = 2;
      if (size > 125) { at = size === 126 ? 4 : 10; if (input.length < at) return; size = at === 4 ? input.readUInt16BE(2) : Number(input.readBigUInt64BE(2)); }
      if (input.length < at + 4 + size) return;
      const mask = input.subarray(at, at + 4), data = Buffer.from(input.subarray(at + 4, at + 4 + size)), last = input[0] & 128, kind = input[0] & 15;
      for (let i = 0; i < size; i++) data[i] ^= mask[i & 3];
      input = input.subarray(at + 4 + size);
      if (kind === 8) { socket.end(Buffer.from([136, 0])); return; }
      if (kind > 2) continue;
      parts.push(data);
      if (!last) continue;
      const all = Buffer.concat(parts), head = Buffer.alloc(10);
      parts = [];
      head[0] = 130; head[1] = 127; head.writeBigUInt64BE(BigInt(all.length), 2);
      socket.write(all.length > 65535 ? head : all.length > 125 ? Buffer.from([130, 126, all.length >> 8, all.length & 255]) : Buffer.from([130, all.length]));
      socket.write(all);
    }
  });
});
await once(server, 'listening');
const url = `http://127.0.0.1:${server.address().port}/`, sizes = [1, 255, 256, 257, 65535, 65536, 65537, 200000, 1000000];
try {
  if (reference) browser = await chromium.launch({executablePath: process.env.CHROMIUM});
  else {
    host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
    const [line] = await once(host.stdout, 'data');
    const [endpoint] = /ws:\S+/.exec(String(line));
    assert.deepEqual(await unwatched(endpoint, url, `new Promise(ok => document.readyState === 'complete' ? ok() : addEventListener('load', ok)).then(() => { (${helpers})(); return (${beside})(${JSON.stringify(sizes)}); })`), []);
    console.log('ok unwatched uploads');
    browser = await chromium.connectOverCDP(endpoint);
  }
  const page = await browser.newPage();
  await page.goto(url);
  await page.evaluate(helpers);

  assert.deepEqual(await page.evaluate(values), {
    sizes: Array(9).fill(true), copied: [1000, 1000, true],
    graph: [true, true, 5, '1,-0,NaN', false, 3, true, 'no', true, true, 'date,map,sparse,error,text,long,self,again'],
    buffers: [true, 64, 16, 9, 4, true, 20],
    platform: ['blob é', 'text/x-a', '1,2,3,4', 6], moved: [['one two', 5000, true], 0],
    refused: [['DataCloneError', 'DataCloneError', 'DataCloneError'], 10], thrown: ['mine', 'still there'],
  });
  console.log('ok values');

  assert.deepEqual(await page.evaluate(order), {
    early: '0,port,b1,x,1,port,b100001,x,2,port,b200001,x,3,port,b300001,x,end',
    closed: '70000,4', terminated: [100000, 0], nested: true, module: 2, many: true,
  });
  console.log('ok order');

  assert.deepEqual(await page.evaluate(channels), {
    port: [true, true, 300, 3, 70000, 'abc', '4,5', 5], cast: ['200000,7,v,true', '200000,7,v,true', '200000,7,v,true', 200000], heard: 100000,
  });
  console.log('ok channels');

  await page.route('**/late', route => setTimeout(() => route.continue(), 100));
  assert.deepEqual(await page.evaluate(beside, sizes), []);
  await page.unroute('**/late');
  console.log('ok beside uploads');

  const {there, encode, size} = await page.evaluate(cost);
  assert.equal(size, 4 << 20);
  console.log(`4 MB to a worker and back: ${there.toFixed(1)} ms, btoa of as much ${encode.toFixed(1)} ms`);
  if (!reference) assert.ok(there < encode * 12, 'a buffer costs far more than its bytes');
  if (!reference) console.log('ok cost');
} finally {
  if (reference) await browser?.close();
  host?.kill();
}
process.exit();
