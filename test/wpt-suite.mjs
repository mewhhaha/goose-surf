// Runs the web-platform-tests upstream Kitesurf curates, with upstream's own
// runner, and compares the result with what upstream records for itself.
//   node test/wpt-suite.mjs [--list] [--passing] [--groups] [--chromium | --chromium-experimental] [--wpt-fixtures] [--fresh-context] [path prefix or substring...]
// WPT_SRC is a web-platform-tests checkout at upstream's revision, KITESURF_SRC
// an upstream Kitesurf checkout that can import puppeteer-core and pngjs.
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { get } from 'node:https';
import { connect, createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureAuthority } from './fixture-ca.mjs';
import { HOST, NAMES, protocolOf, proxyRules, subdomainOf } from './wpt-sites.mjs';
import { SPACES, chromiumArgs } from './wpt-chromium.mjs';
import { buildIds, detectCoverage, verifySuiteManifest, writeTsv } from './manifest.mjs';

const wpt = process.env.WPT_SRC ?? join(homedir(), '.cache/kitesurf-wpt/src');
const upstream = resolve(process.env.KITESURF_SRC ?? '/tmp/ks-upstream/repo');
const manifestCheck = verifySuiteManifest('wpt', { upstream, checkout: wpt, strict: !!process.env.VERIFY_MANIFEST });
const nativeHost = process.env.KS_HOST || null;
// Optional second measurement for fixtures using WPT's alternate site.
// The native broker accepts both loopback names. Subdomains still have
// the same restrictions as in the default run.
const loopbackSites = process.env.WPT_LOOPBACK_SITES === '1';
// The third gives the native host WPT's own names, as the Node host has them,
// for fixtures that need a subdomain or a proxy. It lists each origin.
const nativeNames = process.env.WPT_NATIVE_NAMES === '1';
const wptHost = process.env.WPT_HOST ?? (loopbackSites ? 'localhost' : nativeHost && !nativeNames ? '127.0.0.1' : HOST);
if (loopbackSites && (!nativeHost || wptHost !== 'localhost'))
  throw new Error('WPT_LOOPBACK_SITES requires KS_HOST and WPT_HOST=localhost or unset');
if (nativeNames && (!nativeHost || loopbackSites || wptHost !== HOST))
  throw new Error(`WPT_NATIVE_NAMES requires KS_HOST, no WPT_LOOPBACK_SITES and WPT_HOST=${HOST} or unset`);
// The native host cannot skip certificate checks. This opt-in signs the
// loopback names with an authority made for one run and limits the host to
// the exact origins below. Without it native runs leave out every test that
// needs a certificate.
const nativeHttps = process.env.WPT_NATIVE_HTTPS === '1';
if (nativeHttps && !loopbackSites) throw new Error('WPT_NATIVE_HTTPS requires WPT_LOOPBACK_SITES=1');
const certified = nativeHttps || nativeNames;
const ports = { http: [8000, 8001], https: [8443, 8444], ws: [8002], wss: [8445], h2: [8446] };
// The PAC file that all tests of this run declare. tools/wpt-shards.py knows
// from the manifest which do. A proxy has its hosts to itself.
const proxy = process.env.WPT_PAC ? proxyRules(wpt, process.env.WPT_PAC) : null;
if (proxy && nativeHost && !nativeNames) throw new Error('WPT_PAC requires WPT_NATIVE_NAMES=1 on the native host');
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const here = name => fileURLToPath(new URL(name, import.meta.url));
const words = process.argv.slice(2).filter(a => !a.startsWith('--'));
const flag = name => process.argv.includes(name);
// Keep experimental platform checks separate. For example, Grid Lanes
// can pass a reftest in the default shell when both pages fall back to block.
const experimental = flag('--chromium-experimental');
if (experimental && flag('--chromium')) throw new Error('Choose a single Chromium configuration');
const reference = experimental || flag('--chromium');
// The comparison in the required checks keeps the setup it was recorded with. This gives
// Chromium what wptrunner does: all names, the certificate in every protocol, proxies and ports.
const fixtures = flag('--wpt-fixtures');
if (fixtures && !reference) throw new Error('--wpt-fixtures is for Chromium runs');
if (reference && proxy && !fixtures) throw new Error('Chromium runs take WPT_PAC only with --wpt-fixtures');
const switches = fixtures ? chromiumArgs(wpt, { pac: proxy?.pac, experimental }) : null;
if (reference && (nativeHost || !process.env.CHROMIUM || !process.env.RESULTS))
  throw new Error('For Chromium runs set CHROMIUM and a separate RESULTS file and unset KS_HOST');
const sample = +(process.env.SAMPLE ?? 1), lanes = +(process.env.WORKERS ?? 10);
const expectations = json(join(upstream, 'tests/wpt-expectations.json'));
const upstreamTests = json(join(upstream, 'tests/wpt-tests.json'));
const listed = new Set(upstreamTests);
// PASS is Kitesurf's default inside its selection. Extra WPT files have
// no comparison result, but still have to pass when we run them.
const theirs = t => listed.has(t) ? expectations[t]?.expected ?? 'PASS' : 'UNLISTED';
const required = t => !listed.has(t) || theirs(t) === 'PASS';
const tests = (process.env.TESTS ? json(process.env.TESTS) : upstreamTests)
  .filter(t => !words.length || words.some(w => (w.startsWith('/') ? t.startsWith(w) : t.includes(w))))
  .filter(t => !flag('--passing') || required(t))
  .filter((t, i) => i % sample === 0);
// HTTP/2 has a server of its own, which only runs for the tests that need it.
// Both hosts may use HTTP/2 there and nowhere else.
const secure = t => protocolOf(t) !== 'http';
const http2 = tests.some(t => protocolOf(t) === 'h2');
const unreachable = tests.find(t => !['http', 'https', 'h2'].includes(protocolOf(t)));
if (unreachable) throw new Error(`No host and no server here has HTTP/3, which ${unreachable} requires`);
const siteNames = nativeHost && !nativeNames ? ['localhost', '127.0.0.1'] : NAMES;
const http2Origins = http2 ? siteNames.flatMap(name => ports.h2.map(port => `https://${name}:${port}`)) : [];
const fixtureOrigins = siteNames.flatMap(name => [
  ...[...ports.http, ...ports.ws].map(port => `http://${name}:${port}`),
  ...[...ports.https, ...ports.wss].map(port => `https://${name}:${port}`)]);
if (proxy && nativeHost && !fixtureOrigins.includes(proxy.proxy)) fixtureOrigins.push(proxy.proxy);
fixtureOrigins.push(...http2Origins);
if (nativeHost && !nativeNames && tests.some(subdomainOf)) throw new Error('Tests on a subdomain require WPT_NATIVE_NAMES=1 on the native host');
const VALID_MANIFEST_TYPES = new Set(['testharness', 'reftest', 'crashtest', 'print-reftest']);
const explicitTestType = process.env.WPT_TEST_TYPE || null;
const explicitTestTypesPath = process.env.WPT_TEST_TYPES || null;
const explicitManifestPath = process.env.WPT_MANIFEST || null;
if ([explicitTestType, explicitTestTypesPath, explicitManifestPath].filter(Boolean).length > 1)
  throw new Error('Set at most one of WPT_TEST_TYPE, WPT_TEST_TYPES, or WPT_MANIFEST');
if (explicitTestType && !VALID_MANIFEST_TYPES.has(explicitTestType))
  throw new Error('Invalid WPT_TEST_TYPE: ' + explicitTestType);
function loadManifestTypeMap(manifestPath, wanted) {
  const data = json(manifestPath);
  if (data?.version !== 9 || data?.url_base !== '/')
    throw new Error('WPT_MANIFEST must be a root-relative WPT v9 manifest');
  const wantedSet = new Set(wanted);
  const found = Object.create(null);
  function walk(kind, node, prefix) {
    if (Array.isArray(node)) {
      for (const variant of node.slice(1)) {
        const url = variant && variant[0] ? '/' + variant[0] : prefix;
        if (!wantedSet.has(url)) continue;
        if (url in found) throw new Error('WPT_MANIFEST ambiguous test URL: ' + url);
        found[url] = kind;
      }
      return;
    }
    for (const [name, child] of Object.entries(node)) walk(kind, child, prefix + '/' + name);
  }
  for (const [kind, tree] of Object.entries(data.items ?? {})) {
    if (kind === 'support') continue;
    walk(kind, tree, '');
  }
  for (const url of wantedSet) {
    if (!(url in found)) throw new Error('WPT_MANIFEST missing test URL: ' + url);
    if (!VALID_MANIFEST_TYPES.has(found[url]))
      throw new Error('WPT_MANIFEST unsupported test type for ' + url + ': ' + found[url]);
  }
  return found;
}
let explicitTestTypes = null;
if (explicitTestTypesPath) {
  const raw = json(explicitTestTypesPath);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new Error('WPT_TEST_TYPES must be a JSON object mapping URL to manifest type');
  explicitTestTypes = Object.create(null);
  for (const url of tests) {
    const kind = raw[url];
    if (!VALID_MANIFEST_TYPES.has(kind))
      throw new Error('WPT_TEST_TYPES missing or invalid manifest type for ' + url + ': ' + kind);
    explicitTestTypes[url] = kind;
  }
} else if (explicitManifestPath) {
  explicitTestTypes = loadManifestTypeMap(explicitManifestPath, tests);
}
// The order spreads slow neighbours over the lanes and is the same every time.
const spread = tests.map((t, i) => [(i * 7919) % 10007, t]).sort((a, b) => a[0] - b[0]).map(p => p[1]);
const out = mkdtempSync(join(tmpdir(), 'ks-wpt-'));
// Apply navigation and accessibility support to a private runner copy. Keep
// the checkout untouched and fail loudly if the patch no longer applies.
const runner = join(out, 'wpt-exec.mjs');
copyFileSync(join(upstream, 'scripts/wpt-exec.mjs'), runner);
copyFileSync(join(upstream, 'scripts/wpt-testdriver.mjs'), join(out, 'wpt-testdriver.mjs'));
for (const name of ['wpt-shared.mjs', 'wpt-ref-cache.mjs'])
  symlinkSync(join(upstream, 'scripts', name), join(out, name));
symlinkSync(here('wpt-transport.mjs'), join(out, 'wpt-transport.mjs'));
symlinkSync(join(upstream, 'node_modules'), join(out, 'node_modules'));
execFileSync('git', ['apply', '--no-index', here('wpt-exec.patch'), here('wpt-testdriver.patch')], { cwd: out });
if (flag('--fresh-context'))
  execFileSync('git', ['apply', '--no-index', here('wpt-fresh-context.patch')], { cwd: out });

// Keep first-attempt evidence when the local font IDL page registers no tests.
// This function is copied into the temporary executor, never into the page.
function observeFontScripts(page, url) {
  const scripts = new Map(['testharness', 'testharnessreport', 'WebIDLParser', 'idlharness']
    .map(name => [new URL('/resources/' + name + '.js', url).href, name]));
  // Later events refer to the request's array index, including duplicate loads.
  const events = [], requests = new WeakMap();
  function record(...fields) {
    if (events.length < 24) events.push(fields);
    else if (events.length === 24) events.push(['truncated']);
  }
  const listeners = {
    request(req) {
      const name = scripts.get(req.url());
      if (!name || events.length > 24) return;
      requests.set(req, events.length);
      record('request', name);
    },
    response(res) {
      const req = res.request();
      if (requests.has(req)) record('response', requests.get(req), res.status());
    },
    requestfinished(req) { if (requests.has(req)) record('finished', requests.get(req)); },
    requestfailed(req) { if (requests.has(req)) record('failed', requests.get(req)); },
    pageerror(error) {
      try { if (page.url() !== url) return; } catch { return; }
      const kind = ['ReferenceError', 'SyntaxError', 'TypeError'].includes(error?.name) ? error.name : 'Error';
      const missing = /^(?:ReferenceError: )?idl_test is not defined$/.test(error?.message);
      record('pageerror', kind, missing ? 'idl_test is not defined' : 'other');
    },
  };
  for (const [event, fn] of Object.entries(listeners)) page.on(event, fn);
  function stop() {
    for (const [event, fn] of Object.entries(listeners)) page.off(event, fn);
  }
  return { events, stop };
}

const fontIdl = '/css/css-font-loading/idlharness.https.html';
if (manifestCheck.ok && process.env.ONCE === '1' && !reference && !nativeHost &&
    !flag('--fresh-context') && wptHost === 'web-platform.test' && tests.includes(fontIdl)) {
  const source = readFileSync(runner, 'utf8');
  const start = 'inFlight.set(laneTag, { testPath, idx, startedAt: t0, engine });';
  const stop = 'inFlight.delete(laneTag);';
  const row = '\n        subtests: r.subtests,';
  if ([start, stop, row].some(anchor => source.split(anchor).length !== 2))
    console.warn('Skipping font script diagnostics for an unexpected WPT runner');
  else writeFileSync(runner, source
    .replace(start, () => start + `\n      const trace = testPath === ${JSON.stringify(fontIdl)}
        ? (${observeFontScripts})(page, WPT_BASE + testPath) : null;`)
    .replace(stop, '$&\n        trace?.stop();')
    .replace(row, `$&
        ...(trace && !r.subtests.length && !Object.values(r.counts ?? {}).some(Boolean)
          ? { fontScripts: trace.events } : {}),`));
}
if (reference) {
  // Keep the upstream liveness probe, using Chromium's discovery endpoint.
  const source = readFileSync(runner, 'utf8');
  const probe = '"/health"),';
  if (source.split(probe).length !== 2) throw new Error('Unexpected WPT health probe');
  writeFileSync(runner, source.replace(probe, '"/json/version"),'));
}
// Every result is measured, so what upstream fails must not shorten a test.
writeFileSync(join(out, 'expectations.json'), '{}');

// Two runs can see the same server on port 8000. If the owner exits
// first, the other run silently loses its fixtures. An abstract socket
// shares the ports' network namespace and disappears on process exit.
async function reserveServer() {
  if (process.platform !== 'linux') return;
  let waiting = false;
  for (;;) {
    const lock = createServer(socket => socket.destroy());
    try {
      lock.listen('\0goose-surf-wpt-8000');
      await once(lock, 'listening');
      return lock;
    } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error;
      if (!waiting) console.error('Waiting for another Goose Surf WPT run to release port 8000');
      waiting = true;
      await delay(250);
    }
  }
}
const authorityPath = join(out, 'ca.pem');
let authority;
// Create the authority key in memory and give the WPT server only its own key.
function certify() {
  authority = fixtureAuthority();
  const { cert, key } = authority.issue(nativeNames ? { dns: NAMES, ips: [] } : { dns: ['localhost'], ips: ['127.0.0.1'] });
  const paths = { host_key_path: join(out, 'server.key'), host_cert_path: join(out, 'server.pem'), ca_cert_path: authorityPath };
  writeFileSync(authorityPath, authority.pem);
  writeFileSync(paths.host_cert_path, cert);
  writeFileSync(paths.host_key_path, key, { mode: 0o600 });
  return { ssl: { type: 'pregenerated', pregenerated: paths } };
}
const testId = r => r.testPath ?? r.test ?? r.path;
const rows = [];
async function batch(protocol, base, list, concurrency) {
  if (!list.length) return;
  // A long HTTP run can exhaust a host. Start the HTTPS batch with
  // fresh processes and a separate output file, even after a failure.
  const report = join(out, protocol+'-report.json');
  const selection = join(out, protocol+'-tests.json');
  writeFileSync(selection, JSON.stringify(list));
  const typeArgs = [];
  if (explicitTestType) {
    typeArgs.push('--test-type', explicitTestType);
  } else if (explicitTestTypes) {
    const batchTypes = Object.create(null);
    for (const url of list) batchTypes[url] = explicitTestTypes[url];
    const typesFile = join(out, protocol + '-types.json');
    writeFileSync(typesFile, JSON.stringify(batchTypes));
    typeArgs.push('--test-types', typesFile);
  }
  // Fresh hosts for each batch: nothing of a proxy or an authority outlives it,
  // and none comes in from outside.
  const { KS_FIXTURE_ORIGINS, KS_FIXTURE_CA, KS_FIXTURE_H2, KS_FIXTURE_PROXY, ...env } = process.env;
  const trust = nativeNames || (nativeHttps && protocol !== 'http')
    ? { KS_FIXTURE_CA: authorityPath, KS_FIXTURE_ORIGINS: fixtureOrigins.join(',') } : {};
  if (protocol === 'h2') trust.KS_FIXTURE_H2 = http2Origins.join(',');
  if (proxy) trust.KS_FIXTURE_PROXY = proxy.rules.join(',');
  const hosts = [], browsers = [], endpoints = [];
  try {
    for (let i = 0; i < Math.min(concurrency, list.length); i++) {
      if (reference) {
        const puppeteer = createRequire(runner)('puppeteer-core');
        const browser = await puppeteer.launch(fixtures ? { executablePath: process.env.CHROMIUM, ignoreDefaultArgs: true, args: switches } : {
          executablePath: process.env.CHROMIUM, headless: 'shell',
          acceptInsecureCerts: protocol !== 'http',
          args: [...(experimental ? ['--enable-experimental-web-platform-features'] : []),
            '--host-resolver-rules=MAP *.web-platform.test 127.0.0.1, MAP web-platform.test 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'],
        });
        browsers.push(browser);
        endpoints.push('--ws', browser.wsEndpoint());
        continue;
      }
      const cmd = nativeHost || process.execPath;
      const hostArgs = nativeHost ? ['--port', '0'] : ['--import', here('./wpt-hosts.mjs'), ...(proxy ? ['--import', here('./wpt-proxy.mjs')] : []),
        here('../host/ks-serve.mjs'), '--port', '0'];
      const host = spawn(cmd, hostArgs, {
        stdio: ['ignore', 'pipe', flag('--verbose') ? 'inherit' : 'ignore'],
        env: { ...env, KS_TOUCH: '1', NODE_TLS_REJECT_UNAUTHORIZED: '0', NODE_NO_WARNINGS: '1', ...trust },
      });
      hosts.push(host);
      const [line] = await Promise.race([
        once(host.stdout, 'data'),
        once(host, 'exit').then(([code, signal]) => { throw new Error('WPT host exited during startup: '+(signal ?? code)); }),
      ]);
      endpoints.push('--ws', /ws:\S+/.exec(String(line))[0]);
    }
    const run = spawn(process.execPath, ['--import', here('./wpt-hosts.mjs'), runner,
      ...endpoints, '--base', base, '-j', String(hosts.length + browsers.length), '--tests-file', selection,
      ...typeArgs,
      '--expectations', join(out, 'expectations.json'), '--json-out', report, '--timeout', process.env.TIMEOUT ?? '12000',
      ...(process.env.ONCE ? ['--no-rerun-crashes'] : []),
      ...(process.env.SAVE_DIFF ? ['--save-diff', process.env.SAVE_DIFF] : [])], {
        stdio: ['ignore', flag('--verbose') ? 'inherit' : 'ignore', 'inherit'],
        env: { ...process.env, NODE_TLS_REJECT_UNAUTHORIZED: '0', NODE_NO_WARNINGS: '1' },
      });
    const [code, signal] = await once(run, 'exit');
    // Upstream also exits 1 on test failures. Validate the report itself.
    if (signal || code > 1) throw new Error(protocol+' WPT runner exited: '+(signal ?? code));
    const raw = json(report);
    const results = Array.isArray(raw) ? raw : raw.results;
    const pending = new Set(list);
    for (const result of results) {
      if (!pending.delete(testId(result))) throw new Error('Duplicate or unrelated WPT result: '+testId(result));
    }
    if (pending.size) throw new Error('Incomplete '+protocol+' WPT report, missing '+pending.size+' tests including '+pending.values().next().value);
    rows.push(...results);
  } finally {
    for (const host of hosts) host.kill();
    await Promise.all(browsers.map(browser => browser.close()));
  }
}

async function runProtocol(protocol) {
  const list = spread.filter(test => protocolOf(test) === protocol);
  const at = name => `${protocol === 'http' ? 'http' : 'https'}://${name}:${ports[protocol][0]}`;
  await runBase(protocol, at('www.' + wptHost), list.filter(subdomainOf));
  await runBase(protocol, at(wptHost), list.filter(test => !subdomainOf(test)));
}
// Dedicated worker tests run two engines at once. On small CI runners,
// let the page drain worker messages without competing with other tests.
async function runBase(protocol, base, list) {
  if (!flag('--serial-workers')) return batch(protocol, base, list, lanes);
  const worker = path => path.includes('.worker.');
  await batch(protocol, base, list.filter(worker), 1);
  await batch(protocol, base, list.filter(path => !worker(path)), lanes);
}

const lock = await reserveServer();
let server;
try {
  const up = () => fetch('http://127.0.0.1:8000/resources/testharness.js').then(r => r.ok, () => false);
  const secureUp = () => new Promise(done => get({
    host: '127.0.0.1', servername: wptHost, port: ports.https[0], path: '/resources/testharness.js', ca: authority.pem, agent: false,
  }, res => { res.resume(); done(res.statusCode === 200); }).on('error', () => done(false)));
  const open = port => new Promise(done => {
    const socket = connect(port, '127.0.0.1', () => { socket.destroy(); done(true); }).on('error', () => done(false));
  });
  const running = await up();
  if (running && (loopbackSites || nativeNames)) throw new Error('This run needs its own WPT server on port 8000');
  if (!running) {
    const sites = loopbackSites ? { browser_host: wptHost, alternate_hosts: { alt: '127.0.0.1' } } : {};
    writeFileSync(join(out, 'config.json'), JSON.stringify({ ...sites, ...(certified ? certify() : {}), check_subdomains: false, server_host: '127.0.0.1', bind_address: true, ports: { ...ports, ...(fixtures ? SPACES : {}) } }));
    server = spawn('python3', ['wpt', 'serve', '--config', join(out, 'config.json'), ...(http2 ? [] : ['--no-h2'])], { cwd: wpt, stdio: 'ignore', detached: true });
    for (let i = 0; i < 300 && !(await up()); i++) await delay(200);
    if (certified) {
      for (let i = 0; i < 300 && !(await secureUp()); i++) await delay(200);
      if (!(await secureUp())) throw new Error('WPT server did not start with the fixture certificate');
    }
  }
  if (http2) {
    for (let i = 0; i < 300 && !(await open(ports.h2[0])); i++) await delay(200);
    if (!(await open(ports.h2[0]))) throw new Error('No WPT server for HTTP/2 on port ' + ports.h2[0]);
  }
  await runProtocol('http');
  if (!nativeHost || certified) for (const protocol of ['https', 'h2']) await runProtocol(protocol);
} finally {
  try {
    if (server && server.exitCode === null && server.signalCode === null) {
      process.kill(-server.pid);
      await once(server, 'exit');
    }
  } finally {
    lock?.close();
  }
}

const results = {}, groups = {};
const actualCounts = {}, seenIds = [];
let both = 0, missing = [], extra = 0, neither = 0, lostContext = 0, retryCount = 0;
let unlisted = 0, unlistedPass = 0;
for (const r of rows) {
  const id = testId(r);
  seenIds.push(id);
  const failed = (r.subtests ?? []).filter(s => s.status !== 'PASS');
  const reason = r.reason ?? r.harness?.message ?? null;
  if (reason && /context|destroyed|target closed|detached/i.test(String(reason))) lostContext++;
  if (r.retried || r.attempts > 1) retryCount++;
  actualCounts[r.actual] = (actualCounts[r.actual] ?? 0) + 1;
  results[id] = { actual: r.actual, theirs: theirs(id), reason, pass: (r.subtests ?? []).length - failed.length, failed: failed.map(s => [s.name, s.status, s.message]) };
  if (r.reftest) results[id].reftest = r.reftest;
  if (r.transport) results[id].transport = r.transport;
  if (r.counts && Object.keys(r.counts).length) results[id].counts = r.counts;
  if (id === fontIdl && r.fontScripts) results[id].fontScripts = r.fontScripts;
  const g = (groups[id.split('/').slice(1, id.startsWith('/css/') || id.startsWith('/html/') || id.startsWith('/dom/') ? 3 : 2).join('/')] ??= [0, 0]);
  if (required(id)) {
    g[1]++;
    if (!listed.has(id)) unlisted++;
    if (r.actual === 'PASS') {
      g[0]++;
      if (listed.has(id)) both++;
      else unlistedPass++;
    } else missing.push(id);
  } else r.actual === 'PASS' ? extra++ : neither++;
}
const upstreamMisses = missing.length - (unlisted - unlistedPass);
const skippedHttps = nativeHost && !certified ? spread.filter(secure) : [];
const expectedRan = skippedHttps.length ? spread.filter(t => !secure(t)) : spread;
const coverage = detectCoverage(expectedRan, seenIds);
missing.sort();
if (flag('--list') || words.length) for (const id of missing) {
  const r = results[id];
  console.log(`MISSING ${id} ${r.actual}${r.reason ? ' ' + String(r.reason).slice(0, 200) : ''}`);
  for (const f of r.failed.slice(0, words.length ? 8 : 2)) console.log(`        ${f[1]} ${f[0].slice(0, 100)}: ${String(f[2]).slice(0, 200)}`);
}
if (flag('--groups')) for (const [g, [a, b]] of Object.entries(groups).sort((x, y) => (y[1][1] - y[1][0]) - (x[1][1] - x[1][0]))) if (b > a) console.log(`${String(b - a).padStart(6)} missing of ${String(b).padStart(5)}  ${g}`);
writeFileSync(process.env.RESULTS ?? '/tmp/ks-wpt-results.json', JSON.stringify(results, null, 1));
if (process.env.TSV) {
  const tsvRows = Object.entries(results).filter(([, r]) => r.actual !== 'PASS').sort(([a], [b]) => (a < b ? -1 : 1)).map(([id, r]) => [id, r.actual, r.theirs]);
  writeTsv(process.env.TSV, ['path', 'first', 'kitesurfExpected'], tsvRows);
}
if (process.env.SUMMARY) {
  writeFileSync(process.env.SUMMARY, JSON.stringify({
    suite: 'wpt',
    build: reference ? { ...(experimental && {experimentalWebPlatformFeatures:true}), chromium: execFileSync(process.env.CHROMIUM, ['--version'], {encoding:'utf8'}).trim() } : buildIds({ hostPath: nativeHost }),
    manifest: manifestCheck,
    workers: lanes,
    ...(flag('--serial-workers') && { serialWorkers: true }),
    ...(fixtures ? { chromiumArgs: switches } : {}),
    timeoutMs: Number(process.env.TIMEOUT ?? 12000),
    once: Boolean(process.env.ONCE),
    freshContext: flag('--fresh-context'),
    ...(explicitTestType ? { testType: explicitTestType } : {}),
    wptHost,
    ...(loopbackSites ? { alternateHost: '127.0.0.1' } : {}),
    ...(nativeNames || (nativeHttps && spread.some(secure)) ? { fixtureOrigins } : {}),
    ...(http2Origins.length && (!nativeHost || certified) ? { http2Origins } : {}),
    ...(proxy ? { proxy } : {}),
    ...(nativeHost ? {
      nativeLimitations: {
        skippedHttpsCount: skippedHttps.length,
        unavailableRouting: [...(nativeNames ? [] : ['wpt-hosts.mjs DNS override for *.web-platform.test']), 'self-signed HTTPS bypass'],
        loadingPolicyPreserved: true,
      },
    } : {}),
    total: Object.keys(results).length,
    actual: actualCounts,
    lostContext,
    retries: retryCount,
    unlisted,
    unlistedPass,
    upstreamPass: both + upstreamMisses,
    bothPass: both,
    remainingUpstreamPasses: upstreamMisses,
    additionalPasses: extra,
    neither,
    coverage,
  }, null, 2) + '\n');
}
if (rows.length > unlisted) {
  console.log(`Matched ${both}/${both + upstreamMisses} expected Kitesurf passes. Of the other listed tests, ${extra} passed and ${neither} did not.`);
}
if (unlisted) console.log(`${unlistedPass}/${unlisted} passed outside Kitesurf's selection.`);
const browser = experimental ? 'Chromium (experimental features)' : reference ? 'Chromium' : nativeHost ? 'Goose Surf (native)' : 'Goose Surf (Node)';
console.log(`${browser} passed ${actualCounts.PASS ?? 0}/${rows.length} WPT files against their assertions or reference pages.`);
process.exit(missing.length || !coverage.ok ? 1 : 0);
