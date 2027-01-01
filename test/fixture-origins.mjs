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
import { after, before, test } from 'node:test';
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
  res.writeHead(200, { 'content-type': req.url.endsWith('.js') ? 'text/javascript' : 'text/html', 'origin-agent-cluster': '?0', 'cache-control': 'no-store' });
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
