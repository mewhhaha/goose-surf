// HTTPS fixtures on the native host: what loads with KS_FIXTURE_CA, and every
// way in which a connection must be refused before it carries a request.
//   KS_HOST=out/ks-serve node test/native-https.mjs
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createPlain } from 'node:http';
import { createServer as createSecure } from 'node:https';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { WebSocketConnection } from '../host/websocket.mjs';
import { extension, EXTENSIONS, fixtureAuthority } from './fixture-ca.mjs';
import { tls13Server } from './fixture-tls13.mjs';

const deps = process.env.KITESURF_TEST_DEPS ?? join(process.env.HOME, '.cache/kitesurf-goose-deps');
const { chromium } = createRequire(deps + '/')('playwright-core');
const program = process.env.KS_HOST ?? 'out/ks-serve';
const dir = mkdtempSync(join(tmpdir(), 'ks-https-'));
const sha = data => createHash('sha256').update(data).digest('hex');
const servers = [], hosts = [];
const listen = async server => {
  servers.push(server);
  server.connections = 0;
  server.on('connection', () => server.connections++);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
};
const file = (name, text) => { writeFileSync(join(dir, name), text); return join(dir, name); };
async function launch(origins, ca) {
  const env = { ...process.env, KS_FIXTURE_ORIGINS: origins.join(','), KS_FIXTURE_CA: ca };
  for (const [name, value] of Object.entries(env)) if (value === undefined || value === '') delete env[name];
  const host = spawn(program, ['--port', '0'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  hosts.push(host);
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  return { page: await browser.contexts()[0].newPage(), browser, close: async () => { await browser.close(); host.kill(); } };
}
// What a navigation ends with: a status, or the name of the error.
const visit = (page, url) => page.goto(url, { timeout: 10000 }).then(r => r.status(), e => /net::\w+/.exec(e.message)?.[0] ?? e.message);

const ca = fixtureAuthority(), authority = file('ca.pem', ca.pem);
const large = randomBytes(3 << 20), upload = 1 << 20;
const requests = [];
const app = createSecure(ca.issue(), async (req, res) => {
  requests.push(req.url);
  const type = kind => res.setHeader('content-type', kind);
  if (req.url === '/app') { type('text/html'); return res.end('<title>secure</title><script src=/script.js></script><img src=/dot.svg>'); }
  if (req.url === '/script.js') { type('text/javascript'); return res.end('globalThis.ran = isSecureContext && location.protocol'); }
  if (req.url === '/dot.svg') { type('image/svg+xml'); return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="7" height="5"/>'); }
  if (req.url === '/large') return res.end(large);
  if (req.url === '/chunks') { for (let i = 0; i < 5; i++) res.write(String(i).repeat(20000)); return res.end(); }
  if (req.url === '/gzip') { res.setHeader('content-encoding', 'gzip'); return res.end(gzipSync('packed')); }
  if (req.url === '/upload') {
    const parts = [];
    for await (const part of req) parts.push(part);
    return res.end(sha(Buffer.concat(parts)));
  }
  if (req.url.startsWith('/worker.js?')) {
    type('text/javascript');
    return res.end(`fetch(${JSON.stringify(decodeURIComponent(req.url.slice(11)))}).then(r => r.text()).then(postMessage, () => postMessage('blocked'))`);
  }
  if (req.url.startsWith('/to?')) { res.writeHead(302, { location: decodeURIComponent(req.url.slice(4)), 'access-control-allow-origin': '*' }); return res.end(); }
  res.end('ok');
});
let garbled = 0;
app.on('tlsClientError', () => garbled++);
app.on('upgrade', (req, socket, head) => {
  const ws = new WebSocketConnection(req, socket, head);
  ws.onmessage = text => ws.send(text);
});
const port = await listen(app), here = `https://localhost:${port}`, there = `https://127.0.0.1:${port}`;
const unexpected = [];
const answer = (req, res) => { unexpected.push(req.url); res.setHeader('access-control-allow-origin', '*'); res.end('unexpected'); };
const other = createSecure(ca.issue(), answer), plain = createPlain(answer);
for (const s of [other, plain]) s.on('upgrade', (req, socket) => { unexpected.push(req.url); socket.destroy(); });
const otherPort = await listen(other), plainPort = await listen(plain);
const listed = createPlain((req, res) => { res.setHeader('access-control-allow-origin', '*'); res.end('listed'); });
const open = `http://127.0.0.1:${await listen(listed)}`;

const checks = {
  async loads() {
    const { page, close } = await launch([here, there, open], authority);
    assert.equal(await visit(page, here + '/app'), 200);
    assert.deepEqual(await page.evaluate(() => [document.title, ran, document.images[0].naturalWidth]), ['secure', 'https:', 7]);
    const got = await page.evaluate(async upload => {
      const hash = async data => [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))].map(b => b.toString(16).padStart(2, '0')).join('');
      const body = new Uint8Array(upload).map((_, i) => i * 7);
      const worker = new Worker('/worker.js?' + encodeURIComponent('/ok')), told = new Promise(done => { worker.onmessage = e => done(e.data); });
      const text = url => fetch(url).then(r => r.text());
      const echo = message => new Promise((done, failed) => {
        const ws = new WebSocket(location.origin.replace('https', 'wss') + '/echo');
        ws.onopen = () => ws.send(message);
        ws.onmessage = e => { ws.close(); done(e.data); };
        ws.onerror = () => failed(Error('socket'));
      });
      return { large: await hash(await (await fetch('/large')).arrayBuffer()),
        upload: await (await fetch('/upload', { method: 'POST', body })).text() === await hash(body),
        chunks: (await text('/chunks')).length, gzip: await text('/gzip'), head: (await fetch('/ok', { method: 'HEAD' })).status,
        worker: await told,
        echo: await echo('hello'), long: (await echo('é'.repeat(100000))).length };
    }, upload);
    assert.deepEqual(got, { large: sha(large), upload: true, chunks: 100000, gzip: 'packed', head: 200, worker: 'ok', echo: 'hello', long: 100000 });
    assert.equal(await visit(page, there + '/app'), 200);
    // One after the other, requests share a connection.
    const before = app.connections;
    await page.evaluate(async () => { for (let i = 0; i < 10; i++) await (await fetch('/ok')).text(); });
    assert.ok(app.connections - before <= 1, `${app.connections - before} connections for ten requests`);
    assert.equal(await visit(page, `${here}/to?${encodeURIComponent(there + '/app')}`), 200);
    // 0 stands for a connection that isn't secure, however soon one began.
    for (const [url, times] of [[here + '/app', 8], [open, 1]]) for (let i = 0; i < times; i++) {
      assert.equal(await visit(page, url), 200);
      const [fetched, secured, asked] = await page.evaluate(() => {
        const e = performance.getEntriesByType('navigation')[0];
        return [e.fetchStart, e.secureConnectionStart, e.requestStart];
      });
      if (url === open) assert.equal(secured, 0);
      else assert.ok(secured > 0 && secured === fetched && asked >= secured, `connection timing ${[fetched, secured, asked]}`);
    }
    await close();
  },

  async origins() {
    // Only `here` is secure and only `open` is plain. The same ports are not
    // allowed the other way round, nor is the other name of the same server.
    const { page, close } = await launch([here, open], authority);
    assert.equal(await visit(page, here + '/app'), 200);
    const connections = app.connections, targets = [`https://localhost:${otherPort}`, `https://127.0.0.1:${otherPort}`, `http://127.0.0.1:${plainPort}`,
      `http://localhost:${port}`, there, open.replace('http', 'https'), 'https://192.0.2.1', 'https://example.com', 'http://example.com'];
    const load = (url) => page.evaluate(async url => {
      const load = url => fetch(url).then(r => r.text(), () => 'blocked');
      const worker = new Worker('/worker.js?' + encodeURIComponent(url));
      const element = (name, set) => new Promise(done => {
        const e = document.createElement(name);
        e.onload = () => done('loaded');
        e.onerror = () => done('blocked');
        set(e);
        document.body.append(e);
      });
      const result = await Promise.all([load(url + '/fetch'), load('/to?' + encodeURIComponent(url + '/redirect')),
        new Promise(done => { worker.onmessage = e => done(e.data); }),
        new Promise(done => {
          const ws = new WebSocket(url.replace('http', 'ws') + '/socket');
          ws.onopen = () => done('loaded');
          ws.onclose = () => done('blocked');
        }),
        element('img', e => { e.src = url + '/image'; }), element('script', e => { e.src = url + '/script'; })]);
      const frame = document.createElement('iframe');
      const loaded = new Promise(done => { frame.onload = done; });
      frame.src = url + '/frame';
      document.body.append(frame);
      await loaded;
      worker.terminate();
      frame.remove();
      return result;
    }, url);
    for (const url of targets) assert.deepEqual(await load(url), Array(6).fill('blocked'), url);
    assert.deepEqual(await page.evaluate(url => fetch(url).then(r => r.text()), open), 'listed');
    for (const url of targets) for (const way of [url + '/visit', `${here}/to?${encodeURIComponent(url + '/visit')}`])
      assert.match(String(await visit(page, way)), /^net::/, way);
    assert.deepEqual([other.connections, plain.connections, unexpected, garbled], [0, 0, [], 0]);
    assert.ok(app.connections > connections, 'the listed origin was in use');
    assert.ok(!requests.some(url => /^\/(?:fetch|redirect|socket|image|script|frame|visit)$/.test(url)), 'no request by another name');
    await close();
  },

  async certificates() {
    const stranger = fixtureAuthority(), twin = fixtureAuthority(), day = 86400000, AUTHORITY = 'net::ERR_CERT_AUTHORITY_INVALID';
    const wrong = {
      'another authority': [stranger.issue(), AUTHORITY],
      'another authority of the same name, RSA': [fixtureAuthority({ type: 'rsa' }).issue(), AUTHORITY],
      'a damaged signature': [ca.issue({ damage: true }), AUTHORITY],
      'SHA-1': [ca.issue({ hash: 'sha1' }), AUTHORITY],
      'an authority instead of a server': [ca.issue({ ca: true }), AUTHORITY],
      'a key that may not sign': [ca.issue({ usage: 32 }), AUTHORITY],
      'a certificate for clients': [ca.issue({ purposes: ['1.3.6.1.5.5.7.3.2'] }), AUTHORITY],
      'an unknown critical extension': [ca.issue({ more: [extension('1.2.3.4', [5, 0], true)] }), AUTHORITY],
      'an extension twice': [ca.issue({ more: [extension(EXTENSIONS.constraints, [48, 0])] }), AUTHORITY],
      'another name': [ca.issue({ dns: ['localhost.example', 'example.com'] }), 'net::ERR_CERT_COMMON_NAME_INVALID'],
      'a wildcard': [ca.issue({ dns: ['*', '*.localhost', 'loc*'] }), 'net::ERR_CERT_COMMON_NAME_INVALID'],
      'a common name only': [ca.issue({ dns: [], ips: [], common: 'localhost' }), 'net::ERR_CERT_COMMON_NAME_INVALID'],
      'an address as a name': [ca.issue({ dns: ['127.0.0.1'], ips: [] }), 'net::ERR_CERT_COMMON_NAME_INVALID', '127.0.0.1'],
      'a name for an address': [ca.issue({ ips: [] }), 'net::ERR_CERT_COMMON_NAME_INVALID', '127.0.0.1'],
      'the past': [ca.issue({ until: new Date(Date.now() - 60000) }), 'net::ERR_CERT_DATE_INVALID'],
      'the future': [ca.issue({ from: new Date(Date.now() + 60000), until: new Date(Date.now() + day) }), 'net::ERR_CERT_DATE_INVALID'],
    };
    const right = { 'ECDSA': ca.issue(), 'RSA': ca.issue({ type: 'rsa' }), 'an unknown extension': ca.issue({ more: [extension('1.2.3.4', [5, 0])] }),
      'capitals': ca.issue({ dns: ['LocalHost'], ips: [] }) };
    const reached = [], urls = {}, serve = async (name, pair, host = 'localhost') => {
      // OpenSSL won't serve a certificate with SHA-1 itself.
      const server = name === 'SHA-1' ? tls13Server(pair, '', () => reached.push(name))
        : createSecure(pair, (req, res) => { reached.push(name); res.end('ok'); });
      urls[name] = `https://${host}:${await listen(server)}`;
    };
    for (const [name, [pair, , host]] of Object.entries(wrong)) await serve(name, pair, host);
    for (const [name, pair] of Object.entries(right)) await serve(name, pair);
    const { page, browser, close } = await launch(Object.values(urls), authority);
    // Neither switch that turns the checks off elsewhere has any effect here.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Security.setIgnoreCertificateErrors', { ignore: true }).catch(() => {});
    const careless = await (await browser.newContext({ ignoreHTTPSErrors: true })).newPage();
    for (const [name, [, error]] of Object.entries(wrong)) for (const p of [page, careless]) assert.equal(await visit(p, urls[name]), error, name);
    assert.deepEqual(reached, []);
    for (const name of Object.keys(right)) assert.equal(await visit(page, urls[name]), 200, name);
    assert.deepEqual(reached, Object.keys(right));
    await close();
    // An RSA authority signs for both kinds. The same name without its key does not.
    const rsa = fixtureAuthority({ type: 'rsa' }), last = [rsa.issue(), rsa.issue({ type: 'rsa' }), twin.issue()];
    const more = [];
    for (const pair of last) more.push(`https://localhost:${await listen(createSecure(pair, (req, res) => res.end('ok')))}`);
    const second = await launch(more, file('rsa.pem', rsa.pem));
    assert.deepEqual([await visit(second.page, more[0]), await visit(second.page, more[1]), await visit(second.page, more[2])], [200, 200, AUTHORITY]);
    await second.close();
    // Expired or not yet valid, an authority vouches for nobody.
    for (const [name, dates] of [['old', { until: new Date(Date.now() - 1000) }], ['new', { from: new Date(Date.now() + 60000) }]]) {
      const late = fixtureAuthority(dates), url = `https://localhost:${await listen(createSecure(late.issue(), (req, res) => res.end('ok')))}`;
      const third = await launch([url], file(name + '.pem', late.pem));
      assert.equal(await visit(third.page, url), 'net::ERR_CERT_DATE_INVALID', name);
      await third.close();
    }
  },

  async protocol() {
    const pair = ca.issue(), urls = {}, small = {};
    const http = text => `HTTP/1.1 200 OK\r\ncontent-type: text/html\r\ncontent-length: ${text.length}\r\n\r\n${text}`;
    const twists = ['proof', 'finished', 'version', 'versions', 'retry', 'cipher', 'anonymous', 'unproven', 'extension', 'asks'];
    for (const twist of [...twists, 'pieces']) {
      small[twist] = tls13Server(pair, twist, (request, channel) => channel.send(http('ok')));
      urls[twist] = `https://localhost:${await listen(small[twist])}`;
    }
    small.steps = tls13Server(pair, '', (request, channel) => {
      const path = request.split(' ')[1];
      if (path === '/update') { channel.say(24, 1); channel.renew(); return channel.send(http('new keys')); }
      if (path === '/updates') return channel.send(http(String(channel.updates())));
      if (path === '/empty') { for (let i = 0; i < 200; i++) channel.send(''); return channel.send(http('after nothing')); }
      if (path === '/split') { const all = channel.sealed(http('split')); channel.raw(all.subarray(0, 20)); return setTimeout(() => channel.raw(all.subarray(20)), 50); }
      const cut = 'HTTP/1.1 200 OK\r\n\r\npart';
      if (path === '/polite' || path === '/abrupt') { channel.send(cut); return channel.close(path === '/polite'); }
      if (path === '/short') { channel.send(http('part').replace('4', '9')); return channel.close(true); }
      if (path === '/torn') { channel.send(cut); channel.raw(channel.sealed('more').subarray(0, 9)); return channel.close(false); }
      if (path === '/damaged') { const more = channel.sealed(http('changed')); more[9] ^= 1; return channel.raw(more); }
      if (path === '/twice') { const more = channel.sealed(http('replayed').slice(0, 30)); channel.raw(more); return channel.raw(more); }
      if (path === '/clear') return channel.raw(Buffer.concat([Buffer.from([23, 3, 3, 0, 60]), Buffer.alloc(60, 65)]));
      channel.send(http('start'));
    });
    urls.steps = `https://localhost:${await listen(small.steps)}`;
    // Real servers that only know the version before, or no TLS at all.
    let asked = 0;
    urls['TLS 1.2'] = `https://localhost:${await listen(createSecure({ ...pair, maxVersion: 'TLSv1.2' }, (req, res) => { asked++; res.end('ok'); }))}`;
    urls['no TLS'] = `https://localhost:${await listen(createPlain((req, res) => { asked++; res.end('ok'); }))}`;
    const { page, close } = await launch(Object.values(urls), authority);
    for (const twist of [...twists, 'TLS 1.2', 'no TLS']) {
      const result = await visit(page, urls[twist]);
      if (twist === 'no TLS') assert.match(String(result), /^net::ERR_(?:SSL_PROTOCOL_ERROR|CONNECTION_RESET)$/);
      else assert.equal(result, 'net::ERR_SSL_PROTOCOL_ERROR', twist);
      assert.ok(!small[twist]?.seen.some(s => s.request), twist + ' got a request');
    }
    assert.equal(asked, 0);
    assert.equal(await visit(page, urls.pieces), 200);
    assert.equal(await visit(page, urls.steps), 200);
    const get = path => page.evaluate(path => fetch(path).then(r => r.text()).catch(() => 'failed'), path);
    const connections = small.steps.connections;
    assert.deepEqual([await get('/update'), await get('/updates'), await get('/updates')], ['new keys', '1', '1']);
    assert.deepEqual([await get('/empty'), await get('/split')], ['after nothing', 'split']);
    assert.ok(small.steps.connections - connections <= 1, 'the keys changed on a new connection');
    // A body without a length ends with its connection, as in Chromium and on the
    // Node host. Part of a record is never the end.
    assert.deepEqual([await get('/polite'), await get('/abrupt')], ['part', 'part']);
    for (const path of ['/short', '/torn', '/damaged', '/twice', '/clear']) assert.equal(await get(path), 'failed', path);
    await close();
  },

  async settings() {
    // Without the second setting nothing changes: HTTPS stays out, listed or not.
    for (const origins of [[here, open], []]) {
      const { page, close } = await launch(origins, undefined), before = app.connections;
      assert.match(String(await visit(page, here + '/app')), /^net::/);
      assert.equal(await visit(page, open), 200);
      assert.equal(await page.evaluate(url => fetch(url).then(() => 'loaded', () => 'blocked'), here), 'blocked');
      assert.equal(app.connections, before);
      await close();
    }
    const leaf = ca.issue(), refused = {
      'no origins': [undefined, authority], 'no file': [here, join(dir, 'missing.pem')], 'an empty path': [here, ''],
      'no certificate': [here, file('none.pem', 'none')], 'a server certificate': [here, file('leaf.pem', leaf.cert)],
      'a key as well': [here, file('key.pem', ca.pem + leaf.key)], 'two authorities': [here, file('two.pem', ca.pem + fixtureAuthority().pem)],
      'a certificate that signs nothing': [here, file('not.pem', fixtureAuthority({ authority: false }).pem)],
      'cut short': [here, file('cut.pem', ca.pem.replace(/.{8}\n-----END/, '\n-----END'))],
      'a public origin': ['https://example.com', authority], 'a local network': ['https://192.168.0.1:8443', authority],
      'a wildcard': ['https://*:8443', authority], 'a path': [here + '/app', authority], 'another host after the name': ['https://localhost.example', authority],
    };
    for (const [name, [origins, path]] of Object.entries(refused)) {
      const env = { ...process.env, KS_FIXTURE_ORIGINS: origins, KS_FIXTURE_CA: path };
      if (origins === undefined) delete env.KS_FIXTURE_ORIGINS;
      const run = spawnSync(program, ['--port', '0'], { env, timeout: 5000, encoding: 'utf8' });
      assert.ok(run.signal === null && run.stdout === '', name + ' was accepted');
      assert.match(run.stderr, /KS_FIXTURE_(?:CA|ORIGINS) requires/, name);
    }
  },
};
try {
  const chosen = process.argv.slice(2);
  for (const [name, check] of Object.entries(checks)) {
    if (chosen.length && !chosen.includes(name)) continue;
    await check();
    console.log('ok ' + name);
  }
} finally {
  for (const host of hosts) host.kill();
  for (const server of servers) { server.closeAllConnections?.(); server.close(); }
  rmSync(dir, { recursive: true, force: true });
}
process.exit();
