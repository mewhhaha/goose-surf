// HTTP/2 on either host: requests and sockets on the origins that KS_FIXTURE_H2
// names, HTTP/1.1 everywhere else, and servers that break the protocol.
//   [KS_HOST=out/ks-serve] node test/http2.mjs [name]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createSecureServer } from 'node:http2';
import { createServer as createSecure } from 'node:https';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer as createTls } from 'node:tls';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { WebSocketConnection } from '../host/websocket.mjs';
import { fixtureAuthority } from './fixture-ca.mjs';

const deps = process.env.KITESURF_TEST_DEPS ?? join(process.env.HOME, '.cache/kitesurf-goose-deps');
const { chromium } = createRequire(deps + '/')('playwright-core');
const native = process.env.KS_HOST || null;
const dir = mkdtempSync(join(tmpdir(), 'ks-h2-'));
const ca = fixtureAuthority(), pair = ca.issue(), authority = join(dir, 'ca.pem');
writeFileSync(authority, ca.pem);
const sha = data => createHash('sha256').update(data).digest('hex');
const servers = [], hosts = [];
const listen = async server => {
  servers.push(server);
  server.connections = 0;
  server.on('connection', () => server.connections++);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `https://localhost:${server.address().port}`;
};
function start(settings) {
  const env = { ...process.env, NODE_EXTRA_CA_CERTS: authority };
  for (const name of Object.keys(env)) if (/^KS_FIXTURE_|^NODE_TLS_/.test(name)) delete env[name];
  const host = spawn(native ?? process.execPath, [...(native ? [] : [fileURLToPath(new URL('../host/ks-serve.mjs', import.meta.url))]), '--port', '0'],
    { env: { ...env, ...settings }, stdio: ['ignore', 'pipe', 'pipe'] });
  hosts.push(host);
  host.errors = '';
  host.stderr.on('data', data => { host.errors += data; });
  return host;
}
async function launch(origins, choosers = origins) {
  const host = start({ KS_FIXTURE_ORIGINS: origins.join(','), KS_FIXTURE_CA: authority, ...(choosers.length ? { KS_FIXTURE_H2: choosers.join(',') } : {}) });
  const [line] = await once(host.stdout, 'data', { signal: AbortSignal.timeout(20000) });
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  return { page: await browser.contexts()[0].newPage(), browser, close: async () => { await browser.close(); host.kill(); } };
}
// Frames for servers that do without Node's library.
const frame = (kind, flags, stream, ...body) => {
  const data = Buffer.concat(body.map(b => typeof b === 'number' ? Buffer.from([b]) : Buffer.from(b))), head = Buffer.alloc(9);
  head.writeUIntBE(data.length, 0, 3);
  head[3] = kind; head[4] = flags;
  head.writeUInt32BE(stream, 5);
  return Buffer.concat([head, data]);
};
const SETTINGS = frame(4, 0, 0), OK = 0x88;
const text = (page, url) => page.evaluate(url => fetch(url).then(r => r.text()).catch(e => e.name), url);

const large = randomBytes(9 << 20), many = 'v'.repeat(900);
const seen = [];
let closing;
const app = createSecureServer({ ...pair, settings: { enableConnectProtocol: true } });
app.on('stream', async (stream, headers) => {
  const path = headers[':path'];
  seen.push([path, headers]);
  stream.on('error', () => {});
  const answer = (body, more = {}) => { stream.respond({ ':status': 200, ...more }); stream.end(body); };
  if (headers[':method'] === 'CONNECT') {
    if (path === '/refused') { stream.respond({ ':status': 403 }); return stream.end(); }
    stream.respond({ ':status': 200, 'set-cookie': 'ws=3', ...(headers['sec-websocket-protocol'] ? { 'sec-websocket-protocol': 'two' } : {}) });
    if (path === '/login') {
      // Closing frames without a code, from both ends.
      stream.write('\x81\x04stop', 'latin1');
      return stream.once('data', data => { closing = data; stream.end(Buffer.from([0x88, 0])); });
    }
    // The opening that it writes belongs to HTTP/1.
    let opened = false;
    const ws = new WebSocketConnection({ headers: { 'sec-websocket-key': '' } }, {
      write(data) { if (opened) stream.write(data); opened = true; },
      on: (...args) => stream.on(...args), cork: () => stream.cork(), uncork: () => stream.uncork(), end: () => stream.end(), setNoDelay() {},
    }, Buffer.alloc(0));
    ws.onmessage = text => text === 'bye' ? ws.close(4001) : text === 'drop' ? stream.close(2) : ws.send(text);
    return;
  }
  if (path === '/app') return answer('<title>two</title><script src=/script.js></script>', { 'content-type': 'text/html', 'set-cookie': ['a=1', 'b=2'] });
  if (path === '/script.js') return answer('globalThis.ran = isSecureContext && location.protocol', { 'content-type': 'text/javascript' });
  if (path === '/large') return answer(large);
  if (path === '/gzip') return answer(gzipSync('packed'), { 'content-encoding': 'gzip' });
  if (path === '/none') { stream.respond({ ':status': 204 }); return stream.end(); }
  if (path === '/hints') { stream.additionalHeaders({ ':status': 103, link: '</a>; rel=preload' }); return answer('hinted'); }
  if (path === '/trailers') {
    stream.respond({ ':status': 200 }, { waitForTrailers: true });
    stream.on('wantTrailers', () => stream.sendTrailers({ 'x-after': 'yes' }));
    return stream.end('body');
  }
  if (path === '/many') return answer('', Object.fromEntries(Array.from({ length: 40 }, (_, i) => ['x-' + i, i % 2 ? many : randomBytes(450).toString('hex')])));
  if (path.startsWith('/to?')) { stream.respond({ ':status': 302, location: decodeURIComponent(path.slice(4)) }); return stream.end(); }
  // It answers before it has read anything, and wants no more.
  if (path === '/early') { stream.respond({ ':status': 413 }); stream.end('too much'); return stream.close(0); }
  const parts = [];
  for await (const part of stream) parts.push(part);
  answer(path === '/upload' ? sha(Buffer.concat(parts)) : headers[':method'] + ' ' + Buffer.concat(parts));
});
const here = await listen(app);

const checks = {
  async loads() {
    const { page, close } = await launch([here]);
    const cdp = await page.context().newCDPSession(page), protocols = new Map(), handshakes = [];
    cdp.on('Network.responseReceived', ({ response }) => protocols.set(new URL(response.url).pathname, response.protocol));
    cdp.on('Network.webSocketHandshakeResponseReceived', ({ response }) => handshakes.push(response.status));
    await cdp.send('Network.enable');
    assert.equal((await page.goto(here + '/app')).status(), 200);
    assert.deepEqual(await page.evaluate(() => [document.title, ran, document.cookie]), ['two', 'https:', 'a=1; b=2']);
    const got = await page.evaluate(async () => {
      const hash = async data => [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))].map(b => b.toString(16).padStart(2, '0')).join('');
      const body = new Uint8Array(3 << 20).map((_, i) => i * 7), text = (url, options) => fetch(url, options).then(r => r.text());
      const many = await fetch('/many'), none = await fetch('/none');
      return { large: await hash(await (await fetch('/large')).arrayBuffer()), upload: await text('/upload', { method: 'POST', body }) === await hash(body),
        gzip: await text('/gzip'), none: [none.status, none.statusText, await none.text()], hints: await text('/hints'), trailers: await text('/trailers'),
        many: [...many.headers].filter(([name]) => name.startsWith('x-')).map(([, value]) => value.length),
        head: (await fetch('/ok', { method: 'HEAD' })).status, patch: await text('/ok', { method: 'PATCH', body: 'é' }), post: await text('/ok', { method: 'POST' }),
        early: (await fetch('/early', { method: 'POST', body })).status, moved: await text('/to?' + encodeURIComponent('/ok')),
        after: await text('/ok'), beside: (await Promise.all(Array.from({ length: 30 }, (_, i) => text('/ok?' + i)))).join() };
    });
    assert.deepEqual(got, { large: sha(large), upload: true, gzip: 'packed', none: [204, '', ''], hints: 'hinted', trailers: 'body', many: Array(40).fill(900),
      head: 200, patch: 'PATCH é', post: 'POST ', early: 413, moved: 'GET ', after: 'GET ', beside: Array(30).fill('GET ').join() });
    assert.deepEqual([...new Set(protocols.values())], ['h2'], JSON.stringify([...protocols]));
    const [, sent] = seen.findLast(([path]) => path === '/ok');
    assert.deepEqual([sent[':authority'], sent[':scheme'], sent.cookie, sent.host, sent.connection], [here.slice(8), 'https', 'a=1; b=2', undefined, undefined]);
    // What a client says of Host and Connection has no place here.
    await cdp.send('Network.setExtraHTTPHeaders', { headers: { Host: 'other.test', Connection: 'close', 'X-More': 'yes' } });
    assert.equal(await text(page, '/ok'), 'GET ');
    await cdp.send('Network.setExtraHTTPHeaders', { headers: {} });
    const [, told] = seen.findLast(([path]) => path === '/ok');
    assert.deepEqual([told[':authority'], told['x-more'], told.host, told.connection], [here.slice(8), 'yes', undefined, undefined]);
    // One after the other, requests share a connection.
    const before = app.connections;
    await page.evaluate(async () => { for (let i = 0; i < 10; i++) await (await fetch('/ok')).text(); });
    assert.ok(app.connections - before <= 1, `${app.connections - before} connections for ten requests`);
    const connected = app.connections;
    const sockets = await page.evaluate(async () => {
      const run = (path, messages, protocols = [], login = '') => new Promise(done => {
        const ws = new WebSocket(location.origin.replace('https://', 'wss://' + login) + path, protocols), heard = [];
        ws.binaryType = 'arraybuffer';
        ws.onopen = () => messages.forEach(m => ws.send(m));
        ws.onmessage = e => { heard.push(e.data.length); if (e.data === 'end') ws.close(4000, 'done'); if (e.data === 'stop') ws.close(); };
        ws.onerror = () => heard.push('error');
        ws.onclose = e => done([ws.protocol, heard, e.code, e.reason, e.wasClean]);
      });
      return [await run('/echo', ['a', 'é'.repeat(200000), 'b'.repeat(100), 'end']), await run('/echo', ['bye'], ['one', 'two']),
        await run('/echo', ['drop']), await run('/refused', []), await run('/login', [], [], 'a%3Ab:c%@')];
    });
    assert.deepEqual(sockets, [['', [1, 200000, 100, 3], 4000, '', true], ['two', [], 4001, '', true], ['', ['error'], 1006, '', false], ['', ['error'], 1006, '', false],
      ['', [4], 1005, '', true]]);
    assert.equal(seen.find(([path]) => path === '/login')[1].authorization, 'Basic ' + Buffer.from('a:b:c%').toString('base64'));
    assert.deepEqual([closing.length, ...closing.subarray(0, 2)], [6, 0x88, 0x80]);
    // What one sends never takes from the room that the server gives another.
    assert.equal(app.connections - connected, 5);
    const [, socket] = seen.find(([path]) => path === '/echo');
    assert.deepEqual([socket[':protocol'], socket['sec-websocket-version'], socket['sec-websocket-key'], socket.origin], ['websocket', '13', undefined, here]);
    assert.deepEqual(handshakes, [200, 200, 200, 200]);
    assert.equal(await page.evaluate(() => document.cookie), 'a=1; b=2; ws=3');
    await close();
  },

  // A server that never makes more room, as that of web-platform-tests.
  async room() {
    const taken = [];
    const url = await listen(createTls({ ...pair, ALPNProtocols: ['h2'] }, socket => {
      const at = taken.push(0) - 1;
      let heard = Buffer.alloc(0), opened = false;
      socket.on('error', () => {});
      socket.write(SETTINGS);
      socket.on('data', data => {
        heard = Buffer.concat([heard, data]);
        if (!opened) { if (heard.length < 24) return; heard = heard.subarray(24); opened = true; }
        while (heard.length >= 9 && heard.length >= 9 + heard.readUIntBE(0, 3)) {
          const size = heard.readUIntBE(0, 3), kind = heard[3], last = heard[4] & 1, stream = heard.readUInt32BE(5);
          heard = heard.subarray(9 + size);
          if (kind === 0) taken[at] += size;
          if (kind < 2 && last) socket.write(Buffer.concat([frame(1, 4, stream, OK), frame(0, 1, stream, 'good')]));
        }
      });
    }));
    const { page, close } = await launch([url]);
    await page.goto(url);
    const got = await page.evaluate(async () => {
      const heard = [];
      for (const size of [30000, 30000, 30000, 65535, 0, 1]) heard.push(await (await fetch('/', { method: 'POST', body: 'x'.repeat(size) })).text());
      return heard;
    });
    assert.deepEqual(got, Array(6).fill('good'));
    assert.ok(taken.every(size => size <= 65535) && taken.reduce((a, b) => a + b) === 155536, taken.join());
    await close();
  },

  // Answers that come all at once, in every number of reads. The host stops now and
  // then to let others go on, also right at the end, where nothing tells it to go on.
  async bursts() {
    const noise = randomBytes(3 << 20), plain = Buffer.alloc(16384);
    let asked = 0;
    const url = await listen(createTls({ ...pair, ALPNProtocols: ['h2'] }, socket => {
      let heard = Buffer.alloc(0), opened = false;
      socket.on('error', () => {});
      // Its own settings, and that it has the client's.
      socket.write(Buffer.concat([SETTINGS, frame(4, 1, 0)]));
      socket.on('data', data => {
        heard = Buffer.concat([heard, data]);
        if (!opened) { if (heard.length < 24) return; heard = heard.subarray(24); opened = true; }
        while (heard.length >= 9 && heard.length >= 9 + heard.readUIntBE(0, 3)) {
          const kind = heard[3], stream = heard.readUInt32BE(5), packed = !(heard[4] & 1);
          heard = heard.subarray(9 + heard.readUIntBE(0, 3));
          if (kind !== 1) continue;
          // The next one comes on a new connection, which has all of its room again.
          const n = asked++, parts = [frame(7, 0, 0, [0, 0, 0, stream, 0, 0, 0, 0])];
          // One with a body of its own asks for a compressed answer.
          if (packed) {
            const body = gzipSync(noise.subarray(0, 1900000 + 16384 * (n % 40)), { level: 1 });
            parts.push(frame(1, 4, stream, OK, 0, 16, 'content-encoding', 4, 'gzip'));
            for (let at = 0; at < body.length; at += 16384) parts.push(frame(0, at + 16384 < body.length ? 0 : 1, stream, body.subarray(at, at + 16384)));
          } else {
            // Frames that mean nothing, and then a short answer.
            for (let i = 0; i < 236 + n % 40; i++) parts.push(frame(77, 0, 0, plain));
            parts.push(frame(1, 4, stream, OK), frame(0, 1, stream, 'good'));
          }
          socket.write(Buffer.concat(parts));
        }
      });
    }));
    const { page, close } = await launch([url, here]);
    await page.goto(here + '/ok');
    await page.route(url + '/page', route => route.fulfill({ body: '' }));
    await page.goto(url + '/page');
    for (const method of ['GET', 'POST']) {
      const slow = await page.evaluate(async method => {
        const slow = [];
        for (let i = 0; i < 40; i++) {
          const size = await fetch('/', { method, body: method === 'POST' ? 'x' : undefined, signal: AbortSignal.timeout(5000) }).then(r => r.arrayBuffer()).then(b => b.byteLength, e => e.name);
          if (size !== (method === 'POST' ? 1900000 + 16384 * i : 4)) slow.push([i, size]);
        }
        return slow;
      }, method);
      assert.deepEqual(slow, [], method);
    }
    await close();
  },

  async choices() {
    const plain = (req, res) => res.end(`${req.httpVersion} ${req.socket.alpnProtocol}`);
    const old = createSecure({ ...pair, ALPNProtocols: ['http/1.1'] }, plain), silent = createSecure({ ...pair, ALPNProtocols: undefined }, plain);
    const both = createSecureServer({ ...pair, allowHTTP1: true }, plain), unlisted = createSecureServer({ ...pair, allowHTTP1: true }, plain);
    let login;
    old.on('upgrade', (req, socket) => {
      login = req.headers.authorization;
      const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
      // The first message comes along with the answer.
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n` +
        'Set-Cookie: c=3\r\nset-cookie: d=4\r\n\r\n\x81\x05hello', 'latin1');
      socket.on('error', () => {}).once('data', () => socket.end(Buffer.from([0x88, 0])));
    });
    const urls = [];
    for (const s of [old, silent, both, unlisted]) urls.push(await listen(s));
    const { page, close } = await launch(urls, urls.slice(0, 3));
    const got = [];
    for (const url of urls) { await page.goto(url); got.push(await page.evaluate(() => document.body.textContent)); }
    assert.deepEqual(got.map(t => t.slice(0, 3)), ['1.1', '1.1', '2.0', '1.1'], got.join());
    // A server that picks HTTP/1.1 takes sockets that way.
    await page.goto(urls[0]);
    assert.deepEqual(await page.evaluate(() => new Promise(done => {
      const ws = new WebSocket(location.origin.replace('https://', 'wss://me:too@')), heard = [];
      ws.onopen = () => heard.push(document.cookie);
      ws.onmessage = e => { heard.push(e.data); ws.close(); };
      ws.onerror = () => heard.push('error');
      ws.onclose = e => done([...heard, e.code, e.wasClean]);
    })), ['c=3; d=4', 'hello', 1005, true]);
    assert.equal(login, 'Basic ' + Buffer.from('me:too').toString('base64'));
    await close();
  },

  async settings() {
    const refused = [
      ['http://localhost:8001', 'https://localhost:8001'], ['https://example.com', 'https://example.com'], ['https://192.0.2.1:8001', 'https://192.0.2.1:8001'],
      ['https://localhost:8001/path', 'https://localhost:8001'], ['', 'https://localhost:8001'], ['https://localhost:8001,', 'https://localhost:8001'], ['*', 'https://localhost:8001'],
      // Native has a list of origins and one authority for them. Both have to be there first.
      ...(native ? [['https://localhost:8002', 'https://localhost:8001'], ['https://localhost:8001', null], ['https://localhost:8001', 'https://localhost:8001', null]] : []),
    ];
    for (const [value, origins, trust = authority] of refused) {
      const host = start({ KS_FIXTURE_H2: value, ...(origins ? { KS_FIXTURE_ORIGINS: origins } : {}), ...(trust ? { KS_FIXTURE_CA: trust } : {}) });
      const first = await Promise.race([once(host.stdout, 'data').then(String), once(host, 'close').then(() => 'exit')]);
      assert.equal(first, 'exit', value);
      assert.match(host.errors, native ? /KS_FIXTURE_/ : /KS_FIXTURE_H2 requires/, value);
    }
  },

  async certificates() {
    const wrong = [fixtureAuthority().issue(), ca.issue({ dns: ['other.test'], ips: [] }), ca.issue({ until: new Date(Date.now() - 60000) })], urls = [], reached = [];
    for (const one of wrong) {
      const server = createSecureServer(one);
      server.on('stream', stream => { reached.push(1); stream.on('error', () => {}).respond({ ':status': 200 }); stream.end(); });
      urls.push(await listen(server));
    }
    const { page, close } = await launch(urls), got = [];
    for (const url of urls) got.push(await page.goto(url).then(() => 'loaded', e => /net::\w+/.exec(e.message)?.[0]));
    assert.deepEqual(got, ['net::ERR_CERT_AUTHORITY_INVALID', 'net::ERR_CERT_COMMON_NAME_INVALID', 'net::ERR_CERT_DATE_INVALID']);
    assert.deepEqual(reached, []);
    await close();
  },

  async frames() {
    const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
    const literal = (name, value, first = 0) => Buffer.concat([Buffer.from([first, name.length]), Buffer.from(name, 'latin1'), Buffer.from([value.length]), Buffer.from(value, 'latin1')]);
    const head = (...fields) => frame(1, 4, 1, OK, ...fields), body = (text = 'good', flags = 1) => frame(0, flags, 1, text);
    // Huffman's code for "gz", and the same with a wrong end.
    const packed = [0x82, 0x9b, 0xdf], BLOCK = Buffer.concat(Array.from({ length: 30 }, (_, i) => literal('x-' + i, 'y'.repeat(100))));
    const good = {
      'nothing special': [SETTINGS, head(), body()],
      'an end in an empty frame': [SETTINGS, head(), body('good', 0), body('')],
      'a name with padding, rank and a number of its own': [SETTINGS, frame(1, 4 | 8 | 32, 1, 3, u32(0), 9, OK, literal('a', 'b', 16), 0, 0, 0), frame(0, 1 | 8, 1, 2, 'good', 0, 0)],
      'fields in three frames': [SETTINGS, frame(1, 0, 1, OK, BLOCK.subarray(0, 999)), frame(9, 0, 1, BLOCK.subarray(999, 1999)), frame(9, 4, 1, BLOCK.subarray(1999)), body()],
      'a field that the table keeps': [SETTINGS, frame(1, 4, 1, 0x3f, 0xe1, 0x1f, OK, literal('x-a', 'kept', 64), 0xbe), body()],
      'a table of no size': [SETTINGS, frame(1, 4, 1, 0x20, OK, literal('x-a', 'kept', 64), literal('x-b', 'c')), body()],
      "Huffman's code": [SETTINGS, head(0, 1, 'a', packed), body()],
      'frames that mean nothing': [SETTINGS, frame(77, 255, 9, 'what'), frame(2, 0, 3, u32(0), 1), head(), body()],
      'settings that change the window': [frame(4, 0, 0, 0, 4, u32(0)), frame(4, 0, 0, 0, 4, u32(0x7ffffffe)), frame(8, 0, 0, u32(1)), frame(8, 0, 1, u32(0x80000001)), head(), body()],
      'an interim answer': [SETTINGS, frame(1, 4, 1, 8, 3, '103'), head(), body()],
      'a length that fits': [SETTINGS, head(literal('content-length', '4')), body()],
      'a server that leaves': [SETTINGS, head(), frame(7, 0, 0, u32(1), u32(0)), body()],
    };
    const bad = {
      'no settings': [head(), body()],
      'an answer of HTTP/1.1': ['HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\ngood'],
      'a promise': [SETTINGS, frame(5, 4, 1, u32(2), OK), head(), body()],
      'settings of an odd size': [frame(4, 0, 0, 0, 4, 0), head(), body()],
      'settings of a stream': [frame(4, 0, 1), head(), body()],
      'a window that is too large': [frame(4, 0, 0, 0, 4, u32(0x80000000)), head(), body()],
      'a window that grows too much': [SETTINGS, frame(8, 0, 0, u32(0x7fffffff)), head(), body()],
      'a window that stays': [SETTINGS, frame(8, 0, 0, u32(0)), head(), body()],
      'a frame that is too long': [SETTINGS, head(), body('x'.repeat(16385))],
      'a body before the head': [SETTINGS, body(), head()],
      'a body on another stream': [SETTINGS, head(), frame(0, 1, 3, 'good')],
      'a head on another stream': [SETTINGS, frame(1, 4, 3, OK), frame(0, 1, 3, 'good')],
      'padding without end': [SETTINGS, head(), frame(0, 1 | 8, 1, 9, 'good')],
      'a name in capitals': [SETTINGS, head(literal('Name', 'x')), body()],
      'a name with a line break': [SETTINGS, head(literal('a\r\nb', 'x')), body()],
      'a value with a line break': [SETTINGS, head(literal('a', 'x\r\nb: c')), body()],
      'a field about connections': [SETTINGS, head(literal('transfer-encoding', 'chunked')), body()],
      'no status': [SETTINGS, frame(1, 4, 1, literal('a', 'b')), body()],
      'two of them': [SETTINGS, head(OK), body()],
      'one that comes last': [SETTINGS, frame(1, 4, 1, literal('a', 'b'), OK), body()],
      'one that is no number': [SETTINGS, frame(1, 4, 1, 8, 3, '2x0'), body()],
      'a switch of protocols': [SETTINGS, frame(1, 4, 1, 8, 3, '101'), body()],
      'the method of a request': [SETTINGS, head(0x82), body()],
      'a field that nobody knows': [SETTINGS, head(0xbe), body()],
      'field 0': [SETTINGS, head(0x80), body()],
      'a number without end': [SETTINGS, head(0xff, Array(20).fill(0xff)), body()],
      'a text that is cut off': [SETTINGS, head(0, 1, 'a', 9, 'b'), body()],
      "the end of Huffman's code inside": [SETTINGS, head(0, 1, 'a', 0x84, [255, 255, 255, 255]), body()],
      'a wrong end of it': [SETTINGS, head(0, 1, 'a', 0x82, 0x9b, 0xd0), body()],
      'a table that is too large': [SETTINGS, frame(1, 4, 1, 0x3f, 0xe2, 0x1f, OK), body()],
      'something between fields': [SETTINGS, frame(1, 0, 1, OK), frame(6, 0, 0, '12345678'), frame(9, 4, 1, literal('a', 'b')), body()],
      'more fields after nothing': [SETTINGS, frame(9, 4, 1, OK), body()],
      'a length that is too short': [SETTINGS, head(literal('content-length', '3')), body()],
      'a length that is too long': [SETTINGS, head(literal('content-length', '5')), body()],
      'a reset': [SETTINGS, head(), body('good', 0), frame(3, 0, 1, u32(8))],
      'a server that left before': [SETTINGS, frame(7, 0, 0, u32(0), u32(0)), head(), body()],
      'an end without one': [SETTINGS, head(), body('good', 0), null],
      'no answer': [SETTINGS, null],
    };
    const asks = data => {
      let at = 24; // after the client's opening
      while (at + 9 <= data.length && data[at + 3] !== 1) at += 9 + data.readUIntBE(at, 3);
      return at + 9 <= data.length;
    };
    // Sends what it has when the head of a request is there, whole or byte by byte.
    let frames = [], slowly = false, replies, last;
    const raw = createTls({ ...pair, ALPNProtocols: ['h2'] }, socket => {
      last = socket;
      let heard = Buffer.alloc(0), answered = false;
      socket.on('error', () => {});
      socket.setNoDelay(true);
      socket.on('data', async data => {
        heard = Buffer.concat([heard, data]);
        replies = heard;
        if (answered || !asks(heard)) return;
        answered = true;
        const all = Buffer.concat(frames.filter(Boolean).map(f => Buffer.from(f)));
        if (slowly) for (const byte of all) { if (socket.destroyed) return; socket.write(Buffer.from([byte])); await new Promise(setImmediate); }
        else socket.write(all);
        if (frames.at(-1) === null) socket.end();
      });
    });
    // A connection serves one case. Its end has to reach the host before the next.
    const drop = async () => { last.destroy(); await new Promise(done => setTimeout(done, 30)); };
    const url = await listen(raw), { page, close } = await launch([url, here]);
    await page.goto(here + '/ok');
    await page.route(url + '/page', route => route.fulfill({ body: '' }));
    await page.goto(url + '/page');
    for (const [name, list] of Object.entries(good)) for (slowly of [false, true]) {
      frames = list;
      assert.equal(await text(page, '/case?' + encodeURIComponent(name) + slowly), 'good', name);
      await drop();
    }
    slowly = false;
    const passed = [];
    for (const [name, list] of Object.entries(bad)) {
      frames = list;
      const got = await text(page, '/case?' + encodeURIComponent(name));
      if (got !== 'TypeError') passed.push([name, got.slice(0, 20)]);
      // Nothing that a server broke is used again.
      else if (native && !last.destroyed) await once(last, 'close', { signal: AbortSignal.timeout(5000) });
      await drop();
    }
    // Node's own library skips these.
    const skipped = native ? [] : ['a promise', 'a name with a line break', 'a value with a line break'];
    assert.deepEqual(passed.filter(([name, got]) => !skipped.includes(name) || got !== 'good'), []);
    // It acknowledges settings and answers a ping with the same bytes.
    frames = [SETTINGS, frame(6, 0, 0, 'whatever'), head(), body('go', 0)];
    const asked = text(page, '/case?ping');
    for (let i = 0; i < 100 && !replies?.includes(frame(6, 1, 0, 'whatever')); i++) await new Promise(done => setTimeout(done, 20));
    assert.ok(replies.includes(frame(6, 1, 0, 'whatever')) && replies.includes(frame(4, 1, 0)), 'replies');
    await drop();
    assert.equal(await asked, 'TypeError');
    await page.goto(here + '/ok');
    assert.equal(await text(page, '/ok'), 'GET ');
    await close();
  },
};
try {
  for (const [name, check] of Object.entries(checks)) {
    if (process.argv[2] && name !== process.argv[2]) continue;
    await check();
    console.log('ok', name);
  }
} finally {
  for (const host of hosts) host.kill();
  for (const server of servers) server.close();
  rmSync(dir, { recursive: true });
}
process.exit();
