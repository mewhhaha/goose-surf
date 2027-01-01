// What a page may do with a page of another origin, on names that are origins of their
// own: which of them are secure, how messages and what they carry arrive, and
// what history and listeners do across them. Every name is this machine.
//   KS_HOST= node test/fixture-origins.mjs
//   KS_HOST=out/ks-serve node test/fixture-origins.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createPlain } from 'node:http';
import { createServer as createSecure } from 'node:https';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test as check } from 'node:test';
import { fixtureAuthority } from './fixture-ca.mjs';

const deps = resolve(process.env.KITESURF_TEST_DEPS || 'examples');
const { chromium } = createRequire(deps + '/')('playwright-core');
const reference = process.argv.includes('--chromium');
const TOP = 'web-platform.test', names = [TOP, 'www.' + TOP, 'www1.' + TOP, 'not-' + TOP];
const dir = mkdtempSync(join(tmpdir(), 'ks-origins-'));
const files = new Map(), servers = [], requests = [];
let browser, host, port, securePort;
const at = (name, scheme = 'http') => `${scheme}://${name}:${scheme === 'http' ? port : securePort}`;
const answer = (req, res) => {
  requests.push(new URL(req.url, `http://${req.headers.host}`).host.replace(/:.*/, '') + req.url);
  const file = files.get(req.url);
  if (!file) return res.writeHead(404).end();
  res.writeHead(200, { 'content-type': req.url.endsWith('.js') ? 'text/javascript' : 'text/html', 'origin-agent-cluster': '?0', 'cache-control': 'no-store',
    'permissions-policy': 'unload=*' }); // without it Chromium no longer has that event
  res.end(file);
};
const listen = async server => {
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
};
before(async () => {
  const ca = fixtureAuthority(), authority = join(dir, 'ca.pem'), leaf = ca.issue({ dns: [...names, 'localhost'] });
  writeFileSync(authority, ca.pem);
  port = await listen(createPlain(answer));
  securePort = await listen(createSecure(leaf, answer));
  if (reference) {
    const key = new X509Certificate(leaf.cert).publicKey.export({ type: 'spki', format: 'der' });
    browser = await chromium.launch({ args: ['--host-resolver-rules=MAP *.test 127.0.0.1',
      '--ignore-certificate-errors-spki-list=' + createHash('sha256').update(key).digest('base64')] });
    return;
  }
  const native = process.env.KS_HOST, env = { ...process.env };
  if (native) Object.assign(env, { KS_FIXTURE_CA: authority,
    KS_FIXTURE_ORIGINS: [...names, 'localhost'].flatMap(name => [at(name), at(name, 'https')]).join(',') });
  else env.NODE_EXTRA_CA_CERTS = authority;
  host = spawn(native || process.execPath, [...(native ? [] : ['--import', new URL('./wpt-hosts.mjs', import.meta.url).href, 'host/ks-serve.mjs']), '--port', '0'],
    { env, stdio: ['ignore', 'pipe', 'inherit'] });
  const [line] = await once(host.stdout, 'data');
  browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
});
after(async () => {
  await browser?.close();
  host?.kill();
  for (const server of servers) { server.closeAllConnections(); server.close(); }
  rmSync(dir, { recursive: true, force: true });
});
const test = (name, run) => check(name, { timeout: 15000 }, run);
async function open(t, url) {
  const page = await (browser.contexts()[0] ?? await browser.newContext()).newPage();
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  await page.goto(url);
  return page;
}

files.set('/plain', '<!doctype html><title>plain</title>');

// WebCrypto as a page or a worker has it. A UUID needs a secure context too, and random values don't.
const EXPOSED = `[isSecureContext, 'subtle' in crypto && !!crypto.subtle, 'SubtleCrypto' in self, 'CryptoKey' in self,
  'randomUUID' in crypto, crypto.getRandomValues(new Uint8Array(8)).some(Boolean)]`;
files.set('/exposed.js', `const seen = ${EXPOSED};
  if ('onconnect' in self) onconnect = e => e.ports[0].postMessage(seen); else postMessage(seen);`);
files.set('/exposed', `<script>
  const heard = target => new Promise(done => { target.onmessage = e => done(e.data); });
  const exposed = async () => [${EXPOSED}, await heard(new Worker('/exposed.js')), await heard(new SharedWorker('/exposed.js').port)];
  if (parent !== window || opener) exposed().then(seen => (opener ?? parent).postMessage([origin, ...seen], '*'));
</script>`);
const SECURE = Array(3).fill([true, true, true, true, true, true]), INSECURE = Array(3).fill([false, false, false, false, false, true]);

test('a page has WebCrypto where its own context is secure', async t => {
  for (const [url, expected] of [[at(TOP), INSECURE], [at('www.' + TOP), INSECURE], [at(TOP, 'https'), SECURE],
    [at('localhost'), SECURE], [at('localhost', 'https'), SECURE]]) {
    const page = await open(t, url + '/exposed');
    assert.deepEqual(await page.evaluate(() => exposed()), expected, url);
  }
});

test('a frame has WebCrypto where every page above it is secure too, and a popup where it is itself', async t => {
  const seen = (page, url, popup) => page.evaluate(([url, popup]) => new Promise(done => {
    addEventListener('message', e => { done(e.data); popup ? other.close() : other.remove(); }, { once: true });
    const other = popup ? open(url) : document.body.appendChild(document.createElement('iframe'));
    if (!popup) other.src = url;
  }), [url + '/exposed', popup]);
  const insecure = await open(t, at(TOP) + '/plain');
  for (const url of [at('www1.' + TOP, 'https'), at('localhost'), at('www1.' + TOP)]) {
    assert.deepEqual(await seen(insecure, url), [url, ...INSECURE], url);
    assert.deepEqual(await seen(insecure, url, true), [url, ...(url === at('www1.' + TOP) ? INSECURE : SECURE)], url + ' as a popup');
  }
  const secure = await open(t, at(TOP, 'https') + '/plain');
  for (const url of [at('www1.' + TOP, 'https'), at('localhost')]) assert.deepEqual(await seen(secure, url), [url, ...SECURE], url);
  assert.deepEqual(await seen(secure, at('www1.' + TOP), true), [at('www1.' + TOP), ...INSECURE]);
});

// Answers from another origin. What arrives says where it came from.
files.set('/peer', `<script>
  const say = (data, transfer) => (opener ?? parent).postMessage(data, '*', transfer);
  onmessageerror = e => say(['error', e.origin, e.data, e.ports.length]);
  onmessage = async e => {
    const from = [e.origin, e.source === (opener ?? parent)];
    if (e.data.port) {
      const [port] = e.ports;
      port.onmessage = ({ data, origin, source }) => port.postMessage([data, origin, source]);
      return say([...from, e.ports.length, Object.isFrozen(e.ports), port instanceof MessagePort]);
    }
    if (e.data.buffer) return say([...from, [...new Uint8Array(e.data.buffer)], e.data.view.buffer === e.data.buffer]);
    if (e.data.image) {
      const canvas = new OffscreenCanvas(e.data.image.width, e.data.image.height), context = canvas.getContext('2d');
      context.drawImage(e.data.image, 0, 0);
      return say([...from, canvas.width, canvas.height, [...context.getImageData(0, 0, 2, 1).data]]);
    }
    if (e.data.key) {
      const { key } = e.data, iv = new Uint8Array(16), secret = await crypto.subtle.encrypt({ name: 'AES-CBC', iv }, key, new Uint8Array([7]));
      const raw = await crypto.subtle.exportKey('raw', key).catch(e => e.name);
      return say([...from, key instanceof CryptoKey, key.extractable, key.usages, raw, secret], [secret]);
    }
    say([...from, e.data]);
  };
</script>`);
const ask = `const asked = (send, target = self, type = 'message') => new Promise(done => {
    target.addEventListener(type, e => done([e.origin, e.data]), { once: true });
    send();
  });
  const framed = url => new Promise(done => {
    const frame = document.body.appendChild(document.createElement('iframe'));
    frame.onload = () => done(frame.contentWindow);
    frame.src = url;
  });`;
files.set('/asks', `<body><script>${ask}</script>`);

test('messages, ports, buffers and pictures reach another origin once, and only the one that is named', async t => {
  const own = at(TOP), page = await open(t, own + '/asks');
  for (const other of [at('www1.' + TOP), at('not-' + TOP), at('localhost')]) {
    const seen = await page.evaluate(async other => {
      const child = await framed(other + '/peer'), seen = {};
      // Nothing comes back for the first two, or it would come first.
      seen.named = await asked(() => {
        child.postMessage('for this page', location.origin);
        child.postMessage('for another port', other.replace(/:\d+$/, ':1'));
        child.postMessage('for the frame', other);
      });
      const { port1, port2 } = new MessageChannel();
      port2.postMessage('before');
      const heard = [], three = new Promise(done => { port2.onmessage = e => { heard.push([e.data, e.origin, e.source]); if (heard.length === 2) done(); }; });
      // What was sent before goes along, and the sender can do nothing more with its own end.
      seen.port = await asked(() => child.postMessage({ port: true }, other, [port1]));
      port1.postMessage('from the sender');
      port1.start();
      port2.postMessage('after');
      await three;
      seen.heard = heard;
      try { child.postMessage(0, other, [port1]); } catch (e) { seen.twice = e.name; }
      const buffer = new Uint8Array([3, 1, 4]).buffer;
      seen.buffer = await asked(() => child.postMessage({ buffer, view: new Uint8Array(buffer, 1) }, other, [buffer]));
      const canvas = new OffscreenCanvas(2, 1), context = canvas.getContext('2d');
      context.fillStyle = 'rgb(128 64 32)';
      context.fillRect(0, 0, 1, 1);
      const image = await createImageBitmap(canvas);
      seen.image = await asked(() => child.postMessage({ image }, other, [image]));
      seen.left = [buffer.byteLength, buffer.detached, image.width, image.height];
      try { child.postMessage({ image }, other); } catch (e) { seen.closed = e.name; }
      return seen;
    }, other);
    assert.deepEqual(seen, {
      named: [other, [own, true, 'for the frame']],
      port: [other, [own, true, 1, true, true]],
      heard: [[['before', '', null], '', null], [['after', '', null], '', null]], twice: 'DataCloneError',
      buffer: [other, [own, true, [3, 1, 4], true]],
      image: [other, [own, true, 2, 1, [128, 64, 32, 255, 0, 0, 0, 0]]],
      left: [0, true, 0, 0], closed: 'DataCloneError',
    }, other);
  }
});

test('a key reaches another origin that is secure, and is an error anywhere else', async t => {
  const own = at(TOP, 'https'), page = await open(t, own + '/asks');
  await page.evaluate(async () => { self.key = await crypto.subtle.generateKey({ name: 'AES-CBC', length: 128 }, false, ['encrypt', 'decrypt']); });
  const send = (url, popup) => page.evaluate(async ([url, popup]) => {
    const other = popup ? open(url + '/peer') : await framed(url + '/peer');
    // A popup of another origin doesn't say when it is there.
    for (let heard; popup && !heard;) heard = await Promise.race([asked(() => other.postMessage('there?', '*')), new Promise(r => setTimeout(r, 50))]);
    const reply = await asked(() => other.postMessage({ key }, '*')), next = await asked(() => other.postMessage('next', '*'));
    const secret = reply[1].pop();
    if (secret instanceof ArrayBuffer) reply[1].push([...new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-CBC', iv: new Uint8Array(16) }, key, secret))]);
    else reply[1].push(secret);
    if (popup) other.close();
    return [reply, next[1][2]];
  }, [url, popup]);
  for (const other of [at('www1.' + TOP, 'https'), at('not-' + TOP, 'https'), at('localhost')])
    for (const popup of [false, true]) assert.deepEqual(await send(other, popup), [[other, [own, true, true, false, ['encrypt', 'decrypt'], 'InvalidAccessError', [7]]], 'next'], other);
  for (const other of [at(TOP), at('www1.' + TOP)]) assert.deepEqual(await send(other, true), [[other, ['error', own, null, 0]], 'next'], other);
});

files.set('/one', `<script>onload = () => parent.postMessage('one', '*'); onmessage = e => { location = e.data; }</script>`);
files.set('/two', `<script>
  onload = () => parent.postMessage('two', '*');
  onmessage = () => history.back();
  for (const type of ['pagehide', 'unload']) addEventListener(type, () => { parent.postMessage(type, '*'); location = '/three'; });
</script>`);
files.set('/three', `<script>parent.postMessage('three', '*')</script>`);

test('a page that leaves for the one before it cannot go elsewhere as it unloads', async t => {
  // The same with one origin, so that a failure of the names looks different from one of history.
  for (const other of [at(TOP), at('www.' + TOP), at('not-' + TOP)]) {
    const page = await open(t, at(TOP) + '/plain');
    requests.length = 0;
    const seen = await page.evaluate(async two => {
      const log = [], until = text => new Promise(done => addEventListener('message', function heard(e) {
        if (e.data === text) { removeEventListener('message', heard); setTimeout(done); }
      }));
      onmessage = e => log.push([e.data, e.origin]);
      const frame = document.createElement('iframe');
      frame.allow = 'unload *';
      const go = async (text, send) => { const there = until(text); send(); await there; };
      const before = history.length;
      await go('one', () => { frame.src = '/one'; document.body.append(frame); });
      await go('two', () => frame.contentWindow.postMessage(two, '*'));
      await go('one', () => frame.contentWindow.postMessage('back', '*'));
      await new Promise(done => setTimeout(done, 300));
      const steps = history.length - before, address = frame.contentWindow.location.href;
      await go('two', () => history.forward());
      return { log, steps, address };
    }, other + '/two');
    assert.deepEqual(seen, { log: [['one', at(TOP)], ['two', other], ['pagehide', other], ['unload', other], ['one', at(TOP)], ['two', other]], steps: 1, address: at(TOP) + '/one' }, other);
    assert.ok(!requests.some(url => url.endsWith('/three')), other);
  }
});

// The window in the middle registers what its own child calls, and the child's
// click says nothing about who did.
files.set('/clicked', `<button></button><script>onmessage = () => document.querySelector('button').click()</script>`);
files.set('/listens', `<iframe src="/clicked"></iframe><script>
  const inside = frames[0];
  onmessage = e => {
    if (e.data !== 'start') return;
    inside.document.querySelector('button').addEventListener('click', parent.postMessage.bind(parent, 'from the middle', '*', undefined));
    inside.postMessage('click', '*');
  };
</script>`);
// A page of one origin around another, which has one of the first inside.
files.set('/around', `<iframe></iframe><script>
  const channel = new BroadcastChannel('names'), heard = [];
  channel.onmessage = e => heard.push(e.data);
  onmessage = e => {
    if (e.source === frames[0]) parent.postMessage(e.data, '*');
    else if (e.data.inside) document.querySelector('iframe').src = e.data.inside;
    else { channel.postMessage('from around'); parent.postMessage(heard, '*'); }
  };
</script>`);
files.set('/channel', `<script>
  const channel = new BroadcastChannel('names');
  channel.onmessage = e => { if (e.data === 'from outside') channel.postMessage(['inside heard', e.data, e.origin]); };
  parent.postMessage('inside is ready', '*');
</script>`);

test('a listener answers for the window that bound it, and a channel for its origin, across other origins', async t => {
  const own = at(TOP);
  for (const other of [at('www1.' + TOP), at('not-' + TOP)]) {
    const page = await open(t, own + '/asks');
    const seen = await page.evaluate(async other => {
      const middle = await framed(other + '/listens');
      return new Promise(done => {
        addEventListener('message', e => done([e.data, e.origin, e.source === middle]), { once: true });
        middle.postMessage('start', '*');
      });
    }, other);
    assert.deepEqual(seen, ['from the middle', other, true], other);
    const channels = await page.evaluate(async other => {
      const around = await framed(other + '/around'), channel = new BroadcastChannel('names'), heard = [];
      await asked(() => around.postMessage({ inside: location.origin + '/channel' }, '*'));
      const answer = new Promise(done => { channel.onmessage = e => { heard.push([e.data, e.origin]); done(); }; });
      channel.postMessage('from outside');
      await answer;
      const [, there] = await asked(() => around.postMessage('what did you hear?', '*'));
      await new Promise(done => setTimeout(done, 100));
      channel.close();
      return { heard, there };
    }, other);
    await page.close();
    assert.deepEqual(channels, { heard: [[['inside heard', 'from outside', own], own]], there: [] }, other);
  }
});

// Chromium lets such pages in. Goose Surf keeps each origin to itself (#95), which three files of WPT don't expect.
files.set('/domain', `<script>
  document.domain = '${TOP}';
  window.helper = name => new BroadcastChannel(name);
  onmessage = e => parent.postMessage([document.domain, ...['document', 'BroadcastChannel', 'helper'].map(key => {
    try { return typeof parent[key]; } catch (e) { return e.name; }
  })], '*');
</script>`);
test('a document.domain in common opens nothing to another origin', async t => {
  const page = await open(t, at(TOP) + '/asks');
  for (const other of [at('www.' + TOP), at('www1.' + TOP)]) assert.deepEqual(await page.evaluate(async other => {
    document.domain = document.domain;
    window.helper = name => new BroadcastChannel(name);
    const child = await framed(other + '/domain');
    const mine = ['document', 'BroadcastChannel', 'helper'].map(key => { try { return typeof child[key]; } catch (e) { return e.name; } });
    return [mine, await asked(() => child.postMessage('and you?', '*'))];
  }, other), reference ? [['object', 'function', 'function'], [other, [TOP, 'object', 'function', 'function']]]
    : [Array(3).fill('SecurityError'), [other, [TOP, ...Array(3).fill('SecurityError')]]], other);
});
