import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startClassic } from './bridge.mjs';

const deps = process.env.KITESURF_TEST_DEPS ?? join(process.env.HOME, '.cache/kitesurf-goose-deps');
export const { chromium } = createRequire(deps + '/')('playwright-core');
const native = process.env.KS_HOST;

export async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

async function run(browser, server, check) {
  let checks = 0;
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

  await check(browser, send);
  return checks;
}

async function runBridge(browser, origin, check) {
  try {
    const classic = await startClassic(browser, origin);
    try {
      return await run(browser, classic.server, check);
    } finally {
      await classic.close();
    }
  } finally {
    await browser.close();
  }
}

export async function withClassic(origin, check, reference = false) {
  if (reference) {
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
    return runBridge(browser, origin, check);
  }
  const args = ['--host', '127.0.0.1', '--port', '0'];
  if (!native) args.unshift('host/ks-serve.mjs');
  const host = spawn(native || process.execPath, args, {
    stdio: ['ignore', 'pipe', 'inherit'], detached: true,
    env: { ...process.env, KS_FIXTURE_ORIGINS: origin },
  });
  const exited = new Promise(resolve => host.once('close', resolve));
  try {
    const [line] = await Promise.race([
      once(host.stdout, 'data', { signal: AbortSignal.timeout(10000) }),
      once(host, 'exit').then(() => { throw new Error('Host exited before startup'); }),
    ]);
    const [ws] = /ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser/.exec(line);
    const browser = await chromium.connectOverCDP(ws);
    return await runBridge(browser, origin, check);
  } finally {
    host.kill();
    await exited;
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
