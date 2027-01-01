// Live dual-host browser regression test for Issue #478:
// authoritative manifest-type routing (testharness vs crashtest vs reftest vs print-reftest),
// print-media crashtest execution (matchMedia('print') + Page.printToPDF),
// and genuine crash completion vs hung test-wait / reftest-wait timeouts and HTTP errors,
// and for #485 what test/wpt-transport.mjs records of each page.
//   KITESURF_SRC=... KS_HOST= node test/wpt-manifest-routing.mjs
//   KITESURF_SRC=... KS_HOST=out/ks-serve node test/wpt-manifest-routing.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { WebSocketConnection } from '../host/websocket.mjs';
import { ROOT } from './manifest.mjs';

const upstream = resolve(process.env.KITESURF_SRC ?? '/tmp/ks-upstream/repo');
const nativeHost = process.env.KS_HOST || null;

// Minimal faithful subset of testharness.js for offline live browser checks.
const MINI_TESTHARNESS = `(() => {
  const tests = [];
  const callbacks = [];
  let finished = false, explicit = false;
  function finish() {
    if (finished) return;
    finished = true;
    const harness = { status: window.harnessError || 0, message: null };
    for (const cb of callbacks) cb(tests, harness);
  }
  globalThis.add_completion_callback = (cb) => { callbacks.push(cb); if (finished) cb(tests, { status: window.harnessError || 0, message: null }); };
  globalThis.setup = options => { explicit = !!options.explicit_done; };
  globalThis.test = (fn, name) => {
    try { fn(); tests.push({ name, status: 0, message: null }); }
    catch (e) { tests.push({ name, status: 1, message: String(e?.message ?? e) }); }
  };
  globalThis.done = finish;
  addEventListener('load', () => queueMicrotask(() => explicit || finish()), { once: true });
})();`;

let printBeaconHits = 0;

const fixtures = {
  '/resources/testharness.js': { type: 'text/javascript', body: MINI_TESTHARNESS },
  '/resources/testharnessreport.js': { type: 'text/javascript', body: '' },
  '/blank.html': {
    type: 'text/html',
    body: '<!doctype html><style>html,body{margin:0;background:white}</style>',
  },
  // 1. Testharness under /crashtests/ with a failing assertion: MUST run testharness and report FAIL!
  '/IndexedDB/crashtests/fail-check.any.html': {
    type: 'text/html',
    body: `<!doctype html><script src="/resources/testharness.js"></script><script src="/resources/testharnessreport.js"></script>
      <script>
        test(() => {}, 'passing subtest');
        test(() => { throw new Error('intentional failure'); }, 'failing subtest');
      </script>`,
  },
  // 2. Testharness with -crash.window.html filename: MUST run testharness and collect real subtest PASS!
  '/streams/readable-streams/cross-realm-crash.window.html': {
    type: 'text/html',
    body: `<!doctype html><script src="/resources/testharness.js"></script><script src="/resources/testharnessreport.js"></script>
      <script>test(() => { if (1 + 1 !== 2) throw new Error('math'); }, 'real assertion');</script>`,
  },
  '/empty-crash.html': {
    type: 'text/html',
    body: '<!doctype html><script src="/resources/testharness.js"></script>',
  },
  '/error-crash.html': {
    type: 'text/html',
    body: `<!doctype html><script src="/resources/testharness.js"></script>
      <script>window.harnessError = 1; test(() => {}, 'passed before harness error');</script>`,
  },
  '/server-error.html': { status: 503, type: 'text/html', body: 'unavailable' },
  '/no-suffix.html': {
    type: 'text/html',
    body: `<!doctype html><html class="reftest-wait"><script>
      document.documentElement.addEventListener('TestRendered', () => {
        document.documentElement.classList.remove('reftest-wait');
      });
    </script></html>`,
  },
  // Each way to run a script elsewhere, and a socket.
  '/workers/every-kind.html': {
    type: 'text/html',
    body: `<!doctype html><script src="/resources/testharness.js"></script><script src="/resources/testharnessreport.js"></script>
      <script>setup({ explicit_done: true });</script>
      <script type="module">
        const heard = new Promise(done => { const w = new Worker('/worker.js?a=1'); w.onmessage = done; });
        const inline = new Promise(done => { const w = new Worker(URL.createObjectURL(new Blob(['postMessage(1)']))); w.onmessage = done; });
        const shared = new Promise(done => { const w = new SharedWorker('/worker.js?a=2'); w.port.onmessage = done; });
        const socket = new Promise(done => { const s = new WebSocket(location.origin.replace('http', 'ws') + '/socket'); s.onopen = done; });
        await navigator.serviceWorker.register('/worker.js?a=3');
        await Promise.all([heard, inline, shared, socket, navigator.serviceWorker.ready]);
        test(() => {}, 'all started');
        done();
      </script>`,
  },
  '/worker.js': {
    type: 'text/javascript',
    body: "self.onconnect = e => e.ports[0].postMessage(1); if (typeof DedicatedWorkerGlobalScope !== 'undefined') postMessage(1);",
  },
  // 3. Non-HTML SVG and XML crashtests (previously misclassified as testharness and timed out!).
  '/svg/animations/animated-classname-crash.svg': {
    type: 'image/svg+xml',
    body: `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="green"/></svg>`,
  },
  '/xml/xslt/simple-crash.xml': {
    type: 'application/xml',
    body: `<?xml version="1.0" encoding="UTF-8"?><root><child/></root>`,
  },
  // 4. Crashtest with test-wait cleared on TestRendered -> genuine PASS!
  '/crashtests/test-wait-rendered.html': {
    type: 'text/html',
    body: `<!doctype html><html class="test-wait"><script>
      document.documentElement.addEventListener('TestRendered', () => {
        document.documentElement.classList.remove('test-wait');
      });
    </script><body>ok</body></html>`,
  },
  // 5. Negative controls: hung test-wait and hung reftest-wait -> MUST report TIMEOUT (never PASS)!
  '/crashtests/hung-test-wait.html': {
    type: 'text/html',
    body: `<!doctype html><html class="test-wait"><body>never clears</body></html>`,
  },
  '/crashtests/hung-reftest-wait.html': {
    type: 'text/html',
    body: `<!doctype html><html class="reftest-wait"><body>never clears</body></html>`,
  },
  // 6. Print-media crashtest with matchMedia('print') change listener -> MUST transition print media & printToPDF!
  '/css/css-page/crashtests/match-media-print.html': {
    type: 'text/html',
    body: `<!doctype html><style>@page { size: 500px; margin: 0; }</style>
      <div id="box" style="height:2000px"></div>
      <script>
        window.matchMedia('print').addEventListener('change', (e) => {
          if (e.matches) {
            document.getElementById('box').style.height = '100px';
            fetch('/print-beacon').catch(() => {});
          }
        });
      </script>`,
  },
  // 7. Print-media crashtest that removes document.documentElement -> MUST still settle & print cleanly!
  '/css/css-page/crashtests/root-remove-print.html': {
    type: 'text/html',
    body: `<!doctype html>Nothing here.<script>document.documentElement.remove();</script>`,
  },
  // 8. Screen reftest inside /css/printing/: hides content ONLY in @media print.
  //    MUST run with screen media ("") so it mismatches /blank.html and PASSES!
  '/css/printing/screen-only-orientation.html': {
    type: 'text/html',
    body: `<!doctype html><link rel="mismatch" href="/blank.html">
      <style>html,body{margin:0;background:white}.box{width:80px;height:80px;background:green}@media print{.box{display:none}}</style>
      <div class="box"></div>`,
  },
  // 9. Explicit print-reftest: hides content ONLY in @media screen.
  //    MUST run with print media ("print") so it mismatches /blank.html and PASSES!
  '/css/print/print-only-check-print.html': {
    type: 'text/html',
    body: `<!doctype html><link rel="mismatch" href="/blank.html">
      <style>html,body{margin:0;background:white}.box{width:80px;height:80px;background:green}@media screen{.box{display:none}}</style>
      <div class="box"></div>`,
  },
};

const testTypeMap = {
  '/workers/every-kind.html': 'testharness',
  '/IndexedDB/crashtests/fail-check.any.html': 'testharness',
  '/streams/readable-streams/cross-realm-crash.window.html': 'testharness',
  '/svg/animations/animated-classname-crash.svg': 'crashtest',
  '/xml/xslt/simple-crash.xml': 'crashtest',
  '/crashtests/test-wait-rendered.html': 'crashtest',
  '/crashtests/hung-test-wait.html': 'crashtest',
  '/crashtests/hung-reftest-wait.html': 'crashtest',
  '/crashtests/missing-404.html': 'crashtest',
  '/css/css-page/crashtests/match-media-print.html': 'crashtest',
  '/css/css-page/crashtests/root-remove-print.html': 'crashtest',
  '/css/print/print-only-check-print.html': 'print-reftest',
  '/css/printing/screen-only-orientation.html': 'reftest',
  '/empty-crash.html': 'testharness',
  '/error-crash.html': 'testharness',
  '/server-error.html': 'crashtest',
  '/no-suffix.html': 'crashtest',
};
const tests = Object.keys(testTypeMap);

const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://127.0.0.1').pathname;
  if (path === '/print-beacon') {
    printBeaconHits++;
    res.writeHead(204).end();
    return;
  }
  const entry = fixtures[path];
  if (!entry) {
    res.writeHead(404, { 'Content-Type': 'text/html' }).end('<h1>404</h1>');
    return;
  }
  res.writeHead(entry.status ?? 200, { 'Content-Type': entry.type }).end(entry.body);
});
server.on('upgrade', (req, socket, head) => new WebSocketConnection(req, socket, head));
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}`;

const work = mkdtempSync(join(tmpdir(), 'ks-manifest-routing-'));
let host;
try {
  const runner = join(work, 'wpt-exec.mjs');
  copyFileSync(join(upstream, 'scripts', 'wpt-exec.mjs'), runner);
  copyFileSync(join(upstream, 'scripts', 'wpt-testdriver.mjs'), join(work, 'wpt-testdriver.mjs'));
  for (const name of ['wpt-shared.mjs', 'wpt-ref-cache.mjs']) {
    symlinkSync(join(upstream, 'scripts', name), join(work, name));
  }
  symlinkSync(join(ROOT, 'test/wpt-transport.mjs'), join(work, 'wpt-transport.mjs'));
  symlinkSync(join(upstream, 'node_modules'), join(work, 'node_modules'));
  execFileSync('git', ['apply', '--no-index', join(ROOT, 'test/wpt-exec.patch'), join(ROOT, 'test/wpt-testdriver.patch')], { cwd: work });

  const testsFile = join(work, 'tests.json');
  const typesFile = join(work, 'types.json');
  const expectationsFile = join(work, 'expectations.json');
  const reportFile = join(work, 'report.json');
  writeFileSync(testsFile, JSON.stringify(tests));
  writeFileSync(typesFile, JSON.stringify(testTypeMap));
  writeFileSync(expectationsFile, '{}');

  const cmd = nativeHost || process.execPath;
  const hostArgs = nativeHost ? ['--port', '0'] : [join(ROOT, 'host/ks-serve.mjs'), '--port', '0'];
  host = spawn(cmd, hostArgs, { stdio: ['ignore', 'pipe', 'inherit'] });
  const [line] = await Promise.race([
    once(host.stdout, 'data'),
    once(host, 'exit').then(([code, sig]) => { throw new Error(`Host exited early: ${sig ?? code}`); }),
  ]);
  const ws = /ws:\S+/.exec(String(line))[0];

  const run = spawn(process.execPath, [
    runner, '--ws', ws, '--base', base, '-j', '1',
    '--tests-file', testsFile, '--test-types', typesFile,
    '--expectations', expectationsFile, '--json-out', reportFile,
    '--timeout', '2500', '--no-rerun-crashes',
  ], { stdio: ['ignore', 'ignore', 'inherit'] });
  const [code, sig] = await once(run, 'exit');
  assert(!sig && code <= 1, `Unexpected runner exit: ${sig ?? code}`);

  const raw = JSON.parse(readFileSync(reportFile, 'utf8'));
  const byTest = Object.fromEntries(raw.results.map(r => [r.test, r]));
  assert.equal(raw.results.length, tests.length);

  // 1. Testharness under /crashtests/ collected real subtest results (1 pass, 1 fail -> FAIL).
  assert.equal(byTest['/IndexedDB/crashtests/fail-check.any.html'].actual, 'FAIL');
  assert.equal(byTest['/IndexedDB/crashtests/fail-check.any.html'].manifestType, 'testharness');
  assert.equal(byTest['/IndexedDB/crashtests/fail-check.any.html'].subtests.length, 2);

  // 2. Testharness with -crash.window.html collected real subtest PASS.
  assert.equal(byTest['/streams/readable-streams/cross-realm-crash.window.html'].actual, 'PASS');
  assert.equal(byTest['/streams/readable-streams/cross-realm-crash.window.html'].manifestType, 'testharness');
  assert.equal(byTest['/streams/readable-streams/cross-realm-crash.window.html'].subtests.length, 1);

  // 3. Non-HTML SVG and XML crashtests genuinely completed as crashtests.
  for (const u of ['/svg/animations/animated-classname-crash.svg', '/xml/xslt/simple-crash.xml']) {
    assert.equal(byTest[u].actual, 'PASS', u);
    assert.equal(byTest[u].source, 'crashtest', u);
    assert.equal(byTest[u].manifestType, 'crashtest', u);
    assert.match(byTest[u].reason, /^crashtest: loaded without crashing$/, u);
  }

  // 4. Crashtest with TestRendered-cleared test-wait -> PASS.
  assert.equal(byTest['/crashtests/test-wait-rendered.html'].actual, 'PASS');
  assert.equal(byTest['/crashtests/test-wait-rendered.html'].source, 'crashtest');

  // 5. Hung test-wait and hung reftest-wait -> TIMEOUT (NEVER PASS!).
  assert.equal(byTest['/crashtests/hung-test-wait.html'].actual, 'TIMEOUT');
  assert.match(byTest['/crashtests/hung-test-wait.html'].reason, /test-wait never cleared/);
  assert.equal(byTest['/crashtests/hung-reftest-wait.html'].actual, 'TIMEOUT');
  assert.match(byTest['/crashtests/hung-reftest-wait.html'].reason, /reftest-wait never cleared/);

  // 6. Missing HTTP 404 crashtest -> ERROR (NEVER PASS!).
  assert.equal(byTest['/crashtests/missing-404.html'].actual, 'ERROR');
  assert.match(byTest['/crashtests/missing-404.html'].reason, /HTTP 404/);

  // 7. Print-media crashtests genuinely triggered matchMedia('print') & Page.printToPDF!
  for (const u of ['/css/css-page/crashtests/match-media-print.html', '/css/css-page/crashtests/root-remove-print.html']) {
    assert.equal(byTest[u].actual, 'PASS', u);
    assert.equal(byTest[u].source, 'crashtest', u);
    assert.match(byTest[u].reason, /^crashtest: loaded and printed without crashing$/, u);
  }
  assert(printBeaconHits >= 1, 'Expected matchMedia("print") change listener to fire during print crashtest');

  // 8. Screen reftest under /css/printing/ used screen media ("") and passed.
  assert.equal(byTest['/css/printing/screen-only-orientation.html'].actual, 'PASS');
  assert.equal(byTest['/css/printing/screen-only-orientation.html'].manifestType, 'reftest');
  assert.equal(byTest['/css/printing/screen-only-orientation.html'].reftest.media, '');

  // 9. Explicit print-reftest used print media ("print") and passed.
  assert.equal(byTest['/css/print/print-only-check-print.html'].actual, 'PASS');
  assert.equal(byTest['/css/print/print-only-check-print.html'].manifestType, 'print-reftest');
  assert.equal(byTest['/css/print/print-only-check-print.html'].reftest.media, 'print');

  assert.equal(byTest['/empty-crash.html'].actual, 'ERROR');
  assert.equal(byTest['/error-crash.html'].actual, 'ERROR');
  assert.equal(byTest['/server-error.html'].actual, 'ERROR');
  assert.match(byTest['/server-error.html'].reason, /HTTP 503/);
  assert.equal(byTest['/no-suffix.html'].actual, 'PASS');

  // 10. Every row tells what its page came by and what it started.
  for (const r of raw.results) assert.deepEqual(r.transport.document, { origin: base, protocol: 'http/1.1' }, r.test);
  const { actual, transport } = byTest['/workers/every-kind.html'];
  assert.equal(actual, 'PASS');
  assert.deepEqual(transport.workers.sort(), [['service_worker', base + '/worker.js?a=3'], ['shared_worker', base + '/worker.js?a=2'],
    ['worker', 'blob:'], ['worker', base + '/worker.js?a=1']]);
  assert.deepEqual(transport.sockets, [[base.replace('http', 'ws'), 101]]);
  assert.deepEqual(byTest['/no-suffix.html'].transport, { document: transport.document, workers: [], sockets: [] });

  const label = nativeHost ? 'native' : 'Node';
  console.log(`WPT manifest-type routing live browser checks passed (${tests.length}/${tests.length}) on ${label}`);
} finally {
  host?.kill();
  server.close();
  rmSync(work, { recursive: true, force: true });
}
