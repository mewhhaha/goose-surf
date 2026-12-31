// Pinned WPT JavaScript-shell (.any.js) inventory, runner, and offline auditor.
// Executes all 80 pinned JS-shell variants in Goose Surf's standalone JS-shell mode
// (no Window, DOM, or WorkerGlobalScope wrapper) on Node and native hosts.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { buildIds, loadManifest, ROOT } from '../test/manifest.mjs';

export const EXPECTED_SHELL_IDENTITY = Object.freeze({
  environment: 'jsshell',
  hasWindow: false,
  hasDocument: false,
  hasWindowCtor: false,
  hasDocumentCtor: false,
  hasWorkerGlobalScope: false,
  hasDedicatedWorkerGlobalScope: false,
  hasSharedWorkerGlobalScope: false,
  hasServiceWorkerGlobalScope: false,
  hasNavigator: false,
  hasLocation: false,
  hasFetch: false,
  hasEventTarget: false,
  hasAddEventListener: false,
  selfIsGlobalThis: true,
  globalProtoIsObjectProto: true,
  globalIsWindow: false,
  globalIsWorker: false,
  globalIsShadowRealm: false,
  globalIsJsshell: true,
});

const SUBTEST_STATUSES = new Set(['pass', 'fail', 'timeout', 'notrun', 'precondition_failed', 'error']);
const HARNESS_STATUS_CODES = Object.freeze({
  OK: 0,
  ERROR: 1,
  TIMEOUT: 2,
  PRECONDITION_FAILED: 3,
});
const HARNESS_STATUSES = new Set(Object.keys(HARNESS_STATUS_CODES));
const RESULT_STATUSES = ['pass', 'fail', 'timeout', 'harness_error', 'setup_error'];

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const git = (cwd, ...args) => execFileSync('git', ['--no-replace-objects', ...args], { cwd, encoding: 'utf8' }).trim();

export function isValidShellIdentity(identity) {
  if (!identity || typeof identity !== 'object' || Array.isArray(identity)) return false;
  const keys = Object.keys(identity);
  const expectedKeys = Object.keys(EXPECTED_SHELL_IDENTITY);
  if (keys.length !== expectedKeys.length) return false;
  for (const key of expectedKeys) {
    if (identity[key] !== EXPECTED_SHELL_IDENTITY[key]) return false;
  }
  return true;
}

export function resolveScriptPath(testUrl, rawScript) {
  assert.equal(typeof rawScript, 'string', 'META script must be a string');
  const trimmed = rawScript.trim();
  assert.ok(trimmed.length > 0, 'Empty META script path');
  assert.ok(!/[\x00-\x1f\x7f]/.test(trimmed), `Control character in META script: ${trimmed}`);
  assert.ok(!trimmed.includes('\\') && !trimmed.includes('#'), `Invalid META script path: ${trimmed}`);
  assert.ok(!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) && !trimmed.startsWith('//'),
    `Non-relative META script unsupported: ${trimmed}`);
  const qIndex = trimmed.indexOf('?');
  const pathPart = qIndex >= 0 ? trimmed.slice(0, qIndex) : trimmed;
  const queryPart = qIndex >= 0 ? trimmed.slice(qIndex) : '';
  assert.ok(pathPart.length > 0, `Empty META script pathname: ${trimmed}`);
  assert.ok(!/%2f|%5c|%00/i.test(pathPart), `Encoded separator in META script: ${trimmed}`);
  const testPath = new URL(testUrl, 'http://127.0.0.1').pathname;
  const baseParts = pathPart.startsWith('/')
    ? []
    : posix.dirname(testPath).split('/').filter(Boolean);
  const stack = [...baseParts];
  const rawSegments = (pathPart.startsWith('/') ? pathPart.slice(1) : pathPart).split('/');
  for (const seg of rawSegments) {
    let decoded;
    try { decoded = decodeURIComponent(seg); } catch {
      throw new Error(`Invalid percent-encoding in META script: ${trimmed}`);
    }
    if (decoded === '' || decoded === '.') continue;
    if (decoded === '..') {
      assert.ok(stack.length > 0, `Path traversal escapes WPT root: ${trimmed}`);
      stack.pop();
      continue;
    }
    assert.ok(!decoded.includes('/') && !decoded.includes('\\') && !decoded.includes('\0'),
      `Invalid segment in META script: ${trimmed}`);
    stack.push(seg);
  }
  assert.ok(stack.length > 0, `META script resolves to root directory: ${trimmed}`);
  return '/' + stack.join('/') + queryPart;
}

export function parseMetaDirectives(sourceText, testUrl) {
  const scripts = [];
  const variants = [];
  let globals = null;
  let metaTitle = null;
  let metaTimeout = null;
  for (const line of sourceText.split(/\r?\n/)) {
    const match = /^\/\/\s*META:\s*(\w*)=(.*)$/.exec(line);
    if (!match) break;
    const [, key, rawValue] = match;
    const value = rawValue.trim();
    if (key === 'script') scripts.push(resolveScriptPath(testUrl, value));
    else if (key === 'title' && metaTitle === null) metaTitle = rawValue;
    else if (key === 'global' && globals === null) globals = value.split(',').map(s => s.trim()).filter(Boolean);
    else if (key === 'variant') variants.push(value);
    else if (key === 'timeout' && value === 'long') metaTimeout = 'long';
  }
  return { scripts, metaTitle, globals: globals ?? [], variants, metaTimeout };
}

function* walkLeaves(tree, path = '') {
  if (Array.isArray(tree)) {
    yield [path, tree[0], tree.slice(1)];
  } else {
    for (const [name, child] of Object.entries(tree)) {
      yield* walkLeaves(child, path + '/' + name);
    }
  }
}

export function loadJsShellInventory(manifestPath, wptDir = process.env.WPT_SRC) {
  const baseline = JSON.parse(readFileSync(join(ROOT, 'tools/wpt-shards-baseline.json'), 'utf8'));
  const scorecard = loadManifest();
  assert.equal(scorecard.revisions.wpt, baseline.wpt, 'WPT pin mismatch between scorecard and baseline');

  const rawManifest = readFileSync(manifestPath);
  assert.equal(digest(rawManifest), baseline.manifestSha256, 'Full WPT manifest SHA-256 mismatch');
  const manifest = JSON.parse(rawManifest);
  assert.equal(manifest.version, 9, 'Expected WPT manifest v9');
  assert.equal(manifest.url_base, '/', 'Expected root-relative WPT manifest');

  let verifyCheckout = null;
  if (wptDir) {
    assert.equal(git(wptDir, 'rev-parse', 'HEAD'), baseline.wpt, 'WPT_SRC HEAD does not match pinned revision');
    assert.equal(git(wptDir, 'status', '--porcelain', '--untracked-files=normal'), '', 'WPT_SRC checkout is dirty');
    verifyCheckout = wptDir;
  }

  const cases = [];
  for (const [source, blob, variants] of walkLeaves(manifest.items.testharness)) {
    if (!source.endsWith('.any.js')) continue;
    for (const variant of variants) {
      const url = variant && variant[0] ? '/' + variant[0] : source;
      const extras = variant[variant.length - 1] ?? {};
      const parsedUrl = new URL(url, 'http://127.0.0.1');
      const pathname = parsedUrl.pathname;
      if (!pathname.endsWith('.any.js')) continue;
      assert.equal(extras.jsshell, true, `Expected jsshell=true metadata on ${url}`);
      const scriptMeta = Array.isArray(extras.script_metadata) ? extras.script_metadata : [];
      const metaScripts = [];
      let metaTitle = null;
      for (const pair of scriptMeta) {
        if (!Array.isArray(pair) || pair.length !== 2) continue;
        if (pair[0] === 'script') metaScripts.push(resolveScriptPath(pathname, pair[1]));
        else if (pair[0] === 'title' && metaTitle === null) metaTitle = pair[1];
      }
      const metaTimeout = extras.timeout ?? null;
      if (verifyCheckout) {
        const rel = source.slice(1);
        const actualBlob = git(verifyCheckout, 'rev-parse', `${baseline.wpt}:${rel}`);
        assert.equal(actualBlob, blob, `Blob mismatch for ${source}`);
        const text = readFileSync(join(verifyCheckout, rel), 'utf8');
        const parsed = parseMetaDirectives(text, pathname);
        assert.ok(parsed.globals.includes('jsshell'), `Missing jsshell in META global for ${url}`);
        assert.deepEqual(parsed.scripts, metaScripts, `META script mismatch for ${url}`);
        assert.equal(parsed.metaTitle, metaTitle, `META title mismatch for ${url}`);
        assert.equal(parsed.metaTimeout, metaTimeout, `META timeout mismatch for ${url}`);
        const variantSuffix = parsedUrl.search + parsedUrl.hash;
        if (parsed.variants.length > 0) {
          assert.ok(parsed.variants.includes(variantSuffix), `META variant mismatch for ${url}`);
        } else {
          assert.equal(variantSuffix, '', `Unexpected variant suffix for ${url}`);
        }
      }
      cases.push({
        url,
        source,
        blob,
        metaScripts,
        metaTitle,
        metaTimeout,
        expectedScripts: ['/resources/testharness.js', ...metaScripts, url],
      });
    }
  }
  cases.sort((a, b) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0));
  return {
    wpt: baseline.wpt,
    manifestSha256: baseline.manifestSha256,
    cohort: cases.length,
    cases,
  };
}

function toPathnameList(rawList, origin) {
  if (!Array.isArray(rawList)) return [];
  return rawList.map(entry => {
    if (typeof entry !== 'string') return '';
    if (origin && entry.startsWith(origin + '/')) return entry.slice(origin.length);
    if (entry.startsWith('/')) return entry;
    try { const u = new URL(entry); return u.pathname + u.search; } catch { return entry; }
  });
}

function isValidHarnessStatus(harness) {
  return Boolean(
    harness && typeof harness === 'object' && !Array.isArray(harness)
    && HARNESS_STATUSES.has(harness.statusName)
    && Number.isInteger(harness.status)
    && harness.status === HARNESS_STATUS_CODES[harness.statusName]
    && (harness.message === null || harness.message === undefined || typeof harness.message === 'string')
  );
}

export function classifyJsShellResult(entry, raw, origin = null) {
  const expectedScripts = entry.expectedScripts;
  const scripts = toPathnameList(raw?.executedScripts, origin);
  const identity = raw?.identity ?? null;
  const harness = raw?.harness ?? null;
  const uncaughtErrors = Array.isArray(raw?.uncaughtErrors)
    ? raw.uncaughtErrors.map(e => ({ kind: String(e?.kind ?? 'error'), message: String(e?.message ?? '') }))
    : [];
  const assertions = Array.isArray(raw?.assertions)
    ? raw.assertions.map(a => ({
      name: String(a?.name ?? ''),
      status: String(a?.status ?? 'error'),
      message: a?.message == null ? null : String(a.message),
    }))
    : [];

  const subtests = {};
  for (const a of assertions) {
    assert.ok(SUBTEST_STATUSES.has(a.status), `Unknown assertion status: ${a.status}`);
    subtests[a.status] = (subtests[a.status] ?? 0) + 1;
  }

  const base = {
    url: entry.url,
    source: entry.source,
    blob: entry.blob,
    scripts,
    expectedScripts,
    identity,
    harness,
    subtests,
    assertions,
    uncaughtErrors,
    attempt: 1,
    runAttempt: 1,
  };

  if (raw?.setupError) {
    return { ...base, status: 'setup_error', reason: String(raw.setupError) };
  }
  if (raw?.timedOut) {
    return { ...base, status: 'timeout', reason: 'timeout' };
  }
  if (raw?.crashed) {
    return { ...base, status: 'fail', reason: 'engine-crashed' };
  }
  if (!isValidShellIdentity(identity)) {
    return { ...base, status: 'setup_error', reason: 'invalid-shell-identity' };
  }
  if (!isValidHarnessStatus(harness)) {
    return { ...base, status: 'setup_error', reason: 'missing-harness-status' };
  }
  if (uncaughtErrors.length > 0) {
    const msg = harness.message || `${uncaughtErrors[0].kind}: ${uncaughtErrors[0].message}`;
    return { ...base, status: 'harness_error', reason: msg };
  }
  if (harness.statusName === 'TIMEOUT') {
    return { ...base, status: 'timeout', reason: harness.message || 'harness-timeout' };
  }
  if (harness.statusName !== 'OK') {
    return { ...base, status: 'harness_error', reason: harness.message || `harness-${harness.statusName.toLowerCase()}` };
  }
  const scriptsComplete = scripts.length === expectedScripts.length &&
    scripts.every((s, i) => s === expectedScripts[i]);
  if (!scriptsComplete) {
    return { ...base, status: 'setup_error', reason: 'missing-script-execution' };
  }
  if (assertions.length === 0) {
    return { ...base, status: 'harness_error', reason: 'no-assertions' };
  }
  const keys = Object.keys(subtests);
  if (keys.length === 1 && keys[0] === 'pass') {
    return { ...base, status: 'pass', reason: null };
  }
  if (subtests.timeout && !subtests.fail && !subtests.error && !subtests.precondition_failed && !subtests.notrun) {
    return { ...base, status: 'timeout', reason: 'subtest-timeout' };
  }
  return { ...base, status: 'fail', reason: null };
}

export function computeTotals(cohort, rows) {
  const counts = { cohort, selected: rows.length };
  for (const s of RESULT_STATUSES) counts[s] = 0;
  for (const row of rows) {
    assert.ok(RESULT_STATUSES.includes(row.status), `Invalid row status: ${row.status}`);
    counts[row.status]++;
  }
  return counts;
}

export function makeJsShellReceipt({ inventory, host, build, tree, commit, timeoutMs, rows, runAttempt = 1 }) {
  assert.ok(['node', 'native'].includes(host), `Unknown host: ${host}`);
  assert.equal(build.hostMode, host, 'Build hostMode mismatch');
  assert.equal(build.gitCommit, commit, 'Build commit mismatch');
  const sortedRows = [...rows].sort((a, b) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0));
  return {
    version: 1,
    type: 'jsshell',
    wpt: inventory.wpt,
    manifestSha256: inventory.manifestSha256,
    tree,
    commit,
    host,
    build,
    timeoutMs,
    attempt: 1,
    runAttempt,
    totals: computeTotals(inventory.cohort, sortedRows),
    rows: sortedRows,
  };
}

export function auditJsShellReceipt(inventory, receipt) {
  assert.equal(receipt.version, 1, 'Unsupported jsshell receipt version');
  assert.equal(receipt.type, 'jsshell', 'Invalid receipt type');
  assert.equal(receipt.wpt, inventory.wpt, 'WPT pin mismatch');
  assert.equal(receipt.manifestSha256, inventory.manifestSha256, 'Manifest SHA-256 mismatch');
  assert.ok(['node', 'native'].includes(receipt.host), 'Invalid host');
  assert.equal(receipt.attempt, 1, 'First-attempt receipt required');
  assert.ok(Number.isInteger(receipt.runAttempt) && receipt.runAttempt >= 1, 'Invalid runAttempt');
  assert.ok(Number.isInteger(receipt.timeoutMs) && receipt.timeoutMs > 0, 'Invalid timeoutMs');
  assert.match(receipt.tree, /^[a-f0-9]{40}$/, 'Invalid tree');
  assert.match(receipt.commit, /^[a-f0-9]{40}$/, 'Invalid commit');
  assert.equal(receipt.build.hostMode, receipt.host, 'Build hostMode mismatch');
  assert.equal(receipt.build.gitCommit, receipt.commit, 'Build commit mismatch');

  const byUrl = new Map(inventory.cases.map(c => [c.url, c]));
  const seen = new Set();
  for (const row of receipt.rows) {
    assert.ok(byUrl.has(row.url), `Unknown or non-jsshell URL: ${row.url}`);
    assert.ok(!seen.has(row.url), `Duplicate URL: ${row.url}`);
    seen.add(row.url);
    const entry = byUrl.get(row.url);
    assert.equal(row.source, entry.source, `Source mismatch: ${row.url}`);
    assert.equal(row.blob, entry.blob, `Blob mismatch: ${row.url}`);
    assert.deepEqual(row.expectedScripts, entry.expectedScripts, `expectedScripts mismatch: ${row.url}`);
    assert.equal(row.attempt, 1, `Invalid row attempt: ${row.url}`);
    assert.equal(row.runAttempt, receipt.runAttempt, `Invalid row runAttempt: ${row.url}`);
    assert.ok(Array.isArray(row.scripts) && row.scripts.every(s => typeof s === 'string' && s.startsWith('/')),
      `Invalid scripts list: ${row.url}`);
    assert.ok(Array.isArray(row.assertions), `Invalid assertions list: ${row.url}`);
    for (const a of row.assertions) {
      assert.ok(a && typeof a === 'object' && typeof a.name === 'string' && a.name.trim().length > 0
        && SUBTEST_STATUSES.has(a.status) && (a.message === null || typeof a.message === 'string'),
        `Invalid assertion entry: ${row.url}`);
    }
    assert.ok(Array.isArray(row.uncaughtErrors), `Invalid uncaughtErrors list: ${row.url}`);
    for (const e of row.uncaughtErrors) {
      assert.ok(e && typeof e === 'object' && (e.kind === 'error' || e.kind === 'unhandledrejection')
        && typeof e.message === 'string', `Invalid uncaughtError entry: ${row.url}`);
    }
    assert.ok(row.reason === null || typeof row.reason === 'string', `Invalid reason: ${row.url}`);
    if (row.harness !== null) {
      assert.ok(isValidHarnessStatus(row.harness), `Invalid harness status: ${row.url}`);
    }
    const scriptsComplete = row.scripts.length === entry.expectedScripts.length
      && row.scripts.every((s, i) => s === entry.expectedScripts[i]);
    if (row.status === 'setup_error') {
      assert.ok(typeof row.reason === 'string' && row.reason.trim().length > 0, `Missing setup_error reason: ${row.url}`);
      assert.ok(!isValidShellIdentity(row.identity) || row.harness === null || !scriptsComplete,
        `Complete run cannot report setup_error: ${row.url}`);
    } else if (row.status === 'pass' || (row.status === 'fail' && row.reason !== 'engine-crashed') || row.status === 'harness_error') {
      assert.ok(isValidShellIdentity(row.identity), `Invalid shell identity for ${row.url}`);
    } else if (row.identity !== null) {
      assert.ok(isValidShellIdentity(row.identity), `Invalid shell identity for ${row.url}`);
    }
    const isDeadlineTimeout = row.status === 'timeout' && row.harness === null && row.reason === 'timeout';
    const isEngineCrash = row.status === 'fail' && row.harness === null && row.reason === 'engine-crashed';
    if (isDeadlineTimeout || isEngineCrash) {
      assert.equal(row.identity, null, `Unexpected identity on ${row.reason}: ${row.url}`);
      assert.equal(row.assertions.length, 0, `Unexpected assertions on ${row.reason}: ${row.url}`);
      assert.equal(row.scripts.length, 0, `Unexpected scripts on ${row.reason}: ${row.url}`);
      assert.equal(row.uncaughtErrors.length, 0, `Unexpected uncaughtErrors on ${row.reason}: ${row.url}`);
    }
    const replayed = classifyJsShellResult(entry, {
      setupError: row.status === 'setup_error' && row.reason !== 'invalid-shell-identity' && row.reason !== 'missing-harness-status' && row.reason !== 'missing-script-execution' ? row.reason : undefined,
      timedOut: isDeadlineTimeout,
      crashed: isEngineCrash,
      identity: row.identity,
      harness: row.harness,
      assertions: row.assertions,
      executedScripts: row.scripts,
      uncaughtErrors: row.uncaughtErrors,
    });
    assert.deepEqual(row.subtests, replayed.subtests, `Subtest counts mismatch: ${row.url}`);
    assert.equal(row.status, replayed.status, `Verdict mismatch: ${row.url}`);
    assert.equal(row.reason, replayed.reason, `Reason mismatch: ${row.url}`);
  }
  assert.deepEqual(receipt.totals, computeTotals(inventory.cohort, receipt.rows), 'Totals mismatch');
  return receipt.totals;
}

class CdpClient {
  #ws;
  #nextId = 1;
  #pending = new Map();
  constructor(ws) {
    this.#ws = ws;
    ws.addEventListener('message', event => {
      const msg = JSON.parse(String(event.data));
      if (msg.id && this.#pending.has(msg.id)) {
        const { resolve, reject } = this.#pending.get(msg.id);
        this.#pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
    ws.addEventListener('close', () => {
      for (const { reject } of this.#pending.values()) reject(new Error('CDP connection closed'));
      this.#pending.clear();
    });
  }
  static connect(url) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.addEventListener('open', () => resolve(new CdpClient(ws)), { once: true });
      ws.addEventListener('error', err => reject(err?.error ?? new Error(`WebSocket failed: ${url}`)), { once: true });
    });
  }
  send(method, params = {}) {
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      this.#ws.send(JSON.stringify({ id, method, params }));
    });
  }
  close() {
    try { this.#ws.close(); } catch {}
  }
}

async function spawnFirstLine(children, executable, args, env = process.env) {
  const child = spawn(executable, args, { cwd: ROOT, env, stdio: ['pipe', 'pipe', 'inherit'] });
  children.push(child);
  const lines = createInterface({ input: child.stdout });
  const first = await lines[Symbol.asyncIterator]().next();
  assert.ok(first.value, `${executable} exited before startup`);
  return { child, line: first.value };
}

export async function runViaCdp({ host = 'node', serverOrigin, cases, timeoutMs = 31000 }) {
  assert.ok(['node', 'native'].includes(host), `Unknown host: ${host}`);
  assert.ok(Number.isInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 600000, `Invalid timeoutMs: ${timeoutMs}`);
  const children = [];
  let client = null;
  try {
    const hostEnv = { ...process.env };
    if (host === 'native') hostEnv.KS_FIXTURE_ORIGINS = serverOrigin;
    const cmd = host === 'native'
      ? [join(ROOT, 'out/ks-serve'), ['--port', '0']]
      : [process.execPath, [join(ROOT, 'host/ks-serve.mjs'), '--port', '0']];
    const { line } = await spawnFirstLine(children, cmd[0], cmd[1], hostEnv);
    const match = /ws:\/\/\S+/.exec(line);
    assert.ok(match, `No CDP WebSocket URL in host output: ${line}`);
    client = await CdpClient.connect(match[0]);

    const rows = [];
    for (const entry of cases) {
      const testUrl = serverOrigin + entry.url;
      const raw = await client.send('Kitesurf.runJsShell', {
        url: testUrl,
        harnessUrl: serverOrigin + '/resources/testharness.js',
        scripts: entry.metaScripts.map(p => serverOrigin + p),
        metaTitle: entry.metaTitle,
        timeoutMs,
      });
      rows.push(classifyJsShellResult(entry, raw, serverOrigin));
    }
    return rows;
  } finally {
    client?.close();
    for (const child of children) {
      try { child.kill(); } catch {}
    }
  }
}

export async function runWptJsShell({ manifestPath, wptDir, host = 'node', timeoutMs = 31000, urls = null, allowDirty = false }) {
  assert.ok(wptDir, 'Set WPT_SRC to a clean pinned WPT checkout');
  const inventory = loadJsShellInventory(manifestPath, wptDir);
  if (!allowDirty) {
    assert.equal(git(ROOT, 'status', '--porcelain', '--untracked-files=normal'), '', 'Use a clean Surf checkout');
  }
  const commit = git(ROOT, 'rev-parse', 'HEAD');
  const tree = git(ROOT, 'rev-parse', 'HEAD^{tree}');
  const build = buildIds({ hostPath: host === 'native' ? join(ROOT, 'out/ks-serve') : null });
  assert.ok(build.ksEngineSha256 && build.hostSha256, `Missing built artifacts for host=${host}`);

  let selected = inventory.cases;
  if (urls && urls.length) {
    const byUrl = new Map(inventory.cases.map(c => [c.url, c]));
    selected = urls.map(u => {
      assert.ok(byUrl.has(u), `URL is not a pinned jsshell variant: ${u}`);
      return byUrl.get(u);
    });
  }

  const serverChildren = [];
  try {
    const { line: port } = await spawnFirstLine(
      serverChildren,
      'python3',
      ['-I', '-B', join(ROOT, 'tools/wpt-jsshell-server.py')],
      { ...process.env, WPT_SRC: resolve(wptDir) },
    );
    assert.match(port, /^\d+$/, `Invalid server port: ${port}`);
    const serverOrigin = `http://127.0.0.1:${port}`;
    const rows = await runViaCdp({ host, serverOrigin, cases: selected, timeoutMs });
    const receipt = makeJsShellReceipt({ inventory, host, build, tree, commit, timeoutMs, rows });
    auditJsShellReceipt(inventory, receipt);
    return receipt;
  } finally {
    for (const child of serverChildren) {
      try { child.kill(); } catch {}
    }
  }
}

async function main(argv) {
  const mode = argv[0];
  if (mode === '--inventory') {
    const manifestPath = argv[1];
    assert.ok(manifestPath, 'Usage: node tools/wpt-jsshell.mjs --inventory MANIFEST.json');
    const inventory = loadJsShellInventory(manifestPath, process.env.WPT_SRC || null);
    process.stdout.write(JSON.stringify(inventory, null, 2) + '\n');
    return;
  }
  if (mode === '--audit') {
    const [, manifestPath, receiptPath] = argv;
    assert.ok(manifestPath && receiptPath, 'Usage: node tools/wpt-jsshell.mjs --audit MANIFEST.json RECEIPT.json');
    const inventory = loadJsShellInventory(manifestPath, process.env.WPT_SRC || null);
    const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
    const totals = auditJsShellReceipt(inventory, receipt);
    process.stdout.write(JSON.stringify({ ok: true, host: receipt.host, totals }, null, 2) + '\n');
    return;
  }
  if (mode === '--run') {
    const manifestPath = argv[1];
    assert.ok(manifestPath, 'Usage: node tools/wpt-jsshell.mjs --run MANIFEST.json [--host node|native] [--timeout MS] [--out FILE] [--url URL ...] [--allow-dirty]');
    let host = 'node';
    let timeoutMs = 31000;
    let outPath = null;
    let allowDirty = false;
    const urls = [];
    for (let i = 2; i < argv.length; i++) {
      if (argv[i] === '--host') host = argv[++i];
      else if (argv[i] === '--timeout') timeoutMs = Number(argv[++i]);
      else if (argv[i] === '--out') outPath = argv[++i];
      else if (argv[i] === '--url') urls.push(argv[++i]);
      else if (argv[i] === '--allow-dirty') allowDirty = true;
      else throw new Error(`Unknown option: ${argv[i]}`);
    }
    const receipt = await runWptJsShell({
      manifestPath,
      wptDir: process.env.WPT_SRC,
      host,
      timeoutMs,
      urls: urls.length ? urls : null,
      allowDirty,
    });
    const encoded = JSON.stringify(receipt, null, 2) + '\n';
    if (outPath) writeFileSync(outPath, encoded);
    else process.stdout.write(encoded);
    console.error(JSON.stringify({ host, sha256: digest(encoded), ...receipt.totals }));
    return;
  }
  throw new Error('Usage: node tools/wpt-jsshell.mjs (--inventory|--run|--audit) ...');
}

if (import.meta.main) await main(process.argv.slice(2));
