// Run with KS_HOST=out/ks-serve, COMPARE_CHROMIUM=/path/to/chrome, or neither (Node).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const deps = resolve(process.env.KITESURF_TEST_DEPS || 'examples');
const { chromium } = createRequire(deps + '/')('playwright-core');

// This exact probe runs in both globals. Report the failing check by name.
function probe() {
  const failures = [];
  function check(name, ok) { if (!ok) failures.push(name); }
  function rejects(name, fn) {
    try { fn(); } catch (e) { if (e instanceof TypeError) return; }
    failures.push(name);
  }
  const desc = Object.getOwnPropertyDescriptor;
  const proto = Origin.prototype, a = new Origin(), b = new Origin(), copy = Origin.from(a);
  check('constructor', Origin.length === 0 && Object.getPrototypeOf(a) === proto && proto.constructor === Origin);
  check('global descriptor', !desc(self, 'Origin').enumerable && desc(self, 'Origin').configurable && desc(self, 'Origin').writable);
  const tag = desc(proto, Symbol.toStringTag);
  check('tag', tag.value === 'Origin' && tag.configurable && !tag.writable && !tag.enumerable && String(a) === '[object Origin]');
  check('opaque', a.opaque && a.isSameOrigin(a) && !a.isSameOrigin(b) && !a.isSameSite(b));
  check('copy', copy !== a && copy.opaque && copy.isSameOrigin(a) && a.isSameSite(copy));
  const attr = desc(proto, 'opaque');
  check('getter', attr.enumerable && attr.configurable && attr.get.length === 0 && !attr.set);
  rejects('getter brand', () => attr.get.call(proto));
  rejects('new required', () => Origin());
  for (const [owner, key] of [[Origin, 'from'], [proto, 'isSameOrigin'], [proto, 'isSameSite']]) {
    const d = desc(owner, key);
    check(key, d.enumerable && d.configurable && d.writable && d.value.length === 1 && d.value.name === key);
    rejects(key + ' missing', () => d.value.call(a));
    rejects(key + ' constructor', () => new d.value(a));
    if (owner === proto) {
      rejects(key + ' receiver', () => d.value.call({}, a));
      rejects(key + ' argument', () => a[key](Object.create(proto)));
      rejects(key + ' proxy', () => a[key](new Proxy(a, {})));
    }
  }
  const from = Origin.from;
  const invalid = [null, 1, '', '/relative', 'https://[bad]', 'http://x:65536', 'filesystem:invalid', location,
    new MessageEvent('message', { origin: self.origin }), Object.create(proto),
    new Proxy(new URL(location.href), {}), { toString() { throw new Error('coerced'); } }];
  invalid.forEach((value, i) => rejects('invalid ' + i, () => from(value)));
  check('global', from(self).isSameOrigin(from(location.href)));
  const url = new URL('https://EXAMPLE.com:443/a');
  const snapshot = from(url);
  url.port = '8443';
  check('URL snapshot', snapshot.isSameOrigin(from('https://example.com')) && !snapshot.isSameOrigin(from(url)));
  for (const text of ['data:,x', 'about:blank', 'custom://example.com', 'blob:null/id']) {
    const first = from(text);
    check(text, first.opaque && !first.isSameSite(from(text)) && !first.isSameOrigin(from(text)));
  }
  for (const [left, right, sameOrigin, sameSite] of [
    ['https://u:p@EXAMPLE.com:443/a', 'https://example.com/b', true, true],
    ['https://example.com:0', 'https://example.com', false, true],
    ['http://example.com', 'https://example.com', false, false],
    ['ws://a.example', 'http://a.example', false, false],
    ['blob:https://example.org/id', 'https://example.org', true, true],
    ['filesystem:https://example.org/temporary/file', 'https://example.org', true, true],
    ['https://bücher.example', 'https://xn--bcher-kva.example', true, true],
    ['file:///a', 'file:///b', true, true],
    ['http://127.1', 'http://127.0.0.1', true, true],
    ['http://127.0.0.1', 'http://128.0.0.1', false, false],
    ['http://[::1]:81', 'http://[0:0::1]', false, true],
    ['http://[::1]', 'http://[::2]', false, false],
    ['http://localhost:81', 'http://localhost', false, true],
    ['http://a.localhost', 'http://b.localhost', false, false],
    ['https://a.example.co.uk', 'https://b.example.co.uk:81', false, true],
    ['https://example.co.uk', 'https://other.co.uk', false, false],
    ['https://a.github.io', 'https://b.github.io', false, false],
    ['https://a.b.ck', 'https://c.b.ck', false, false],
    ['https://a.www.ck', 'https://b.www.ck', false, true],
    ['https://a.city.kawasaki.jp', 'https://b.city.kawasaki.jp', false, true],
    ['https://a.example.org.', 'https://example.org', false, false],
  ]) {
    const x = from(left), y = from(right);
    check(left + ' vs ' + right, x.isSameOrigin(y) === sameOrigin && y.isSameSite(x) === sameSite);
  }
  return failures;
}

const server = createServer((req, res) => {
  if (req.url === '/probe.js') {
    res.writeHead(200, { 'content-type': 'text/javascript' });
    return res.end('postMessage((' + probe + ')())');
  }
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end('<!doctype html><iframe></iframe>');
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;
let browser, host;
try {
  const { KS_HOST, COMPARE_CHROMIUM } = process.env;
  if (COMPARE_CHROMIUM) browser = await chromium.launch({ executablePath: COMPARE_CHROMIUM });
  else {
    const args = ['--port', '0'];
    if (!KS_HOST) args.unshift('host/ks-serve.mjs');
    host = spawn(KS_HOST || process.execPath, args, { stdio: ['ignore', 'pipe', 'inherit'] });
    const [line] = await once(host.stdout, 'data');
    browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  }
  const page = await browser.newPage();
  await page.goto(origin);
  assert.deepEqual(await page.evaluate(probe), []);
  assert.deepEqual(await page.evaluate(() => new Promise((resolve, reject) => {
    const worker = new Worker('/probe.js');
    worker.onmessage = e => { worker.terminate(); resolve(e.data); };
    worker.onerror = e => reject(new Error(e.message));
  })), []);
  assert.deepEqual(await page.evaluate(async () => {
    const here = Origin.from(window), frame = frames[0], opaque = new frame.Origin();
    const results = [here.isSameOrigin(Origin.from(frame)), opaque.isSameOrigin(Origin.from(opaque))];
    for (const tag of ['a', 'area']) {
      const link = document.createElement(tag);
      link.href = '/path';
      results.push(Origin.from(link).isSameOrigin(here));
    }
    const message = new Promise(resolve => addEventListener('message', resolve, { once: true }));
    postMessage('test', '*');
    results.push(Origin.from(await message).isSameOrigin(here));
    return results;
  }), [true, true, true, true, true]);
  console.log('Origin passed in Window, same-origin frame and dedicated worker');
} finally {
  await browser?.close();
  host?.kill();
  server.closeAllConnections();
  server.close();
}
