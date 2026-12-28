// Adapted wire checks for the pinned Classic Get Current URL case. No WPT checkout needed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startClassic } from './webdriver-classic/bridge.mjs';

const deps = process.env.KITESURF_TEST_DEPS ?? join(process.env.HOME, '.cache/kitesurf-goose-deps');
const { chromium } = createRequire(deps + '/')('playwright-core');
const native = process.env.KS_HOST;
const inline = '/webdriver/tests/support/inline.py?doc=%3C%21doctype+html%3E%0A%3Cmeta+charset%3DUTF-8%3E%0A%3Cp%3Eframe' +
  '&mime=text%2Fhtml&charset=UTF-8';
let requests = 0, forbidden = 0, slow = 0, checks = 0;
const other = createServer((req, res) => {
  forbidden++;
  res.end('unexpected');
});
const fixture = createServer((req, res) => {
  if (req.url === '/slow') {
    slow++;
    return; // Hold the response until Page.stopLoading.
  }
  if (req.url === '/redirect') return res.writeHead(302, { location: '/final?q=surf#here' }).end();
  if (req.url === '/away') return res.writeHead(302, { location: blocked + '/away' }).end();
  res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' });
  if (req.url === '/pending') return res.end('<!doctype html><iframe src="/slow"></iframe>');
  if (req.url === inline) return res.end('<!doctype html>\n<meta charset=UTF-8>\n<p>frame');
  res.end('<!doctype html><title>Visit ' + ++requests + '</title>');
});

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

async function check(browser, server) {
  assert.equal(server.address().address, '127.0.0.1');
  const base = 'http://127.0.0.1:' + server.address().port;
  async function send(method, path, data, status = 200, error, headers = {}) {
    let body;
    if (typeof data === 'string') body = data;
    else body = JSON.stringify(data);
    const response = await fetch(base + path, {
      method, body, headers: { 'content-type': 'application/json', ...headers }, signal: AbortSignal.timeout(15000),
    });
    const envelope = await response.json();
    assert.equal(response.status, status, method + ' ' + path + ' ' + JSON.stringify(envelope));
    assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8');
    assert.equal(response.headers.get('cache-control'), 'no-cache');
    assert.deepEqual(Object.keys(envelope), ['value']);
    const { value } = envelope;
    if (error) {
      assert.equal(value.error, error);
      assert.equal(typeof value.message, 'string');
      assert.equal(typeof value.stacktrace, 'string');
    }
    checks++;
    return value;
  }

  assert.equal((await send('GET', '/status')).ready, true);
  await send('GET', '/status', undefined, 400, 'invalid argument', { origin });
  await send('POST', '/status', {}, 405, 'unknown method');
  await send('GET', '/unknown', undefined, 404, 'unknown command');
  await send('GET', '/session/bad%id/url', undefined, 404, 'invalid session id');
  await send('GET', '/session/00000000-0000-4000-8000-000000000001/url', undefined, 404, 'invalid session id');
  for (const data of [
    '{', { capabilities: {}, excess: 'x'.repeat(65536) }, null, [], {},
    { capabilities: [] }, { capabilities: { firstMatch: [] } },
    { capabilities: { alwaysMatch: { browserName: 1 } } },
    { capabilities: { alwaysMatch: { unknown: true } } },
    { capabilities: { alwaysMatch: { pageLoadStrategy: 'fast' } } },
    { capabilities: { alwaysMatch: { timeouts: { script: -1 } } } },
    { capabilities: { alwaysMatch: { browserName: 'goose-surf' }, firstMatch: [{ browserName: 'other' }] } },
  ]) {
    await send('POST', '/session', data, 400, 'invalid argument');
  }
  await send('POST', '/session', { capabilities: { alwaysMatch: { acceptInsecureCerts: true } } },
    500, 'session not created');

  const contexts = browser.contexts().length;
  const { sessionId, capabilities } = await send('POST', '/session', {
    capabilities: { alwaysMatch: {}, firstMatch: [{ browserName: 'other' }, { browserName: 'goose-surf' }] },
  });
  assert.match(sessionId, /^[0-9a-f-]{36}$/);
  assert.equal(capabilities.browserName, 'goose-surf');
  assert.equal(capabilities.pageLoadStrategy, 'normal');
  assert.equal(browser.contexts().length, contexts + 1);
  assert.equal((await send('GET', '/status')).ready, false);
  await send('POST', '/session', { capabilities: {} }, 500, 'session not created');

  const path = '/session/' + sessionId;
  const get = name => send('GET', path + name);
  const post = async (name, data = {}) => assert.equal(await send('POST', path + name, data), null);
  const current = async expected => {
    const value = await get('/url');
    assert.equal(typeof value, 'string');
    assert.equal(value, expected);
  };
  await current('about:blank');
  await send('GET', path + '/back', undefined, 405, 'unknown method');
  await send('GET', path + '/element', undefined, 404, 'unknown command');
  await send('GET', path + '0/url', undefined, 404, 'invalid session id');
  const defaults = { script: 30000, pageLoad: 300000, implicit: 0 };
  assert.deepEqual(await get('/timeouts'), defaults);
  for (const key of Object.keys(defaults)) {
    for (const bad of [false, '10', [], {}, -1, 2.5, 2 ** 53]) {
      await send('POST', path + '/timeouts', { [key]: bad }, 400, 'invalid argument');
    }
    for (const value of [null, 0, Number.MAX_SAFE_INTEGER]) {
      await post('/timeouts', { [key]: value });
      assert.equal((await get('/timeouts'))[key], value);
    }
  }
  // A large valid timeout must not wrap to 1 ms in the Node timer.
  await post('/url', { url: origin + inline });
  await current(origin + inline);
  await post('/timeouts', { pageLoad: null });
  await post('/url', { url: 'about:blank' });
  await post('/timeouts', { pageLoad: 0 });
  await send('POST', path + '/url', { url: origin + inline }, 500, 'timeout');
  await post('/timeouts', { script: 1000, pageLoad: 3000, implicit: 0 });
  await post('/timeouts', { unknown: 42 });
  await send('POST', path + '/timeouts', null, 400, 'invalid argument');
  await send('POST', path + '/timeouts', { implicit: 1, script: -1 }, 400, 'invalid argument');
  assert.deepEqual(await get('/timeouts'), { script: 1000, pageLoad: 3000, implicit: 0 });

  for (const url of [undefined, 1, 'foo', 'http://', 'about:config', 'file:///tmp/x', 'data:text/html,x',
    'javascript:void(0)', 'https://example.org/', blocked, origin.replace('://', '://user@')]) {
    await send('POST', path + '/url', { url }, 400, 'invalid argument');
  }
  await current('about:blank');
  await post('/url', { url: 'about:blank' });
  await current('about:blank');
  // test_get_current_url_matches_location and test_get_current_url_after_modified_location
  const doc = origin + inline;
  await post('/url', { url: doc });
  await current(doc);
  assert.equal(await get('/title'), '');
  await post('/url', { url: doc + '#foo' });
  await current(doc + '#foo');
  await post('/url', { url: origin + '/redirect' });
  const final = origin + '/final?q=surf#here';
  await current(final);
  assert.equal(await get('/title'), 'Visit 1');
  await post('/back');
  await current(doc + '#foo');
  await post('/forward');
  await current(final);
  const before = requests;
  await post('/refresh');
  assert.equal(requests, before + 1);
  assert.equal(await get('/title'), 'Visit ' + requests);
  await current(final);
  await send('POST', path + '/url', { url: origin + '/away' }, 500, 'unknown error');
  assert.equal(forbidden, 0);
  await post('/timeouts', { pageLoad: 250 });
  const start = performance.now();
  await send('POST', path + '/url', { url: origin + '/slow' }, 500, 'timeout');
  assert(performance.now() - start >= 240, 'pageLoad expired early');
  assert.equal(slow, 1);
  // A commit alone is insufficient. The root must also finish loading its child.
  await post('/timeouts', { pageLoad: 1000 });
  await send('POST', path + '/url', { url: origin + '/pending' }, 500, 'timeout');
  await current(origin + '/pending');
  assert.equal(slow, 2);
  await post('/timeouts', defaults);
  await post('/url', { url: doc });
  await current(doc);

  // Close the tab out of band to distinguish a lost window from a deleted session.
  await browser.contexts().at(-1).pages()[0].close();
  await send('GET', path + '/url', undefined, 404, 'no such window');
  assert.equal(await send('DELETE', path), null);
  assert.equal(browser.contexts().length, contexts);
  await send('GET', path + '/url', undefined, 404, 'invalid session id');
  await send('DELETE', path, undefined, 404, 'invalid session id');
  const fresh = await send('POST', '/session', { capabilities: { alwaysMatch: { timeouts: { script: 5 } } } });
  assert.notEqual(fresh.sessionId, sessionId);
  assert.deepEqual(await send('GET', '/session/' + fresh.sessionId + '/timeouts'), { ...defaults, script: 5 });
  assert.equal(await send('GET', '/session/' + fresh.sessionId + '/url'), 'about:blank');
  assert.equal(await send('DELETE', '/session/' + fresh.sessionId), null);
  assert.equal(browser.contexts().length, contexts);
  assert.equal((await send('GET', '/status')).ready, true);
}

const origin = await listen(fixture);
const blocked = await listen(other);
const args = ['--host', '127.0.0.1', '--port', '0'];
if (!native) args.unshift('host/ks-serve.mjs');
const host = spawn(native || process.execPath, args, {
  stdio: ['ignore', 'pipe', 'inherit'], detached: true,
  env: { ...process.env, KS_FIXTURE_ORIGINS: origin },
});
const exited = new Promise(resolve => host.once('close', resolve));
let browser, classic;
try {
  const [line] = await Promise.race([
    once(host.stdout, 'data', { signal: AbortSignal.timeout(10000) }),
    once(host, 'exit').then(() => { throw new Error('Host exited before startup'); }),
  ]);
  const [ws] = /ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser/.exec(line);
  browser = await chromium.connectOverCDP(ws);
  classic = await startClassic(browser, origin);
  await check(browser, classic.server);
} finally {
  try {
    await classic?.close();
    await browser?.close();
  } finally {
    host.kill();
    await exited;
    for (const server of [fixture, other]) {
      server.closeAllConnections();
      server.close();
    }
    // The host and its engines share a dedicated process group.
    for (let i = 0; host.pid; i++) {
      try { process.kill(-host.pid, 0); } catch (error) {
        if (error.code === 'ESRCH') break;
        throw error;
      }
      if (i === 100) {
        process.kill(-host.pid, 'SIGKILL');
        assert.fail('Leaked host process group');
      }
      await delay(10);
    }
  }
}
console.log('ok WebDriver Classic', native || 'Node', checks, 'HTTP responses, process group exited');
