// The bytes of a fetched body or a binary message reach the page as they are, however they arrive
// and whatever else the page does meanwhile, and the page's process reads
// little more than those bytes. KS_HOST names a native host; without it the
// Node host runs.
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {readFileSync, readdirSync} from 'node:fs';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {crc32, deflateSync} from 'node:zlib';

const {chromium} = createRequire(process.env.KITESURF_TEST_DEPS ? process.env.KITESURF_TEST_DEPS + '/' : new URL('../examples/', import.meta.url))('playwright-core');
const native = process.env.KS_HOST;
// The page makes the same bytes to compare with. Every fourth kind of body
// looks like the lines that the host writes to the page's process.
function noise(size, seed = 1) {
  if (seed % 4 === 0) {
    const line = '\n#B 7 {"t":"fetched","id":1,"r":{"error":"no"}}\n{"t":"leave"}\r\n#B 99999999999999999999 x\n';
    return Uint8Array.from({length: size}, (_, i) => line.charCodeAt(i % line.length));
  }
  const bytes = new Uint8Array(size);
  for (let i = 0, x = seed; i < size; i++) { x = Math.imul(x, 1664525) + 1013904223 | 0; bytes[i] = x >>> 24; }
  return bytes;
}
const helpers = `const noise = ${noise};
const made = new Map();
const same = (data, size, seed) => {
  const got = new Uint8Array(data), key = size + ' ' + seed;
  if (!made.has(key)) made.set(key, noise(size, seed));
  const want = made.get(key);
  if (got.length !== size) return 'length ' + got.length;
  for (let i = 0; i < size; i++) if (got[i] !== want[i]) return 'differs at ' + i;
  return 'same';
};
const collect = async (body, wait = 0) => {
  const parts = [], reader = body.getReader();
  let failed = false;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      parts.push(...value);
      if (wait) await new Promise(next => setTimeout(next, wait));
    }
  } catch { failed = true; }
  return {parts, failed};
};`;
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
};
const [width, height] = [120, 90], pixels = Buffer.from(noise(width * height * 3));
const png = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'),
  chunk('IHDR', Buffer.from([0, 0, 0, width, 0, 0, 0, height, 8, 2, 0, 0, 0])),
  chunk('IDAT', deflateSync(Buffer.concat(Array.from({length: height}, (_, y) => Buffer.concat([Buffer.alloc(1), pixels.subarray(y * width * 3, (y + 1) * width * 3)]))))),
  chunk('IEND', Buffer.alloc(0))]);

// The lines themselves: a length that is wrong or a body that is cut short ends
// the input, and nothing after it runs.
const root = fileURLToPath(new URL('..', import.meta.url));
const line = message => JSON.stringify(message) + '\n';
const evaluate = (id, expression) => line({t: 'cdp', id, method: 'Runtime.evaluate', params: {expression, returnByValue: true}});
const start = line({t: 'commit', html: '<title>lines</title>', url: 'https://fixture.invalid/', metrics: {width: 160, height: 90, deviceScaleFactor: 1}}) +
  evaluate(1, `got = []; for (const p of ['/a', '/b']) fetch(p).then(r => r.arrayBuffer()).then(b => got.push(p, ...new Uint8Array(b)), e => got.push(p, e.name))`);
const head = (id, r) => line({t: 'fetched', id, r: {status: 200, statusText: 'OK', headers: [], url: 'https://fixture.invalid/', ...r}});
const lines = (...parts) => {
  const {stdout, status, signal} = spawnSync(root + 'out/ks-engine', [root + 'out/assets'], {input: Buffer.concat(parts.map(p => Buffer.from(p))), timeout: 20000});
  assert.deepEqual([status, signal], [0, null]);
  const answer = String(stdout).split('\n').find(l => l.startsWith('{"id":2,'));
  return answer && JSON.parse(answer).result.result.value;
};
const every = Uint8Array.from({length: 256}, (_, i) => i);
assert.deepEqual(lines(start, '#B 256 ', head(1, {raw: 'body'}), every, '#B 0 ', head(2, {raw: 'body'}), evaluate(2, 'got')), ['/a', ...every, '/b']);
for (const bad of ['#B ', '#B x ', '#B -1 ', '#B 1', '#B 99999999999999999999 ', '#B 18446744073709551617 ', '#B 100000 ']) {
  assert.equal(lines(start, bad, head(1, {raw: 'body'}), every, '\n', evaluate(2, 'got')), undefined, bad);
}

const server = createServer(async (req, res) => {
  const {pathname, searchParams} = new URL(req.url, 'http://x');
  const size = Number(searchParams.get('size')), seed = Number(searchParams.get('seed') ?? 1);
  res.on('error', () => {});
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (searchParams.has('keep')) res.setHeader('Cache-Control', 'max-age=600');
  if (pathname === '/bytes') { res.setHeader('Content-Type', 'application/octet-stream'); res.end(noise(size, seed)); return; }
  if (pathname === '/pieces' || pathname === '/cut') {
    const data = noise(size, seed);
    res.setHeader('Content-Type', 'application/octet-stream');
    if (pathname === '/cut') res.setHeader('Content-Length', size * 2);
    for (let at = 0; at < size; at += 5000) {
      res.write(data.subarray(at, at + 5000));
      await new Promise(done => setTimeout(done, 10));
    }
    if (pathname === '/cut') res.destroy(); else res.end();
    return;
  }
  if (pathname === '/image') { res.setHeader('Content-Type', 'image/png'); res.end(png); return; }
  if (pathname === '/worker.js' || pathname === '/service.js') {
    res.setHeader('Content-Type', 'text/javascript');
    res.end(helpers + (pathname === '/worker.js'
      ? `onmessage = async ({data: [url, size, seed]}) => postMessage(same(await (await fetch(url)).arrayBuffer(), size, seed));`
      : `oninstall = () => skipWaiting();
         onactivate = e => e.waitUntil(clients.claim());
         onfetch = e => { if (e.request.url.includes('/made')) e.respondWith(new Response(noise(300000, 5))); };`));
    return;
  }
  res.setHeader('Content-Type', 'text/html');
  res.end(`<title>raw</title><script>${helpers}</script>`);
});
// Sends messages of the sizes in the address, and holds what comes back.
let held = Buffer.alloc(0);
server.on('upgrade', (req, socket) => {
  const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  socket.on('error', () => {});
  socket.on('end', () => socket.end());
  held = Buffer.alloc(0);
  socket.on('data', data => { held = Buffer.concat([held, data]); });
  for (const [seed, size] of req.url.slice(1).split(',').entries()) {
    const length = Buffer.alloc(8);
    length.writeBigUInt64BE(BigInt(size));
    socket.write(Buffer.concat([Buffer.from(size < 126 ? [130, size] : size < 65536 ? [130, 126] : [130, 127]), size < 126 ? length.subarray(8) : size < 65536 ? length.subarray(6) : length]));
    socket.write(noise(Number(size), seed));
  }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const {port} = server.address(), url = `http://127.0.0.1:${port}/`;
const host = spawn(native || process.execPath, [...(native ? [] : [fileURLToPath(new URL('../host/ks-serve.mjs', import.meta.url))]), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
// What the processes under the host have read so far.
const read = () => {
  const parents = new Map();
  for (const pid of readdirSync('/proc').filter(Number)) {
    try { parents.set(Number(pid), Number(/^PPid:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))[1])); } catch {}
  }
  let sum = 0;
  for (const [pid] of parents) {
    let p = parents.get(pid);
    while (p && p !== host.pid) p = parents.get(p);
    if (p) try { sum += Number(/^rchar: (\d+)/m.exec(readFileSync(`/proc/${pid}/io`, 'utf8'))[1]); } catch {}
  }
  return sum;
};
let browser;
try {
  const [line] = await once(host.stdout, 'data');
  browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const context = browser.contexts()[0], page = await context.newPage();
  page.setDefaultTimeout(20000);
  await page.goto(url);

  const each = (page, sizes, extra = '') => page.evaluate(async ([sizes, extra]) => {
    const out = [];
    for (const [i, size] of sizes.entries()) {
      const url = `/bytes?size=${size}&seed=${i}${extra}`;
      out.push(same(await (await fetch(url)).arrayBuffer(), size, i));
      out.push(same(await (await (await fetch(url)).blob()).arrayBuffer(), size, i));
      out.push(await new Promise(done => {
        const x = new XMLHttpRequest();
        x.open('GET', url);
        x.responseType = 'arraybuffer';
        x.onloadend = () => done(same(x.response, size, i));
        x.send();
      }));
      const now = new XMLHttpRequest();
      now.open('GET', url, false);
      now.overrideMimeType('text/plain; charset=x-user-defined');
      now.send();
      out.push(same(Uint8Array.from(now.responseText, c => c.charCodeAt(0)), size, i));
    }
    return [...new Set(out)];
  }, [sizes, extra]);
  const sizes = [0, 1, 255, 256, 257, 4096, 65535, 65537, 262145];
  assert.deepEqual(await each(page, sizes), ['same'], 'sizes');
  assert.deepEqual(await each(page, sizes, '&keep'), ['same'], 'cached');
  assert.deepEqual(await each(page, sizes, '&keep'), ['same'], 'cached again');

  // Escaped as JSON these bytes take half as much again.
  for (const kind of ['fetch', 'xhr', 'cached']) {
    const size = 4e6, before = read();
    assert.equal(await page.evaluate(async ([kind, size]) => {
      const url = `/bytes?size=${size}&seed=3${kind === 'cached' ? '&keep' : ''}`;
      if (kind === 'fetch') return (await (await fetch(url)).arrayBuffer()).byteLength;
      return new Promise(done => {
        const x = new XMLHttpRequest();
        x.open('GET', url);
        x.responseType = 'arraybuffer';
        x.onloadend = () => done(x.response.byteLength);
        x.send();
      });
    }, [kind, size]), size);
    const took = read() - before;
    assert.ok(took >= size && took < size * 1.1, `${kind}: the page's process read ${took} bytes for ${size}`);
  }

  assert.deepEqual(await page.evaluate(async src => {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = [image.naturalWidth, image.naturalHeight];
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const rgb = context.getImageData(0, 0, canvas.width, canvas.height).data.filter((_, i) => i % 4 !== 3);
    return [canvas.width, canvas.height, same(rgb, rgb.length, 1)];
  }, '/image'), [width, height, 'same']);

  // Pieces, with other work between them and a slow reader.
  assert.equal(await page.evaluate(async () => {
    const {parts, failed} = await collect((await fetch('/pieces?size=120000&seed=2')).body, 15);
    return failed || same(parts, 120000, 2);
  }), 'same');
  page.on('dialog', async dialog => {
    await new Promise(done => setTimeout(done, 150));
    await dialog.accept('yes');
  });
  for (const seed of [2, 4]) {
    assert.deepEqual(await page.evaluate(async seed => {
      const url = `/pieces?size=200000&seed=${seed}`, all = [fetch(url), fetch(url)].map(async r => (await r).arrayBuffer());
      await new Promise(done => setTimeout(done, 60));
      const said = prompt('?');
      const x = new XMLHttpRequest();
      x.open('GET', '/bytes?size=300', false);
      x.send();
      return [said, x.responseText.length > 0, ...(await Promise.all(all)).map(data => same(data, 200000, seed))];
    }, seed), ['yes', true, 'same', 'same'], 'a dialog between the pieces');
  }
  const session = await context.newCDPSession(page);
  await session.send('Debugger.enable');
  session.on('Debugger.paused', async () => {
    await new Promise(done => setTimeout(done, 150));
    await session.send('Debugger.resume');
  });
  assert.equal(await page.evaluate(async () => {
    const data = fetch('/pieces?size=200000&seed=4').then(r => r.arrayBuffer());
    await new Promise(done => setTimeout(done, 60));
    debugger;
    return same(await data, 200000, 4);
  }), 'same', 'a pause between the pieces');
  await session.detach();

  assert.deepEqual(await page.evaluate(async () => {
    const {parts, failed} = await collect((await fetch('/cut?size=50000&seed=3')).body);
    return [failed, same(parts, parts.length, 3), parts.length > 0];
  }), [true, 'same', true], 'cut short');
  assert.deepEqual(await page.evaluate(async () => {
    const stop = new AbortController(), r = await fetch('/pieces?size=400000', {signal: stop.signal}), reader = r.body.getReader();
    await reader.read();
    stop.abort();
    const why = await reader.read().then(() => 'read', e => e.name);
    return [why, same(await (await fetch('/bytes?size=70000&seed=6')).arrayBuffer(), 70000, 6)];
  }), ['AbortError', 'same'], 'aborted');

  // Messages, there and back.
  const receive = sizes => page.evaluate(sizes => new Promise((done, failed) => {
    const out = [];
    window.socket = new WebSocket(location.href.replace('http', 'ws') + sizes);
    socket.binaryType = 'arraybuffer';
    socket.onerror = failed;
    socket.onmessage = ({data}) => {
      out.push(same(data, sizes[out.length], out.length));
      if (out.length === sizes.length) done([...new Set(out)]);
    };
  }), sizes);
  assert.deepEqual(await receive([0, 1, 125, 126, 255, 256, 65535, 65536, 300000]), ['same'], 'messages');
  const before = read();
  assert.deepEqual(await receive([4e6]), ['same']);
  const took = read() - before;
  assert.ok(took >= 4e6 && took < 4.4e6, `a message: the page's process read ${took} bytes for 4000000`);
  await page.evaluate(() => socket.send(noise(300000, 5)));
  for (let i = 0; held.length < 300014 && i < 100; i++) await new Promise(done => setTimeout(done, 50));
  assert.equal(held.length, 300014);
  assert.ok(held.subarray(14).map((v, i) => v ^ held[10 + (i & 3)]).equals(noise(300000, 5)), 'a message from the page');
  await page.evaluate(() => socket.close());

  // Bodies that the client answers or reads.
  await page.route('**/routed*', route => route.fulfill({status: 200, contentType: 'application/octet-stream', body: Buffer.from(noise(90000, 7))}));
  assert.equal(await page.evaluate(async () => same(await (await fetch('/routed')).arrayBuffer(), 90000, 7)), 'same');
  await page.unroute('**/routed*');
  await page.route('**/bytes*', route => route.continue());
  for (const seed of [4, 5]) {
    const answer = page.waitForResponse(r => r.url().includes('/bytes'));
    assert.equal(await page.evaluate(async seed => same(await (await fetch(`/bytes?size=300000&seed=${seed}`)).arrayBuffer(), 300000, seed), seed), 'same');
    assert.ok((await (await answer).body()).equals(noise(300000, seed)), 'what the client reads');
  }
  await page.unroute('**/bytes*');

  // Workers, and a frame of another site.
  assert.deepEqual(await page.evaluate(() => {
    const worker = new Worker('/worker.js');
    return Promise.all([['/bytes?size=300000&seed=8', 300000, 8], ['/pieces?size=60000&seed=9', 60000, 9]].map(ask => new Promise((done, failed) => {
      worker.addEventListener('message', ({data}) => done(data));
      worker.onerror = failed;
      worker.postMessage(ask);
    })));
  }), ['same', 'same']);
  await page.evaluate(src => new Promise(done => {
    const frame = document.createElement('iframe');
    frame.onload = done;
    frame.src = src;
    document.body.append(frame);
  }), `http://localhost:${port}/`);
  const frame = page.frames()[1];
  assert.deepEqual(await each(frame, [300, 300000]), ['same']);
  assert.equal(await page.evaluate(async () => {
    await navigator.serviceWorker.register('/service.js');
    await navigator.serviceWorker.ready;
    while (!navigator.serviceWorker.controller) await new Promise(done => setTimeout(done, 20));
    return same(await (await fetch('/made')).arrayBuffer(), 300000, 5);
  }), 'same');
  console.log('Bodies and messages reach the page as raw bytes');
} finally {
  await browser?.close().catch(() => {});
  host.kill();
  server.close();
  server.closeAllConnections();
}
