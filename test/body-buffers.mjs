// The bytes of large bodies stay bytes on their way to a page and from it. What
// comes out is what went in: whole or in parts, read once or by several readers,
// sent twice after a redirect, and whatever a page does to its data meanwhile.
// KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const {chromium} = createRequire(process.env.KITESURF_TEST_DEPS ? process.env.KITESURF_TEST_DEPS + '/' : new URL('../examples/', import.meta.url))('playwright-core');
const native = process.env.KS_HOST;
function noise(size, seed = 1) {
  const bytes = new Uint8Array(size);
  for (let i = 0, x = seed; i < size; i++) { x = Math.imul(x, 1664525) + 1013904223 | 0; bytes[i] = x >>> 24; }
  return bytes;
}
async function hex(data) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-1', data)), b => (b + 256).toString(16).slice(1)).join('');
}
const sha1 = data => createHash('sha1').update(data).digest('hex');
const words = size => '\ufeffna\u00efve \u6f22\u5b57 \ud83d\ude00 '.repeat(Math.ceil(size / 25));
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'), size = Number(url.searchParams.get('n')), seed = Number(url.searchParams.get('s')), parts = [];
  for await (const part of req) parts.push(part);
  const body = Buffer.concat(parts);
  switch (url.pathname) {
    case '/up': res.end(`${body.length} ${sha1(body)}`); break;
    case '/again': res.writeHead(307, {Location: '/up'}); res.end(); break;
    case '/bytes': { // in as many parts as the seed says
      const all = Buffer.from(noise(size, seed)), step = Math.ceil(size / (seed % 5 + 1)) || 1;
      for (let at = 0; at < size; at += step) { res.write(all.subarray(at, at + step)); await new Promise(resolve => setTimeout(resolve, 2)); }
      res.end();
      break;
    }
    case '/words': res.end(words(size)); break;
    case '/json': res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({text: words(size)})); break;
    case '/form': res.setHeader('Content-Type', 'multipart/form-data; boundary=x'); res.end(Buffer.concat([Buffer.from('--x\r\nContent-Disposition: form-data; name="f"; filename="f"\r\n\r\n'), noise(size, seed), Buffer.from('\r\n--x--\r\n')])); break;
    case '/worker.js': res.setHeader('Content-Type', 'text/javascript'); res.end(`${noise};${hex};onmessage = async () => postMessage([await hex(await (await fetch('/bytes?n=300000&s=3')).arrayBuffer()), await (await fetch('/up', {method: 'POST', body: noise(300000, 4)})).text()]);`); break;
    default: res.setHeader('Content-Type', 'text/html'); res.end(`<title>bodies</title><script>${noise};${hex}</script>`);
  }
}).listen(0, '127.0.0.1');
await once(server, 'listening');
const host = spawn(native || process.execPath, [...(native ? [] : [fileURLToPath(new URL('../host/ks-serve.mjs', import.meta.url))]), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
let browser;
try {
  const [line] = await once(host.stdout, 'data');
  browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await (await browser.newContext()).newPage();
  page.setDefaultTimeout(30000);
  await page.goto(`http://127.0.0.1:${server.address().port}/`);

  // Around the sizes at which bytes take another way.
  const sizes = [0, 1, 255, 256, 257, 65535, 65536, 65537, 262144, 1000003, 3000001];
  const sums = sizes.map((size, i) => sha1(noise(size, i)));
  assert.deepEqual(await page.evaluate(sizes => Promise.all(sizes.map(async (n, s) => {
    const get = () => fetch(`/bytes?n=${n}&s=${s}`), whole = await (await get()).arrayBuffer(), bytes = await (await get()).bytes(), blob = await (await get()).blob();
    return [whole instanceof ArrayBuffer && !whole.resizable && bytes instanceof Uint8Array && bytes.buffer.byteLength === n && blob.size === n,
      await hex(whole), await hex(bytes), await hex(await blob.arrayBuffer())];
  })), sizes), sums.map(sum => [true, sum, sum, sum]), 'downloads');
  assert.deepEqual(await page.evaluate(sizes => Promise.all(sizes.map(async (n, s) => {
    const data = noise(n, s), send = (path, body) => fetch(path, {method: 'POST', body}).then(r => r.text());
    const sent = [send('/up', data), send('/up', new Blob([data])), send('/again', data)];
    data.fill(0);
    return Promise.all(sent);
  })), sizes), sums.map((sum, i) => Array(3).fill(`${sizes[i]} ${sum}`)), 'uploads');

  // Text loses its first mark only, and characters may lie across parts.
  for (const size of [10, 300, 100000, 2000000]) {
    const got = await page.evaluate(async n => { const text = await (await fetch('/words?n=' + n)).text(), json = await (await fetch('/json?n=' + n)).json(); return [text, json.text]; }, size);
    assert.ok(got[0] === words(size).slice(1) && got[1] === words(size), `${size} bytes of text`);
  }
  assert.deepEqual(await page.evaluate(async () => {
    const get = () => fetch('/bytes?n=700000&s=4'), out = [];
    const r = await get(), copy = r.clone(); // two readers of the same parts
    const [a, b] = await Promise.all([r.arrayBuffer(), copy.bytes()]);
    new Uint8Array(a).fill(1);
    out.push(await hex(b), a.byteLength);
    let n = 0;
    const parts = [];
    for await (const part of (await get()).body) { parts.push(part.slice()); n += part.length; part.fill(0); }
    out.push(await hex(await new Blob(parts).arrayBuffer()), n);
    const byob = (await get()).body.getReader({mode: 'byob'}), into = [];
    for (let view = new Uint8Array(100000);;) { const {value, done} = await byob.read(view); if (done) break; into.push(value.slice()); view = new Uint8Array(value.buffer); }
    out.push(await hex(await new Blob(into).arrayBuffer()));
    out.push(await hex(await (await (await fetch('/form?n=300000&s=5')).formData()).get('f').arrayBuffer()));
    const spent = await get();
    await spent.text();
    out.push(await spent.text().catch(e => e.name), spent.bodyUsed);
    return out;
  }), [sha1(noise(700000, 4)), 700000, sha1(noise(700000, 4)), 700000, sha1(noise(700000, 4)), sha1(noise(300000, 5)), 'TypeError', true], 'readers');

  // A stream of the page can hand out the same array again and again.
  assert.deepEqual(await page.evaluate(async () => {
    const same = type => {
      const part = new Uint8Array(3);
      let i = 0;
      return new Response(new ReadableStream({type, pull(c) { if (i === 3) { c.close(); return; } part.fill?.(++i); c.enqueue(type ? new Uint8Array(3).fill(i) : part); }})).bytes();
    };
    class Odd extends Uint8Array { static get [Symbol.species]() { throw Error('asked'); } }
    const odd = new Response(new ReadableStream({start(c) { c.enqueue(new Odd([7, 8])); c.close(); }})).bytes();
    const wrong = new Response(new ReadableStream({start(c) { c.enqueue('text'); }})).bytes().catch(e => e.name);
    return [[...await same()].join(), [...await same('bytes')].join(), [...await odd].join(), await wrong];
  }), ['1,1,1,2,2,2,3,3,3', '1,1,1,2,2,2,3,3,3', '7,8', 'TypeError'], 'streams of the page');

  // The buffer belongs to the window whose method was called.
  assert.deepEqual(await page.evaluate(async () => {
    const w = document.body.appendChild(document.createElement('iframe')).contentWindow, r = await w.fetch(new URL('/bytes?n=5000&s=2', location)), made = await r.arrayBuffer();
    return [made instanceof w.ArrayBuffer, made instanceof ArrayBuffer, await hex(new Uint8Array(made).slice())];
  }), [true, false, sha1(noise(5000, 2))], 'another window');
  assert.deepEqual(await page.evaluate(() => new Promise(resolve => { const w = new Worker('/worker.js'); w.onmessage = e => resolve(e.data); w.postMessage(1); })),
    [sha1(noise(300000, 3)), `300000 ${sha1(noise(300000, 4))}`], 'a worker');

  // Who watches the network sees the same bytes.
  const sent = page.waitForRequest('**/up'), came = page.waitForResponse('**/bytes*');
  await page.evaluate(async () => { await (await fetch('/up', {method: 'POST', body: noise(200000, 6)})).text(); await (await fetch('/bytes?n=200000&s=6')).arrayBuffer(); });
  assert.equal(sha1((await sent).postDataBuffer()), sha1(noise(200000, 6)), 'postData');
  assert.equal(sha1(await (await came).body()), sha1(noise(200000, 6)), 'the body of a response');
  console.log('Large bodies are the same bytes on both sides');
} finally {
  await browser?.close().catch(() => {});
  host.kill();
  server.close();
  server.closeAllConnections();
}
