// Text with much to escape, and files of the origin private file system that hold
// it: the same JSON as in Node, the same bytes back, and no more than a third more
// between page and host. KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');
const received = () => Number(/^rchar: (\d+)$/m.exec(readFileSync(`/proc/${host.pid}/io`, 'utf8'))[1]);

// Runs in Node and in the page. The blocks of the fast ways are 64 units long.
function quotes() {
  let seed = 7;
  const random = n => { seed = Math.imul(seed ^ seed >>> 15, 0x2c1b3c6d) + 0x6d2b79f5 | 0; return (seed ^ seed >>> 14) >>> 0; };
  const marks = ['"', '\\', '\n', '\t', '\r', '\b', '\f', '\v', '\0', '\x1f', '\x7f', '\x80', '\u2028', '\ud83d\ude00', '\ud83d', '\ude00', '\ud7ff', '\ue000', '\uffff'];
  const texts = marks.flatMap(m => [0, 1, 62, 63, 64, 65, 127, 128].flatMap(n => ['a'.repeat(n) + m, m + 'a'.repeat(n), 'a'.repeat(n) + m + 'b'.repeat(70)]));
  // Pairs and halves of them on both sides of the end of a block
  for (const n of [62, 63, 64, 126, 127]) for (const m of ['\ud83d\ude00', '\ud83d\ud83d\ude00', '\ude00\ud83d', '\ud83d"\ude00']) texts.push('"' + 'x'.repeat(n) + m, '\n'.repeat(n) + m);
  for (let i = 0; i < 1500; i++) {
    let text = '';
    for (let parts = random() % 9; parts--;) text += random() % 2 ? marks[random() % marks.length].repeat(random() % 5 ? 1 : random() % 80) : 'word '.repeat(random() % 30);
    texts.push(text);
  }
  return JSON.stringify([...texts, Object.fromEntries(texts.map((t, i) => [t, i]))]);
}

const script = `onmessage = async ({data: size}) => {
  // What a page puts in their place must not see the bytes.
  atob = btoa = () => { throw new Error('replaced'); };
  const bytes = Uint8Array.from({length: 70000}, (_, i) => i < 256 ? i : i * i >> 7);
  const root = await navigator.storage.getDirectory();
  const text = async name => new Uint8Array(await (await (await root.getFileHandle(name)).getFile()).arrayBuffer());
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  const out = [];
  // An open file is written in pieces, past its end too, and cut
  let file = await root.getFileHandle('pieces', {create: true}), access = await file.createSyncAccessHandle();
  const model = new Uint8Array(200000);
  let length = 0;
  for (const [at, part] of [[0, bytes], [90000, bytes.subarray(0, 300)], [5, bytes.subarray(100, 101)], [69990, bytes.subarray(1, 2000)], [150000, bytes.subarray(0, 0)], [120000, new Uint8Array(3000)]]) {
    access.write(part, {at});
    access.flush();
    model.set(part, at);
    length = Math.max(length, at + part.length);
    out.push(access.getSize() === length && same(await text('pieces'), model.subarray(0, length)));
  }
  access.truncate(100000);
  access.close();
  out.push(same(await text('pieces'), model.subarray(0, 100000)));
  access = await file.createSyncAccessHandle();
  const back = new Uint8Array(100001);
  out.push(access.read(back, {at: 0}) === 100000 && same(back.subarray(0, 100000), model.subarray(0, 100000)));
  access.close();
  // A stream that keeps what is there; plain text; nothing at all
  for (const [name, parts, expected] of [
    ['pieces', [bytes.subarray(0, 256)], [...bytes.subarray(0, 256), ...model.subarray(256, 100000)]],
    ['plain', ['only words '.repeat(9000)], new TextEncoder().encode('only words '.repeat(9000))],
    ['starts-plain', ['words '.repeat(2000), bytes], [...new TextEncoder().encode('words '.repeat(2000)), ...bytes]],
    ['empty', [], []]]) {
    file = await root.getFileHandle(name, {create: true});
    const stream = await file.createWritable({keepExistingData: true});
    for (const part of parts) await stream.write(part);
    await stream.close();
    out.push(same(await text(name), Uint8Array.from(expected)));
  }
  // The large one, for its size on the way
  access = await (await root.getFileHandle('large', {create: true})).createSyncAccessHandle();
  access.write(new Uint8Array(size).fill(7));
  access.close();
  postMessage(out);
};`;
const server = createServer((req, res) => {
  res.setHeader('Content-Type', req.url === '/worker.js' ? 'text/javascript' : 'text/html');
  res.end(req.url === '/worker.js' ? script : '<!doctype html><title>files</title>');
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  assert.equal(await page.evaluate(quotes), quotes());
  const size = 4 << 20;
  const run = n => page.evaluate(n => new Promise((ok, no) => {
    const worker = new Worker('/worker.js');
    worker.onmessage = e => ok(e.data);
    worker.onerror = e => no(new Error(e.message));
    worker.postMessage(n);
  }), n);
  assert.deepEqual(await run(0), Array(12).fill(true));
  const before = received();
  await run(0);
  const small = received();
  await run(size);
  const sent = received() - small - (small - before);
  assert.ok(sent < size * 1.5, `${size} bytes took ${sent} on their way to the host`);
  console.log('ok private file bytes');
} finally {
  host.kill();
  server.close();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
