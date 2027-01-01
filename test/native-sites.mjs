// Fixtures with names of their own on the native host: which names KS_FIXTURE_ORIGINS
// lets in, what KS_FIXTURE_PROXY sends to a proxy, and every way in which a page must
// not get further than that.
//   KS_HOST=out/ks-serve node test/native-sites.mjs
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createPlain } from 'node:http';
import { createServer as createSecure } from 'node:https';
import { createRequire } from 'node:module';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocketConnection } from '../host/websocket.mjs';
import { fixtureAuthority } from './fixture-ca.mjs';

const deps = process.env.KITESURF_TEST_DEPS ?? join(process.env.HOME, '.cache/kitesurf-goose-deps');
const { chromium } = createRequire(deps + '/')('playwright-core');
const program = process.env.KS_HOST ?? 'out/ks-serve';
const dir = mkdtempSync(join(tmpdir(), 'ks-sites-'));
const servers = [], hosts = [];
const listen = async server => {
  servers.push(server);
  server.connections = 0;
  server.open = new Set();
  server.on('connection', socket => { server.connections++; server.open.add(socket); socket.on('close', () => server.open.delete(socket)); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
};
const SETTINGS = ['KS_FIXTURE_ORIGINS', 'KS_FIXTURE_CA', 'KS_FIXTURE_PROXY'];
const environment = (origins, proxy, ca) => {
  const env = { ...process.env };
  for (const [i, value] of [origins, ca, proxy].entries()) {
    if (value === undefined) delete env[SETTINGS[i]];
    else env[SETTINGS[i]] = [value].flat().join(',');
  }
  return env;
};
async function launch(origins, { proxy, ca } = {}) {
  const host = spawn(program, ['--port', '0'], { env: environment(origins, proxy, ca), stdio: ['ignore', 'pipe', 'inherit'] });
  hosts.push(host);
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  return { page: await browser.contexts()[0].newPage(), close: async () => { await browser.close(); host.kill(); await once(host, 'exit'); } };
}
// What a navigation ends with: a status, or the name of the error.
const visit = (page, url) => page.goto(url, { timeout: 10000 }).then(r => r.status(), e => /net::\w+/.exec(e.message)?.[0] ?? e.message);
const text = (page, url) => page.evaluate(url => fetch(url).then(r => r.text(), () => 'blocked'), url);
const echo = (page, url) => page.evaluate(url => new Promise(done => {
  const ws = new WebSocket(url);
  ws.onopen = () => ws.send('hello');
  ws.onmessage = e => { ws.close(); done(e.data); };
  ws.onclose = () => done('blocked');
}), url);
// Every way for a page to reach a URL, with `own` as the page's origin.
const reach = (page, url) => page.evaluate(async url => {
  const load = url => fetch(url, { mode: 'no-cors' }).then(() => 'loaded', () => 'blocked');
  const worker = new Worker('/worker.js?' + encodeURIComponent(url + '/worker'));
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
      try {
        const ws = new WebSocket(url.replace('http', 'ws') + '/socket');
        ws.onopen = () => done('loaded');
        ws.onclose = () => done('blocked');
      } catch { done('blocked'); }
    }),
    element('img', e => { e.src = url + '/image'; }), element('script', e => { e.src = url + '/script'; })]);
  const frame = document.createElement('iframe'), loaded = new Promise(done => { frame.onload = done; });
  frame.src = url + '/frame';
  document.body.append(frame);
  await loaded;
  worker.terminate();
  frame.remove();
  return result;
}, url);
async function refused(page, own, targets) {
  for (const url of targets) assert.deepEqual(await reach(page, url), Array(6).fill('blocked'), url);
  for (const url of targets) for (const way of [url + '/visit', `${own}/to?${encodeURIComponent(url + '/visit')}`])
    assert.match(String(await visit(page, way)), /^net::/, way);
}

const ca = fixtureAuthority(), authority = join(dir, 'ca.pem');
writeFileSync(authority, ca.pem);
const requests = [], carried = new Map(); // each as scheme://host/path, and the hosts of each connection
const heard = () => requests.splice(0);
const answer = scheme => (req, res) => {
  requests.push(`${scheme}://${req.headers.host}${req.url}`);
  carried.set(req.socket, (carried.get(req.socket) ?? new Set()).add(req.headers.host));
  const path = req.url.replace(/\?.*/, ''), data = decodeURIComponent(req.url.slice(path.length + 1));
  if (path === '/app') { res.setHeader('content-type', 'text/html'); return res.end('<title>app</title>'); }
  if (path === '/to') { res.writeHead(302, { location: data }); return res.end(); }
  if (path === '/shared') { res.setHeader('access-control-allow-origin', '*'); return res.end('shared'); }
  if (path === '/cookie') { res.setHeader('set-cookie', data); return res.end(req.headers.cookie ?? ''); }
  if (path === '/worker.js') {
    res.setHeader('content-type', 'text/javascript');
    return res.end(`fetch(${JSON.stringify(data)}, { mode: 'no-cors' }).then(() => postMessage('loaded'), () => postMessage('blocked'))`);
  }
  res.end('ok');
};
const upgrade = scheme => (req, socket, head) => {
  requests.push(`${scheme}://${req.headers.host}${req.url}`);
  const ws = new WebSocketConnection(req, socket, head);
  ws.onmessage = message => ws.send(message);
};
const plain = createPlain(answer('http')).on('upgrade', upgrade('ws'));
const port = await listen(plain);
// The longest name there can be.
const longest = Array(4).fill('a'.repeat(60)).join('.') + '.site.test';
const secure = createSecure(ca.issue({ dns: ['site.test', 'www.site.test', 'deep.wpt', longest], ips: [] }), answer('https')).on('upgrade', upgrade('wss'));
const securePort = await listen(secure);

// A proxy like the one of the WPT server: it answers a plain request itself, whatever
// host that names, and connects to a server of its own choice for CONNECT.
const asked = [];
let twist = '';
const behave = server => server.on('connect', (req, socket) => {
  asked.push([req.url, req.headers.host]);
  if (twist) return socket.end(twist);
  const to = connect(/:(?:443|99)$/.test(req.url) ? securePort : port, '127.0.0.1');
  for (const s of [socket, to]) s.on('error', () => {});
  to.on('close', () => socket.destroy());
  socket.on('close', () => to.destroy());
  socket.write('HTTP/1.1 200 OK\r\nServer: proxy\r\n\r\n');
  socket.pipe(to).pipe(socket);
});
const relay = behave(createPlain((req, res) => {
  asked.push([req.method + ' ' + req.url, req.headers.host]);
  if (req.url.endsWith('/away')) { res.writeHead(302, { location: 'http://example.com/' }); return res.end(); }
  res.setHeader('access-control-allow-origin', '*');
  res.end('by proxy');
}));
const secureRelay = behave(createSecure(ca.issue({ dns: ['localhost'] }), (req, res) => {
  asked.push([req.method + ' ' + req.url, req.headers.host]);
  res.setHeader('access-control-allow-origin', '*');
  res.end('by secure proxy');
}));
const via = `http://127.0.0.1:${await listen(relay)}`, viaSecure = `https://localhost:${await listen(secureRelay)}`;
const top = `http://site.test:${port}`, www = `http://www.site.test:${port}`;
const secureTop = `https://site.test:${securePort}`, secureWww = `https://www.site.test:${securePort}`, secureLongest = `https://${longest}:${securePort}`;

const checks = {
  async names() {
    const origins = [www, top, `http://a.localhost:${port}`, `http://${longest}:${port}`, secureTop, secureWww, secureLongest];
    const { page, close } = await launch(origins, { ca: authority });
    for (const own of origins) {
      heard();
      assert.equal(await visit(page, own + '/app'), 200, own);
      assert.deepEqual(await page.evaluate(() => [location.origin, document.domain, isSecureContext]),
        [own, new URL(own).hostname, !/^http:.*test/.test(own)]);
      assert.equal(await echo(page, own.replace('http', 'ws') + '/echo'), 'hello');
      assert.deepEqual(heard(), [own + '/app', own.replace('http', 'ws') + '/echo']);
    }
    // Each name is an origin of its own, and cookies follow the names.
    assert.equal(await visit(page, www + '/app'), 200);
    assert.deepEqual([await text(page, top + '/ok'), await text(page, top + '/shared')], ['blocked', 'shared']);
    await text(page, '/cookie?' + encodeURIComponent('both=1; Domain=site.test'));
    await text(page, '/cookie?' + encodeURIComponent('own=1'));
    assert.equal(await text(page, '/cookie?x=1'), 'both=1; own=1');
    assert.equal(await visit(page, top + '/app'), 200);
    assert.equal(await text(page, '/cookie?x=1'), 'both=1');
    await close();
  },

  async denials() {
    // The server would answer for any of these that are on this machine.
    const { page, close } = await launch([www, secureTop], { ca: authority });
    assert.equal(await visit(page, www + '/app'), 200);
    heard();
    await refused(page, www, [top, `http://other.site.test:${port}`, `http://www.www.site.test:${port}`, `http://xwww.site.test:${port}`,
      `http://www.site.test.:${port}`, `http://www.site.test.example.com:${port}`, `http://test:${port}`, `http://localhost:${port}`,
      `http://127.0.0.1:${port}`, `http://a.localhost:${port}`, `http://www.site.test:${securePort}`, 'http://www.site.test',
      `https://www.site.test:${port}`, secureWww, `http://site.test:${securePort}`, 'http://www.example.com', 'https://192.0.2.1', 'http://name.wpt']);
    const wrong = heard().filter(url => !url.startsWith(www + '/worker.js?') && !url.startsWith(www + '/to?'));
    assert.deepEqual([wrong, asked, relay.connections, secureRelay.connections], [[], [], 0, 0]);
    await close();
    // Without a list only the loopback names work.
    const second = await launch(undefined);
    assert.equal(await visit(second.page, `http://127.0.0.1:${port}/app`), 200);
    for (const url of [top, www, `http://a.localhost:${port}`, secureTop]) assert.match(String(await visit(second.page, url)), /^net::/, url);
    assert.deepEqual(heard(), [`http://127.0.0.1:${port}/app`]);
    await second.close();
  },

  async certificates() {
    const wrong = { 'another name': ['www.site.test'], 'a wildcard': ['*.test', '*'], 'the address': ['127.0.0.1'], 'a longer name': ['site.test.example.com', 'a.site.test'] };
    const reached = [], urls = {};
    for (const [name, dns] of Object.entries(wrong))
      urls[name] = `https://site.test:${await listen(createSecure(ca.issue({ dns, ips: ['127.0.0.1'] }), (req, res) => { reached.push(name); res.end('ok'); }))}`;
    urls.stranger = `https://site.test:${await listen(createSecure(fixtureAuthority().issue({ dns: ['site.test'] }), (req, res) => { reached.push('stranger'); res.end('ok'); }))}`;
    const { page, close } = await launch([...Object.values(urls), secureTop], { ca: authority });
    for (const name of Object.keys(wrong)) assert.equal(await visit(page, urls[name]), 'net::ERR_CERT_COMMON_NAME_INVALID', name);
    assert.equal(await visit(page, urls.stranger), 'net::ERR_CERT_AUTHORITY_INVALID');
    assert.deepEqual(reached, []);
    assert.equal(await visit(page, secureTop), 200);
    await close();
    const second = await launch([secureTop, www]);
    assert.match(String(await visit(second.page, secureTop)), /^net::/);
    await second.close();
  },

  async proxy() {
    const { page, close } = await launch([www, via, viaSecure], { ca: authority, proxy: [`www.site.test:99=${via}`, `*.site.test=${via}`, `deep.wpt=${via}`, `*.wpt=${viaSecure}`] });
    const ask = () => asked.splice(0);
    heard(); ask();
    // A rule comes before the list, and names the page never listed work through it.
    assert.equal(await visit(page, www + '/app'), 200);
    assert.deepEqual([heard(), ask()], [[], [[`GET ${www}/app`, new URL(www).host]]]);
    assert.equal(await text(page, 'http://any.site.test:30303/image?1'), 'by proxy');
    assert.deepEqual(ask(), [['GET http://any.site.test:30303/image?1', 'any.site.test:30303']]);
    assert.equal(await text(page, 'http://name.wpt/'), 'by secure proxy');
    assert.deepEqual(ask(), [['GET http://name.wpt/', 'name.wpt']]);
    // HTTPS and sockets go through a tunnel, and the certificate is still the server's.
    for (const [url, authority] of [['https://www.site.test:99', 'www.site.test:99'], ['https://deep.wpt', 'deep.wpt:443']]) {
      assert.equal(await text(page, url + '/shared'), 'shared', url);
      assert.deepEqual([heard(), ask()], [[url + '/shared'], [[authority, authority]]]);
      assert.equal(await echo(page, url.replace('http', 'ws') + '/echo'), 'hello', url);
      assert.deepEqual([heard(), ask()], [[url.replace('http', 'ws') + '/echo'], [[authority, authority]]]);
    }
    assert.equal(await echo(page, 'ws://socket.wpt:1234/echo'), 'hello');
    assert.deepEqual([heard(), ask()], [['ws://socket.wpt:1234/echo'], [['socket.wpt:1234', 'socket.wpt:1234']]]);
    assert.equal(await echo(page, 'ws://socket.site.test/echo'), 'hello');
    assert.deepEqual([heard(), ask()], [['ws://socket.site.test/echo'], [['socket.site.test:80', 'socket.site.test:80']]]);
    // Requests share the tunnel to their own server, and never another's.
    const several = (...urls) => page.evaluate(async urls => { for (const url of urls) await (await fetch(url)).text(); }, urls);
    await several(...Array(5).fill('https://www.site.test:99/shared'));
    assert.ok(ask().length <= 1);
    await several('https://www.site.test:99/shared', 'https://deep.wpt/shared', 'https://www.site.test:99/shared', 'http://any.site.test/x');
    assert.deepEqual(heard().map(url => new URL(url).host), [...Array(6).fill('www.site.test:99'), 'deep.wpt', 'www.site.test:99']);
    assert.ok([...carried.values()].every(hosts => hosts.size === 1));
    await close();
  },

  async 'proxy denials'() {
    const own = `http://127.0.0.1:${port}`;
    const rules = [`only.test:99=${via}`, `*.wpt=${via}`, `*.sealed.test=${viaSecure}`];
    const { page, close } = await launch([own, via, viaSecure], { ca: authority, proxy: rules });
    assert.equal(await visit(page, own + '/app'), 200);
    asked.length = 0; heard();
    // Not covered by a rule, or never allowed whatever the rules are.
    await refused(page, own, ['http://only.test', 'http://only.test:990', 'http://a.only.test:99', 'http://wpt', 'http://xwpt', 'http://a.wpt.example.com', 'http://a_b..wpt',
      'http://example.com', 'https://192.0.2.1', 'http://a.wpt.', top, 'https://a.sealed.test']);
    const wrong = heard().filter(url => !url.startsWith(own + '/worker.js?') && !url.startsWith(own + '/to?'));
    // Ports that no page may reach are closed behind a proxy too.
    assert.deepEqual([await text(page, 'http://a.wpt:6667/fetch'), await echo(page, 'ws://a.wpt:6667/echo')], ['blocked', 'blocked']);
    assert.deepEqual([wrong, asked], [[], []]);
    // A proxied answer can't lead a page out of the list either.
    assert.match(String(await visit(page, 'http://a.wpt/away')), /^net::/);
    assert.deepEqual(asked.splice(0).map(([url]) => url), ['GET http://a.wpt/away']);
    // The tunnel must open, and carry nothing before the page's own handshake.
    for (const [name, reply] of Object.entries({ 'a refusal': 'HTTP/1.1 403 No\r\n\r\n', 'a login': 'HTTP/1.1 407 Who\r\nProxy-Authenticate: Basic realm=x\r\n\r\n',
      'a redirect': `HTTP/1.1 302 Found\r\nLocation: ${own}/visit\r\n\r\n`, 'a head and more': 'HTTP/1.1 200 OK\r\n\r\nHTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\nok',
      'an interim reply': 'HTTP/1.1 100 Continue\r\n\r\n', 'half a head': 'HTTP/1.1 200 OK\r\n', 'no HTTP': 'hello\r\n\r\n', 'nothing': '\r\n\r\n' })) {
      twist = reply;
      assert.equal(await visit(page, 'https://deep.wpt/visit'), 'net::ERR_TUNNEL_CONNECTION_FAILED', name);
      assert.equal(await visit(page, own + '/app'), 200);
      assert.equal(await echo(page, 'ws://socket.wpt/echo'), 'blocked', name);
    }
    twist = '';
    assert.deepEqual(heard().filter(url => !url.endsWith('/app')), []);
    // The proxy can't stand in for the server.
    assert.equal(await visit(page, 'https://name.wpt/visit'), 'net::ERR_CERT_COMMON_NAME_INVALID');
    assert.equal(await visit(page, 'https://deep.wpt/visit'), 200);
    assert.deepEqual(heard(), ['https://deep.wpt/visit']);
    await close();
    // A secure proxy proves who it is before it hears where a page wants to go.
    const reached = [], impostor = behave(createSecure(ca.issue({ dns: ['site.test'], ips: [] }), (req, res) => { reached.push(req.url); res.end(); }));
    impostor.on('connect', req => reached.push(req.url));
    const false_ = `https://localhost:${await listen(impostor)}`;
    const second = await launch([own, false_], { ca: authority, proxy: `*.wpt=${false_}` });
    assert.equal(await visit(second.page, 'http://a.wpt/visit'), 'net::ERR_CERT_COMMON_NAME_INVALID');
    assert.equal(await visit(second.page, own + '/app'), 200);
    assert.equal(await echo(second.page, 'ws://a.wpt/echo'), 'blocked');
    assert.deepEqual(reached, []);
    await second.close();
    // Without an authority a tunnel is no way around the certificate.
    asked.length = 0;
    const third = await launch([own, via], { proxy: `*.wpt=${via}` });
    assert.match(String(await visit(third.page, 'https://deep.wpt/visit')), /^net::/);
    assert.deepEqual(asked, []);
    assert.equal(await visit(third.page, 'http://deep.wpt/visit'), 200);
    await third.close();
  },

  async teardown() {
    const url = 'http://name.wpt/visit', before = [...relay.open, ...secure.open, ...plain.open].length;
    const first = await launch([www, via], { ca: authority, proxy: `*.wpt=${via}` });
    // Another host at the same time doesn't share the rules.
    const second = await launch([www, via], { ca: authority });
    assert.deepEqual([await visit(first.page, url), await visit(first.page, 'https://deep.wpt/app')], [200, 200]);
    assert.equal(await echo(first.page, 'wss://deep.wpt/echo'), 'hello');
    asked.length = 0;
    assert.match(String(await visit(second.page, url)), /^net::/);
    await first.close();
    // Its connections end with it, tunnels too, and nothing is left for the next one.
    for (let i = 0; i < 50 && [...relay.open, ...secure.open, ...plain.open].length > before; i++) await delay(20);
    assert.equal([...relay.open, ...secure.open, ...plain.open].length, before);
    await second.close();
    const third = await launch([www, via], { ca: authority });
    assert.match(String(await visit(third.page, url)), /^net::/);
    assert.equal(await visit(third.page, www + '/app'), 200);
    assert.deepEqual(asked, []);
    await third.close();
  },

  async settings() {
    const origins = { 'a public name': 'http://example.com', 'a public name below a listed one': 'http://site.test.example.com', 'a made-up domain': 'http://name.wpt',
      'a wildcard': 'http://*.site.test', 'an empty label': 'http://a..test', 'a dot at the end': 'http://site.test.', 'a dot at the start': 'http://.test',
      'a dash at the start': 'http://-a.test', 'a user': 'http://user@site.test', 'other letters': 'http://é.test', 'a label too long': `http://${'a'.repeat(64)}.test`, 'a name too long': `http://a${longest}`,
      'no port': 'http://site.test:', 'a port out of range': 'http://site.test:65536', 'a path': 'http://site.test/app', 'another scheme': 'ftp://site.test' };
    for (const [name, value] of Object.entries(origins)) {
      const run = spawnSync(program, ['--port', '0'], { env: environment([www, value]), timeout: 5000, encoding: 'utf8' });
      assert.ok(run.signal === null && run.stdout === '', name + ' was accepted');
      assert.match(run.stderr, /KS_FIXTURE_ORIGINS requires/, name);
    }
    const listed = [www, via, viaSecure], proxies = { 'no list': [undefined, `*.wpt=${via}`], 'an empty value': [listed, ''], 'an empty rule': [listed, `*.wpt=${via},`],
      'no proxy': [listed, '*.wpt'], 'a proxy that is not listed': [listed, `*.wpt=http://127.0.0.1:${port}`], 'another scheme for it': [listed, `*.wpt=${via.replace('http', 'https')}`],
      'a public proxy': [listed, '*.wpt=http://proxy.example.com:8080'], 'a proxy with a path': [listed, `*.wpt=${via}/proxy`], 'every host': [listed, `*=${via}`],
      'a public name': [listed, `example.com=${via}`], 'names below a public one': [listed, `*.example.com=${via}`], 'a wildcard in the middle': [listed, `a.*.wpt=${via}`],
      'another address': [listed, `192.0.2.1=${via}`], 'addresses': [listed, `*.0.0.1=${via}`], 'no port': [listed, `*.wpt:=${via}`], 'port 0': [listed, `*.wpt:0=${via}`],
      'a scheme': [listed, `http://a.wpt=${via}`], 'DIRECT': [listed, '*.wpt=DIRECT'] };
    for (const [name, [origins, proxy]] of Object.entries(proxies)) {
      const run = spawnSync(program, ['--port', '0'], { env: environment(origins, proxy, origins && authority), timeout: 5000, encoding: 'utf8' });
      assert.ok(run.signal === null && run.stdout === '', name + ' was accepted');
      assert.match(run.stderr, /KS_FIXTURE_PROXY requires/, name);
    }
    // A secure proxy needs the authority that vouches for it.
    const run = spawnSync(program, ['--port', '0'], { env: environment(listed, `*.wpt=${viaSecure}`), timeout: 5000, encoding: 'utf8' });
    assert.ok(run.signal === null && run.stdout === '');
    assert.match(run.stderr, /KS_FIXTURE_PROXY requires/);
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
