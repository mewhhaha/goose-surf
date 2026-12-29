// The bytes of a request or a binary message leave the page as they are, for
// whoever is to get them, and the page's process writes little more than those
// bytes. A page's process that lies about them loses its page, and nothing else
// happens. KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const {chromium} = createRequire(process.env.KITESURF_TEST_DEPS ? process.env.KITESURF_TEST_DEPS + '/' : new URL('../examples/', import.meta.url))('playwright-core');
const native = process.env.KS_HOST, root = fileURLToPath(new URL('..', import.meta.url));
// Every fourth kind of body looks like the lines that the page's process writes.
function noise(size, seed = 1) {
  if (seed % 4 === 0) {
    const line = '\n{"post":"close","data":{}}\n#B 7 {"post":"fetch","data":{"id":1}}\n{"idle":-1}\r\n#B 99999999999999999999 x\n';
    return Uint8Array.from({length: size}, (_, i) => line.charCodeAt(i % line.length));
  }
  const bytes = new Uint8Array(size);
  for (let i = 0, x = seed; i < size; i++) { x = Math.imul(x, 1664525) + 1013904223 | 0; bytes[i] = x >>> 24; }
  return bytes;
}
function large(size, seed) { // made sooner than so much noise
  const bytes = new Uint8Array(size), part = noise(50000, seed);
  for (let at = 0; at < size; at += part.length) bytes.set(part.subarray(0, size - at), at);
  return bytes;
}
const sum = data => `${data.length} ${createHash('sha1').update(data).digest('hex')}`;
const wanted = (size, seed) => sum(noise(size, seed));

// What the page's process writes: a line with the length, then the bytes.
const line = message => JSON.stringify(message) + '\n';
const {stdout} = spawnSync(root + 'out/ks-engine', [root + 'out/assets'], {maxBuffer: 1e8, timeout: 20000, input:
  line({t: 'commit', html: '<title>lines</title>', url: 'https://fixture.invalid/', metrics: {width: 160, height: 90, deviceScaleFactor: 1}}) +
  line({t: 'cdp', id: 1, method: 'Runtime.evaluate', params: {expression: `${noise}
    for (const n of [0, 255, 256, 70000]) fetch('/' + n, {method: 'POST', body: noise(n, 4)}); 'done'`}})});
const posts = [];
for (let at = 0; at < stdout.length;) {
  const end = stdout.indexOf(10, at), text = String(stdout.subarray(at, end)), raw = /^#B (\d+) /.exec(text);
  const message = JSON.parse(raw ? text.slice(raw[0].length) : text);
  at = end + 1;
  if (message.post === 'fetch') posts.push([new URL(message.data.url).pathname, !!raw, sum(raw ? stdout.subarray(at, at + Number(raw[1])) : Buffer.from(message.data.body, 'latin1'))]);
  if (raw) at += Number(raw[1]);
}
assert.deepEqual(posts, [0, 255, 256, 70000].map(n => ['/' + n, n >= 256, wanted(n, 4)]));

const got = new Map(); // what came in under a name, for who can't read the answer
let wait = Promise.resolve();
const server = createServer(async (req, res) => {
  const {pathname, searchParams} = new URL(req.url, 'http://x');
  res.on('error', () => {});
  req.on('error', () => {});
  if (req.method === 'POST' || req.method === 'PUT') {
    if (pathname === '/slow') await wait;
    const parts = [];
    try { for await (const data of req) parts.push(data); } catch { got.set(pathname, 'cut'); return; }
    const data = Buffer.concat(parts), name = searchParams.get('name');
    if (name) got.set(name, sum(data));
    if (searchParams.has('to')) { res.writeHead(Number(searchParams.get('status')), {Location: searchParams.get('to')}); res.end(); return; }
    res.setHeader('Content-Type', 'text/plain');
    res.end(pathname === '/form' ? data : sum(data));
    return;
  }
  res.setHeader('Content-Type', pathname.endsWith('.js') ? 'text/javascript' : 'text/html');
  if (pathname === '/worker.js') res.end(`${noise};onmessage = async ({data: [url, size, seed]}) => postMessage(await (await fetch(url, {method: 'POST', body: noise(size, seed)})).text());`);
  else if (pathname === '/service.js') res.end(`oninstall = () => skipWaiting();
    onactivate = e => e.waitUntil(clients.claim());
    onfetch = e => {
      if (e.request.url.includes('/kept')) e.respondWith(e.request.arrayBuffer().then(body => new Response(body)));
      if (e.request.url.includes('/passed')) e.respondWith(fetch(e.request));
    };`);
  else res.end(`<title>raw</title><script>${noise};${large};const post = async (body, url = '/up', o = {}) => (await fetch(url, {method: 'POST', body, ...o})).text();</script><input type=file multiple>`);
});
// Holds the messages that come, unmasked, and answers each with its size.
let messages = [];
server.on('upgrade', (req, socket) => {
  const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  socket.on('error', () => {});
  socket.on('end', () => socket.end());
  let parts = [], have = 0, need = 6;
  socket.on('data', data => {
    parts.push(data);
    have += data.length;
    if (have < need) return;
    let held = Buffer.concat(parts);
    for (;;) {
      parts = [held];
      have = held.length;
      need = have < 6 ? 6 : (held[1] & 127) === 127 ? 14 : (held[1] & 127) === 126 ? 8 : 6;
      if (have < need) return;
      const short = held[1] & 127, at = short === 127 ? 10 : short === 126 ? 4 : 2;
      const length = short === 127 ? Number(held.readBigUInt64BE(2)) : short === 126 ? held.readUInt16BE(2) : short;
      need = at + 4 + length;
      if (have < need) return;
      const mask = held.subarray(at, at + 4), body = Buffer.from(held.subarray(at + 4, at + 4 + length));
      for (let i = 0; i < length; i++) body[i] ^= mask[i & 3];
      if ((held[0] & 15) < 3) {
        messages.push([held[0] & 15, sum(body)]);
        const answer = Buffer.from(String(length));
        socket.write(Buffer.concat([Buffer.from([129, answer.length]), answer]));
      }
      held = held.subarray(need);
    }
  });
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const {port} = server.address(), url = `http://127.0.0.1:${port}/`;

// Between the host and its engine: passes all on, but in small pieces while a page
// asks for /pieces, and writes the bytes in the address when it asks for /lie.
const dir = mkdtempSync(join(tmpdir(), 'ks-uploads-')), between = join(dir, 'engine.mjs');
writeFileSync(between, `#!${process.execPath}
import {spawn} from 'node:child_process';
import {connect, createServer} from 'node:net';
const [, path, assets] = process.argv.slice(2);
const engine = spawn(${JSON.stringify(root + 'out/ks-engine')}, ['--from', path + '-real', assets], {stdio: ['pipe', 'pipe', 'inherit']});
process.stdin.on('end', () => process.exit()).resume();
engine.stdout.once('data', ready => createServer({allowHalfOpen: true}, host => {
  const page = connect(path + '-real');
  let lied = false, pieces = false;
  const pass = async data => {
    if (lied) return;
    const lie = /"url":"[^"]*\\/lie\\?([\\w-]*)(&end)?"/.exec(data.toString('latin1', 0, 100000));
    if (lie) {
      lied = true;
      host.write(Buffer.from(lie[1], 'base64url'));
      if (lie[2]) host.end();
      return;
    }
    if (data.includes('/pieces')) pieces = true;
    if (!pieces) { if (!host.write(data)) await new Promise(done => host.once('drain', done).once('close', done)); return; }
    for (let at = 0, n = 0; at < data.length; at += n) {
      n = at < 3000 ? 1 + at % 7 : 20011;
      host.write(data.subarray(at, at + n));
      await new Promise(setImmediate);
    }
  };
  host.setNoDelay?.(true);
  host.on('error', () => {}).on('close', () => page.destroy()).pipe(page);
  page.on('error', () => {}).on('close', () => { if (!lied) host.destroy(); });
  (async () => { for await (const data of page) await pass(data); })().catch(() => {});
}).listen(path, () => process.stdout.write(ready)));
`, {mode: 0o755});

const running = [];
const start = async (...args) => {
  const host = spawn(native || process.execPath, [...(native ? [] : [root + 'host/ks-serve.mjs']), '--port', '0', ...args], {stdio: ['ignore', 'pipe', 'inherit']});
  running.push(() => host.kill());
  const [text] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(text))[0]);
  running.unshift(() => browser.close());
  const context = browser.contexts()[0], page = await context.newPage();
  page.setDefaultTimeout(20000);
  await page.goto(url);
  return {host, browser, context, page};
};
// What the processes under the host have written so far.
const written = host => {
  const parents = new Map();
  for (const pid of readdirSync('/proc').filter(Number)) {
    try { parents.set(Number(pid), Number(/^PPid:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))[1])); } catch {}
  }
  let sum = 0;
  for (const [pid] of parents) {
    let p = parents.get(pid);
    while (p && p !== host.pid) p = parents.get(p);
    if (p) try { sum += Number(/^wchar: (\d+)/m.exec(readFileSync(`/proc/${pid}/io`, 'utf8'))[1]); } catch {}
  }
  return sum;
};
const until = async (what, why) => {
  for (let i = 0; i < 200; i++) { if (await what()) return; await new Promise(done => setTimeout(done, 50)); }
  assert.fail(why);
};
const sizes = [0, 1, 255, 256, 257, 4096, 65535, 65537, 262145];
const each = (page, sizes) => page.evaluate(sizes => Promise.all(sizes.flatMap((size, i) => {
  const bytes = noise(size, i), wide = new Uint8Array(size + 9);
  wide.set(bytes, 4);
  return [bytes.buffer, wide.subarray(4, size + 4), new Blob([bytes]), new Blob([bytes]).stream()].map(body => post(body, '/up', {duplex: 'half'})).concat(
    [bytes, new Blob([bytes])].map(body => new Promise(done => {
      const x = new XMLHttpRequest();
      x.open('PUT', '/up');
      x.onloadend = () => done(x.responseText);
      x.send(body);
    })), (() => {
      const x = new XMLHttpRequest();
      x.open('POST', '/up', false);
      x.send(bytes);
      return x.responseText;
    })());
})), sizes);
const all = sizes => sizes.flatMap((size, i) => Array(7).fill(wanted(size, i)));

try {
  const {host, browser, context, page} = await start();
  assert.deepEqual(await each(page, sizes), all(sizes), 'sizes');

  // Escaped as JSON these bytes take half as much again.
  for (const kind of ['fetch', 'xhr', 'socket']) {
    const size = 4e6, before = written(host);
    assert.equal(await page.evaluate(([kind, size]) => new Promise(done => {
      const bytes = large(size, 3);
      if (kind === 'fetch') post(bytes).then(done);
      else if (kind === 'xhr') {
        const x = new XMLHttpRequest();
        x.open('POST', '/up');
        x.onload = () => done(x.responseText);
        x.send(bytes);
      } else {
        const s = new WebSocket(location.href.replace('http', 'ws'));
        s.onopen = () => s.send(bytes);
        s.onmessage = ({data}) => { s.close(); done(data); };
      }
    }), [kind, size]), kind === 'socket' ? String(size) : sum(large(size, 3)));
    const took = written(host) - before;
    assert.ok(took >= size && took < size * 1.1, `${kind}: the page's process wrote ${took} bytes for ${size}`);
  }

  // Files and forms.
  await page.setInputFiles('input', [{name: 'a.bin', mimeType: 'application/octet-stream', buffer: Buffer.from(noise(90000, 4))}, {name: 'é.bin', mimeType: 'text/x', buffer: Buffer.from(noise(300, 5))}]);
  assert.deepEqual(await page.evaluate(async () => {
    const [a, b] = document.querySelector('input').files, form = new FormData();
    form.append('a', a);
    form.append('ü', 'ÿ€');
    form.append('b', b);
    const back = await (await fetch('/form', {method: 'POST', body: form})).arrayBuffer();
    const type = new Response(form).headers.get('content-type');
    const said = new TextDecoder('latin1').decode(back);
    const boundary = said.slice(2, said.indexOf('\r'));
    const parsed = await new Response(back, {headers: {'content-type': type.replace(/boundary=.*/, 'boundary=' + boundary)}}).formData();
    const same = async (x, y) => String(new Uint8Array(await x.arrayBuffer())) === String(new Uint8Array(await y.arrayBuffer()));
    return [await post(a), parsed.get('ü'), parsed.get('b').name, await same(parsed.get('a'), a), await same(parsed.get('b'), b)];
  }), [wanted(90000, 4), 'ÿ€', 'é.bin', true, true]);
  assert.deepEqual(await page.evaluate(() => Promise.all([post('é€😀'.repeat(1000)), post(new URLSearchParams({q: 'é'.repeat(1000)}))])),
    [sum(Buffer.from('é€😀'.repeat(1000))), sum(Buffer.from('q=' + '%C3%A9'.repeat(1000)))], 'text');
  assert.deepEqual(await page.evaluate(() => new Promise(done => {
    const x = new XMLHttpRequest(), out = [];
    for (const type of ['loadstart', 'progress', 'load', 'loadend']) x.upload['on' + type] = e => out.push([type, e.loaded, e.total]);
    x.open('POST', '/up');
    x.onload = () => done(out);
    x.send(noise(70000, 1));
  })), [['loadstart', 0, 70000], ['progress', 70000, 70000], ['load', 70000, 70000], ['loadend', 70000, 70000]], 'progress');

  // Redirects send it again, or not at all.
  assert.deepEqual(await page.evaluate(() => Promise.all([307, 308].map(status => post(noise(80000, 4), `/first?name=first&status=${status}&to=${encodeURIComponent('/up?name=second')}`)))), Array(2).fill(wanted(80000, 4)));
  assert.deepEqual([got.get('first'), got.get('second')], Array(2).fill(wanted(80000, 4)));
  assert.match(await page.evaluate(() => post(noise(80000, 4), '/first?status=303&to=/')), /<title>raw/);

  // Aborted while a server takes its time, others go on.
  let go;
  wait = new Promise(done => { go = done; });
  assert.deepEqual(await page.evaluate(async () => {
    const stop = new AbortController(), slow = post(large(12e6, 1), '/slow', {signal: stop.signal}).catch(e => e.name);
    const x = new XMLHttpRequest();
    x.open('POST', '/slow');
    const gone = new Promise(done => { x.onabort = () => done('abort'); });
    x.send(large(12e6, 2));
    await new Promise(done => setTimeout(done, 100));
    stop.abort();
    x.abort();
    const already = post(noise(300, 1), '/up', {signal: AbortSignal.abort()}).catch(e => e.name);
    return [await slow, await gone, await already, await post(noise(70000, 6))];
  }), ['AbortError', 'abort', 'AbortError', wanted(70000, 6)], 'aborted');
  const held = page.evaluate(() => Promise.all([1, 2, 3].map(seed => post(large(6e6, seed), '/slow'))));
  assert.equal(await page.evaluate(() => post(noise(70000, 7))), wanted(70000, 7), 'beside slow ones');
  go();
  assert.deepEqual(await held, [1, 2, 3].map(seed => sum(large(6e6, seed))), 'slow ones');

  // Requests that outlive their page, and their limit.
  assert.deepEqual(await page.evaluate(() => Promise.all([post(noise(65536, 1), '/up', {keepalive: true}), post(noise(65537, 1), '/up', {keepalive: true}).catch(e => e.name)])), [wanted(65536, 1), 'TypeError']);
  const last = await context.newPage();
  await last.goto(url);
  await last.evaluate(() => navigator.sendBeacon('/up?name=beacon', noise(60000, 4)));
  await last.goto('about:blank');
  await until(() => got.has('beacon'), 'the beacon');
  assert.equal(got.get('beacon'), wanted(60000, 4));
  await last.close();

  // Messages, in their order between others. Then what clients hear of them.
  const receive = () => page.evaluate(sizes => new Promise((done, failed) => {
    const s = new WebSocket(location.href.replace('http', 'ws')), out = [];
    s.onerror = failed;
    s.onopen = () => {
      for (const [i, size] of sizes.entries()) {
        const bytes = noise(size, i);
        s.send(i % 3 === 0 ? bytes : i % 3 === 1 ? new Blob([bytes]) : bytes.buffer);
        s.send('é' + i);
      }
      const waiting = s.bufferedAmount;
      s.onmessage = ({data}) => { if (out.push(+data) === sizes.length * 2) setTimeout(() => { done([out, waiting, s.bufferedAmount]); s.close(); }, 50); };
    };
  }), sizes);
  const sent = sizes.flatMap((size, i) => [[2, wanted(size, i)], [1, sum(Buffer.from('é' + i))]]), lengths = sent.map(([, s]) => parseInt(s));
  messages = [];
  assert.deepEqual(await receive(), [lengths, lengths.reduce((a, b) => a + b), 0]);
  assert.deepEqual(messages, sent);
  const frames = [];
  page.on('websocket', ws => ws.on('framesent', ({payload}) => frames.push(typeof payload === 'string' ? [1, sum(Buffer.from(payload))] : [2, sum(payload)])));
  await receive(); // Playwright leaves out the empty one
  assert.deepEqual(frames, sent.slice(1), 'what clients hear of messages');

  // Clients that listen, and that hold or change a request.
  for (const seed of [4, 5]) {
    const asked = page.waitForRequest(r => r.url().endsWith('/heard'));
    assert.equal(await page.evaluate(seed => post(noise(90000, seed), '/heard'), seed), wanted(90000, seed));
    assert.equal(sum((await asked).postDataBuffer()), wanted(90000, seed), 'what clients hear of a request');
  }
  const seen = [];
  await page.route('**/routed*', route => {
    seen.push(sum(route.request().postDataBuffer()));
    const {search} = new URL(route.request().url());
    return search === '?change' ? route.continue({postData: Buffer.from(noise(70000, 9))}) : search === '?answer' ? route.fulfill({body: 'answered'}) : route.continue();
  });
  assert.deepEqual(await page.evaluate(async () => [await post(noise(90000, 4), '/routed'), await post(noise(90000, 4), '/routed?change'), await post(noise(90000, 4), '/routed?answer')]),
    [wanted(90000, 4), wanted(70000, 9), 'answered']);
  assert.deepEqual(seen, Array(3).fill(wanted(90000, 4)), 'what clients intercept');
  await page.unroute('**/routed*');

  // Workers, a frame of another site, and a service worker.
  assert.deepEqual(await page.evaluate(() => {
    const worker = new Worker('/worker.js');
    return new Promise((done, failed) => { worker.onmessage = ({data}) => done(data); worker.onerror = failed; worker.postMessage(['/up', 300000, 8]); });
  }), wanted(300000, 8));
  await page.evaluate(src => new Promise(done => {
    const frame = document.createElement('iframe');
    frame.onload = done;
    frame.src = src;
    document.body.append(frame);
  }), `http://localhost:${port}/`);
  assert.deepEqual(await each(page.frames()[1], [300, 300000]), all([300, 300000]));
  assert.deepEqual(await page.evaluate(async () => {
    await navigator.serviceWorker.register('/service.js');
    await navigator.serviceWorker.ready;
    while (!navigator.serviceWorker.controller) await new Promise(done => setTimeout(done, 20));
    const kept = new Uint8Array(await (await fetch('/kept', {method: 'POST', body: noise(300000, 4)})).arrayBuffer());
    const want = noise(300000, 4);
    return [kept.length, kept.every((b, i) => b === want[i]), await post(noise(300000, 5), '/passed')];
  }), [300000, true, wanted(300000, 5)]);

  // However the pieces fall, the bytes are the same.
  const {host: other, browser: second, context: tabs, page: good} = await start('--engine', between);
  await good.evaluate(() => fetch('/pieces'));
  assert.deepEqual(await each(good, [0, 255, 256, 257, 70000]), all([0, 255, 256, 257, 70000]), 'in pieces');

  // A page's process that writes something else has lost its page, whatever it
  // claimed. The rest of the browser neither ends nor sets memory aside.
  const lie = async (bytes, end) => {
    const page = await tabs.newPage();
    await page.goto(url);
    const over = new Promise(done => page.once('crash', () => done('crashed')));
    page.evaluate(address => { fetch(address); }, '/lie?' + Buffer.from(bytes).toString('base64url') + (end ? '&end' : '')).catch(() => {});
    return {page, over};
  };
  const head = '{"post":"fetch","data":{"id":9,"kind":"fetch","url":"' + url + 'up?name=lied","method":"POST","headers":[]}}\n';
  const claims = ['', ' ', 'x ', '-1 ', '+4 ', '4', '4x ', '99999999999999999999 ', '18446744073709551620 ', '2000000000 ', ...(native ? ['134217728 '] : [])];
  const heads = ['', '{', 'null', '4', '[]', '{}', '{"idle":0}', '{"id":1,"result":{}}', '{"post":"fetch"}', '{"post":"fetch","data":null}', '{"post":"fetch","data":"x"}',
    '{"post":"constructor","data":{}}', '{"post":["fetch"],"data":{}}', '{"post":"navigate","data":{"url":"/"}}', '{"post":"close","data":{}}'];
  const lies = [...claims.map(n => ['#B ' + n + head + 'four']), ...heads.map(h => ['#B 4 ' + h + '\nfour']),
    ['#B 100000000 ' + head + 'cut short', true], ['#B 100000000 ' + head.slice(0, 40), true]];
  for (let at = 0; at < lies.length; at += 6) {
    await Promise.all(lies.slice(at, at + 6).map(async ([bytes, end]) => {
      const {page, over} = await lie(bytes, end);
      const late = new Promise(done => setTimeout(done, 10000, 'lives'));
      assert.equal(await Promise.race([over, late]), 'crashed', JSON.stringify(bytes.slice(0, 80)));
      await page.close().catch(() => {});
    }));
    assert.equal(await good.evaluate(() => post(noise(70000, 4))), wanted(70000, 4), 'after lies');
  }
  assert.ok(!got.has('lied'));
  const resident = () => Number(/^VmRSS:\s+(\d+)/m.exec(readFileSync(`/proc/${other.pid}/status`, 'utf8'))[1]) / 1024;
  const before = resident();
  for (let i = 0; i < 4; i++) await lie('#B 100000000 ' + head + 'and no more');
  await new Promise(done => setTimeout(done, 300));
  assert.equal(await good.evaluate(() => post(noise(70000, 4))), wanted(70000, 4), 'beside one that says no more');
  const more = resident() - before;
  assert.ok(more < 100, `the host took ${more} MiB for what never came`);
  // An empty one is allowed, and the lines after it still count.
  await lie('#B 0 ' + head + head.replace('lied', 'plain'));
  await until(() => got.has('lied') && got.has('plain'), 'requests without bytes');
  assert.deepEqual([got.get('lied'), got.get('plain')], Array(2).fill(sum(Buffer.alloc(0))));
  console.log('Bytes leave the page as they are, and lies about them end only the page that tells them');
} finally {
  for (const end of running) await Promise.resolve(end()).catch(() => {});
  server.close();
  server.closeAllConnections();
  rmSync(dir, {recursive: true, force: true});
}
