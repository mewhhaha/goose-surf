// Unit and live integration tests for WPT JavaScript-shell execution (Issue #479).
// Verifies shell execution identity (no Window/DOM/Worker wrapper), named assertion
// capture, ESM-Wasm dynamic import, negative controls, and #95 loading policy on
// both Node (host/ks-serve.mjs) and native (out/ks-serve) hosts.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import {
  auditJsShellReceipt,
  classifyJsShellResult,
  EXPECTED_SHELL_IDENTITY,
  isValidShellIdentity,
  makeJsShellReceipt,
  parseMetaDirectives,
  resolveScriptPath,
  runViaCdp,
} from './wpt-jsshell.mjs';
import { ROOT } from '../test/manifest.mjs';

// Minimal WPT-compatible testharness.js for offline self-contained tests.
// Uses the exact same ShellTestEnvironment detection as WPT resources/testharness.js.
const MINI_TESTHARNESS = `
(function (global_scope) {
  if ('document' in global_scope) throw new Error('Window environment detected');
  if ('WorkerGlobalScope' in global_scope) throw new Error('Worker environment detected');
  if (global_scope.GLOBAL && global_scope.GLOBAL.isShadowRealm()) throw new Error('ShadowRealm detected');

  const tests = [];
  const resultCallbacks = [];
  const completionCallbacks = [];
  let pending = 0;
  let allLoaded = false;
  let completed = false;
  const harnessStatus = { status: 0, message: null };

  function checkDone() {
    if (completed || !allLoaded || pending > 0) return;
    completed = true;
    for (const cb of completionCallbacks) cb(tests, harnessStatus);
  }

  Promise.resolve().then(() => {
    allLoaded = true;
    checkDone();
  });

  function recordTest(t) {
    for (const cb of resultCallbacks) cb(t);
    checkDone();
  }

  global_scope.add_result_callback = cb => resultCallbacks.push(cb);
  global_scope.add_completion_callback = cb => completionCallbacks.push(cb);
  global_scope.assert_true = (v, msg) => { if (v !== true) throw new Error(msg || ('expected true, got ' + v)); };
  global_scope.assert_false = (v, msg) => { if (v !== false) throw new Error(msg || ('expected false, got ' + v)); };
  global_scope.assert_equals = (a, b, msg) => { if (!Object.is(a, b)) throw new Error((msg ? msg + ': ' : '') + 'expected ' + b + ', got ' + a); };
  global_scope.test = (fn, name) => {
    const t = { name: String(name || 'Untitled'), status: 0, message: null };
    tests.push(t);
    try { fn(t); } catch (e) { t.status = 1; t.message = e && e.message ? e.message : String(e); }
    recordTest(t);
  };
  global_scope.promise_test = (fn, name) => {
    const t = { name: String(name || 'Untitled'), status: 0, message: null };
    tests.push(t);
    pending++;
    Promise.resolve().then(() => fn(t)).then(
      () => { pending--; recordTest(t); },
      e => { t.status = 1; t.message = e && e.message ? e.message : String(e); pending--; recordTest(t); },
    );
  };
  global_scope.async_test = (fn, name) => {
    const t = {
      name: String(name || 'Untitled'),
      status: 3,
      message: null,
      done() { if (this.status === 3) { this.status = 0; pending--; recordTest(this); } },
      step(f) { try { f(); } catch (e) { this.status = 1; this.message = String(e); pending--; recordTest(this); } },
    };
    tests.push(t);
    pending++;
    if (fn) t.step(() => fn(t));
    return t;
  };
})(self);
`;

// Minimal valid WebAssembly module exporting () -> i32 returning 42:
// (module (func (export "answer") (result i32) i32.const 42))
const WASM_42 = Buffer.from([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7f,
  0x03, 0x02, 0x01, 0x00,
  0x07, 0x0a, 0x01, 0x06, 0x61, 0x6e, 0x73, 0x77, 0x65, 0x72, 0x00, 0x00,
  0x0a, 0x06, 0x01, 0x04, 0x00, 0x41, 0x2a, 0x0b,
]);

// --- 1. Offline unit tests ---
function runOfflineUnitTests() {
  assert.equal(isValidShellIdentity(EXPECTED_SHELL_IDENTITY), true);
  assert.equal(isValidShellIdentity(null), false);
  assert.equal(isValidShellIdentity({ ...EXPECTED_SHELL_IDENTITY, hasWindow: true }), false);
  assert.equal(isValidShellIdentity({ ...EXPECTED_SHELL_IDENTITY, hasDocument: true }), false);
  assert.equal(isValidShellIdentity({ ...EXPECTED_SHELL_IDENTITY, globalIsWindow: true }), false);
  assert.equal(isValidShellIdentity({ ...EXPECTED_SHELL_IDENTITY, globalIsWorker: true }), false);
  assert.equal(isValidShellIdentity({ ...EXPECTED_SHELL_IDENTITY, globalIsShadowRealm: true }), false);
  assert.equal(isValidShellIdentity({ ...EXPECTED_SHELL_IDENTITY, globalIsJsshell: false }), false);
  assert.equal(isValidShellIdentity({ ...EXPECTED_SHELL_IDENTITY, globalProtoIsObjectProto: false }), false);
  assert.equal(isValidShellIdentity({ ...EXPECTED_SHELL_IDENTITY, extraProp: true }), false);

  assert.equal(resolveScriptPath('/wasm/jsapi/table/get-set.any.js', 'assertions.js'), '/wasm/jsapi/table/assertions.js');
  assert.equal(resolveScriptPath('/wasm/jsapi/table/get-set.any.js', '/wasm/jsapi/wasm-module-builder.js'), '/wasm/jsapi/wasm-module-builder.js');
  assert.throws(() => resolveScriptPath('/a.any.js', 'https://evil.test/x.js'));

  const meta = parseMetaDirectives([
    '// META: global=window,dedicatedworker,jsshell',
    '// META: title=My Shell Test',
    '// META: script=/wasm/jsapi/wasm-module-builder.js',
    '// META: script=assertions.js',
    '',
    'test(() => {});',
  ].join('\n'), '/wasm/jsapi/table/get-set.any.js');
  assert.deepEqual(meta.scripts, ['/wasm/jsapi/wasm-module-builder.js', '/wasm/jsapi/table/assertions.js']);
  assert.equal(meta.metaTitle, 'My Shell Test');

  const entry = {
    url: '/wasm/jsapi/test.any.js',
    source: '/wasm/jsapi/test.any.js',
    blob: 'a'.repeat(40),
    metaScripts: [],
    metaTitle: null,
    expectedScripts: ['/resources/testharness.js', '/wasm/jsapi/test.any.js'],
  };

  // Window wrapper substitution is classified as setup_error and rejected if forged as pass.
  const winWrapped = classifyJsShellResult(entry, {
    identity: { ...EXPECTED_SHELL_IDENTITY, hasWindow: true, hasDocument: true, globalIsWindow: true, globalIsJsshell: false },
    executedScripts: ['/resources/testharness.js', '/wasm/jsapi/test.any.js'],
    harness: { status: 0, statusName: 'OK', message: null },
    assertions: [{ name: 'ok', status: 'pass', message: null }],
    uncaughtErrors: [],
  });
  assert.equal(winWrapped.status, 'setup_error');
  assert.equal(winWrapped.reason, 'invalid-shell-identity');

  // Zero assertions cannot pass.
  const emptyRow = classifyJsShellResult(entry, {
    identity: EXPECTED_SHELL_IDENTITY,
    executedScripts: ['/resources/testharness.js', '/wasm/jsapi/test.any.js'],
    harness: { status: 0, statusName: 'OK', message: null },
    assertions: [],
    uncaughtErrors: [],
  });
  assert.equal(emptyRow.status, 'harness_error');
  assert.equal(emptyRow.reason, 'no-assertions');

  // Audit rejects forged Window wrapper claiming pass.
  const inventory = {
    wpt: 'ed5a113c628a2fe255aad1861b2b6e6c230b1817',
    manifestSha256: 'eafdc124a9e848c038ea79d281224b6189eb3ace8736a6077d58e754c482bfe4',
    cohort: 1,
    cases: [entry],
  };
  const validRow = classifyJsShellResult(entry, {
    identity: EXPECTED_SHELL_IDENTITY,
    executedScripts: ['/resources/testharness.js', '/wasm/jsapi/test.any.js'],
    harness: { status: 0, statusName: 'OK', message: null },
    assertions: [{ name: 'ok', status: 'pass', message: null }],
    uncaughtErrors: [],
  });
  const receipt = makeJsShellReceipt({
    inventory,
    host: 'node',
    build: { gitCommit: '1'.repeat(40), hostMode: 'node', ksEngineSha256: '2'.repeat(64), hostSha256: '3'.repeat(64) },
    tree: '4'.repeat(40),
    commit: '1'.repeat(40),
    timeoutMs: 31000,
    rows: [validRow],
  });
  assert.deepEqual(auditJsShellReceipt(inventory, receipt), {
    cohort: 1, selected: 1, pass: 1, fail: 0, timeout: 0, harness_error: 0, setup_error: 0,
  });

  const forgedWindow = structuredClone(receipt);
  forgedWindow.rows[0].identity.hasWindow = true;
  assert.throws(() => auditJsShellReceipt(inventory, forgedWindow), /Invalid shell identity/);

  const forgedRetry = structuredClone(receipt);
  forgedRetry.attempt = 2;
  assert.throws(() => auditJsShellReceipt(inventory, forgedRetry), /First-attempt/);

  const forgedHtml = structuredClone(receipt);
  forgedHtml.rows[0].url = '/wasm/jsapi/test.any.html';
  assert.throws(() => auditJsShellReceipt(inventory, forgedHtml), /Unknown or non-jsshell URL/);
}

// --- 2. Live integration tests against Node and Native hosts ---
async function startFixtureServer() {
  const routes = new Map([
    ['/resources/testharness.js', ['text/javascript; charset=utf-8', MINI_TESTHARNESS]],
    ['/wasm/helper.js', ['text/javascript; charset=utf-8', 'globalThis.HELPER_LOADED = 123;']],
    ['/wasm/rel-helper.js', ['text/javascript; charset=utf-8', 'globalThis.REL_HELPER = 456;']],
    ['/wasm/answer.wasm', ['application/wasm', WASM_42]],
    ['/wasm/mod.mjs', ['text/javascript; charset=utf-8', 'import { answer } from "./answer.wasm"; export const doubled = answer() * 2;']],
    ['/wasm/identity.any.js', ['text/javascript; charset=utf-8', `
      test(() => {
        assert_equals(typeof window, 'undefined', 'window undefined');
        assert_false('window' in globalThis, 'window not in globalThis');
        assert_equals(typeof document, 'undefined', 'document undefined');
        assert_false('document' in globalThis, 'document not in globalThis');
        assert_equals(typeof Window, 'undefined', 'Window undefined');
        assert_equals(typeof Document, 'undefined', 'Document undefined');
        assert_equals(typeof WorkerGlobalScope, 'undefined', 'WorkerGlobalScope undefined');
        assert_equals(typeof DedicatedWorkerGlobalScope, 'undefined', 'DedicatedWorkerGlobalScope undefined');
        assert_equals(typeof SharedWorkerGlobalScope, 'undefined', 'SharedWorkerGlobalScope undefined');
        assert_equals(typeof ServiceWorkerGlobalScope, 'undefined', 'ServiceWorkerGlobalScope undefined');
        assert_equals(typeof EventTarget, 'undefined', 'EventTarget undefined');
        assert_equals(typeof navigator, 'undefined', 'navigator undefined');
        assert_equals(typeof location, 'undefined', 'location undefined');
        assert_equals(typeof fetch, 'undefined', 'fetch undefined');
        assert_equals(self, globalThis, 'self === globalThis');
        assert_equals(Object.getPrototypeOf(globalThis), Object.prototype, 'plain Object.prototype');
        assert_false(GLOBAL.isWindow(), 'GLOBAL.isWindow()');
        assert_false(GLOBAL.isWorker(), 'GLOBAL.isWorker()');
        assert_false(GLOBAL.isShadowRealm(), 'GLOBAL.isShadowRealm()');
        assert_true(GLOBAL.isJsshell(), 'GLOBAL.isJsshell()');
        assert_equals(HELPER_LOADED, 123, 'root-relative META script');
        assert_equals(REL_HELPER, 456, 'relative META script');
      }, 'JS-shell global identity and META scripts');

      promise_test(async () => {
        assert_equals(typeof WebAssembly, 'object');
        assert_true(WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])));
        const wasmMod = await import('./answer.wasm');
        assert_equals(wasmMod.answer(), 42);
        const jsMod = await import('./mod.mjs');
        assert_equals(jsMod.doubled, 84);
      }, 'WebAssembly API and ESM-Wasm dynamic import in JS shell');
    `]],
    ['/wasm/fail-control.any.js', ['text/javascript; charset=utf-8', `
      test(() => { assert_equals(2 + 2, 4); }, 'passing assertion');
      test(() => { assert_equals(1, 2, 'deliberate mismatch'); }, 'failing assertion');
    `]],
    ['/wasm/uncaught-sync.any.js', ['text/javascript; charset=utf-8', `
      test(() => { assert_true(true); }, 'before throw');
      throw new Error('deliberate-sync-error');
    `]],
    ['/wasm/syntax-error.any.js', ['text/javascript; charset=utf-8', 'function ( { broken syntax']],
    ['/wasm/unhandled-rejection.any.js', ['text/javascript; charset=utf-8', `
      test(() => { assert_true(true); }, 'sync ok before rejection');
      Promise.reject(new Error('deliberate-unhandled-rejection'));
    `]],
    ['/wasm/uncaught-timer.any.js', ['text/javascript; charset=utf-8', `
      const t = async_test('waits while timer throws');
      setTimeout(() => { throw new Error('deliberate-timer-throw'); }, 0);
    `]],
    ['/wasm/timeout-control.any.js', ['text/javascript; charset=utf-8', `
      async_test(() => {}, 'never completes');
    `]],
  ]);

  const srv = createServer((req, res) => {
    const entry = routes.get(req.url);
    if (!entry) {
      res.statusCode = 404;
      res.end('not found');
      return;
    }
    res.setHeader('content-type', entry[0]);
    res.end(entry[1]);
  });
  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
  return { server: srv, origin: `http://127.0.0.1:${srv.address().port}` };
}

function makeCase(url, metaScripts = []) {
  return {
    url,
    source: url,
    blob: 'b'.repeat(40),
    metaScripts,
    metaTitle: null,
    expectedScripts: ['/resources/testharness.js', ...metaScripts, url],
  };
}

async function testPolicyRejection(host, allowedOrigin, blockedOrigin) {
  const hostEnv = { ...process.env };
  if (host === 'native') hostEnv.KS_FIXTURE_ORIGINS = allowedOrigin;
  const cmd = host === 'native'
    ? [join(ROOT, 'out/ks-serve'), ['--port', '0']]
    : [process.execPath, [join(ROOT, 'host/ks-serve.mjs'), '--port', '0']];
  const child = spawn(cmd[0], cmd[1], { cwd: ROOT, env: hostEnv, stdio: ['pipe', 'pipe', 'inherit'] });
  let ws = null;
  try {
    const first = (await createInterface({ input: child.stdout })[Symbol.asyncIterator]().next()).value;
    const wsUrl = /ws:\/\/\S+/.exec(first)[0];
    ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', rej, { once: true });
    });
    const send = (id, params) => new Promise(resolve => {
      const handler = event => {
        const msg = JSON.parse(String(event.data));
        if (msg.id === id) {
          ws.removeEventListener('message', handler);
          resolve(msg);
        }
      };
      ws.addEventListener('message', handler);
      ws.send(JSON.stringify({ id, method: 'Kitesurf.runJsShell', params }));
    });

    // file: scheme must always be rejected on both hosts (#95 loading policy).
    const fileReply = await send(1, { url: 'file:///etc/hosts', timeoutMs: 2000 });
    assert.ok(fileReply.error, `${host}: expected file: URL to be rejected`);
    assert.match(fileReply.error.message, /Unsupported test URL scheme/);

    // On native host, KS_FIXTURE_ORIGINS must block unauthorized loopback origins.
    if (host === 'native') {
      const blockedReply = await send(2, {
        url: blockedOrigin + '/wasm/identity.any.js',
        harnessUrl: blockedOrigin + '/resources/testharness.js',
        timeoutMs: 3000,
      });
      assert.ok(blockedReply.result?.setupError, 'native: expected unauthorized origin to fail with setupError');
      assert.match(blockedReply.result.setupError, /^script-load:/);
    }
  } finally {
    try { ws?.close(); } catch {}
    try { child.kill(); } catch {}
  }
}

async function runLiveHostTests(host, origin, otherOrigin) {
  const cases = [
    makeCase('/wasm/identity.any.js', ['/wasm/helper.js', '/wasm/rel-helper.js']),
    makeCase('/wasm/fail-control.any.js'),
    makeCase('/wasm/uncaught-sync.any.js'),
    makeCase('/wasm/syntax-error.any.js'),
    makeCase('/wasm/unhandled-rejection.any.js'),
    makeCase('/wasm/uncaught-timer.any.js'),
  ];
  const rows = await runViaCdp({ host, serverOrigin: origin, cases, timeoutMs: 10000 });
  const byUrl = new Map(rows.map(r => [r.url, r]));

  // 1. Positive shell identity + META scripts + WebAssembly + ESM-Wasm dynamic import.
  const idRow = byUrl.get('/wasm/identity.any.js');
  assert.equal(idRow.status, 'pass', `${host} identity failed: ${JSON.stringify(idRow)}`);
  assert.equal(isValidShellIdentity(idRow.identity), true);
  assert.deepEqual(idRow.subtests, { pass: 2 });
  assert.deepEqual(idRow.assertions.map(a => a.name), [
    'JS-shell global identity and META scripts',
    'WebAssembly API and ESM-Wasm dynamic import in JS shell',
  ]);

  // 2. Negative control: failing assertion recorded accurately as fail with named assertions.
  const failRow = byUrl.get('/wasm/fail-control.any.js');
  assert.equal(failRow.status, 'fail', `${host} fail control: ${JSON.stringify(failRow)}`);
  assert.deepEqual(failRow.subtests, { pass: 1, fail: 1 });
  assert.equal(failRow.assertions[0].name, 'passing assertion');
  assert.equal(failRow.assertions[0].status, 'pass');
  assert.equal(failRow.assertions[1].name, 'failing assertion');
  assert.equal(failRow.assertions[1].status, 'fail');
  assert.match(failRow.assertions[1].message, /deliberate mismatch/);

  // 3. Negative control: top-level uncaught sync error -> harness_error.
  const syncRow = byUrl.get('/wasm/uncaught-sync.any.js');
  assert.equal(syncRow.status, 'harness_error', `${host} sync error: ${JSON.stringify(syncRow)}`);
  assert.match(syncRow.reason, /deliberate-sync-error/);

  // 4. Negative control: SyntaxError -> harness_error.
  const syntaxRow = byUrl.get('/wasm/syntax-error.any.js');
  assert.equal(syntaxRow.status, 'harness_error', `${host} syntax error: ${JSON.stringify(syntaxRow)}`);
  assert.match(syntaxRow.reason, /SyntaxError/);

  // 5. Negative control: unhandled Promise rejection -> harness_error.
  const rejRow = byUrl.get('/wasm/unhandled-rejection.any.js');
  assert.equal(rejRow.status, 'harness_error', `${host} unhandled rejection: ${JSON.stringify(rejRow)}`);
  assert.match(rejRow.reason, /deliberate-unhandled-rejection/);

  // 6. Negative control: uncaught async timer throw -> harness_error.
  const timerRow = byUrl.get('/wasm/uncaught-timer.any.js');
  assert.equal(timerRow.status, 'harness_error', `${host} timer error: ${JSON.stringify(timerRow)}`);
  assert.match(timerRow.reason, /deliberate-timer-throw/);

  // 7. Negative control: timeout deadline enforced.
  const [timeoutRow] = await runViaCdp({
    host,
    serverOrigin: origin,
    cases: [makeCase('/wasm/timeout-control.any.js')],
    timeoutMs: 300,
  });
  assert.equal(timeoutRow.status, 'timeout', `${host} timeout control: ${JSON.stringify(timeoutRow)}`);
  assert.equal(timeoutRow.reason, 'timeout');

  // 8. Negative control: #95 loading policy enforced.
  await testPolicyRejection(host, origin, otherOrigin);
}

runOfflineUnitTests();

const { server: srv1, origin: origin1 } = await startFixtureServer();
const { server: srv2, origin: origin2 } = await startFixtureServer();
try {
  await runLiveHostTests('node', origin1, origin2);
  console.log('ok: Node JS-shell identity, ESM-Wasm, negative controls, and #95 policy passed');
  if (existsSync(join(ROOT, 'out/ks-serve'))) {
    await runLiveHostTests('native', origin1, origin2);
    console.log('ok: Native JS-shell identity, ESM-Wasm, negative controls, and #95 policy passed');
  }
} finally {
  srv1.close();
  srv2.close();
}
console.log('ok: all JS-shell unit and integration tests passed');
