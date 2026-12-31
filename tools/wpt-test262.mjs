// Pinned Test262 inventory and offline pilot. Execution is opt-in via --run.
import assert from 'node:assert/strict';
import {classify, execute, MAX_WORKERS} from './wpt-test262-adapter.mjs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildIds, detectCoverage, loadManifest, ROOT, verifySuiteManifest } from '../test/manifest.mjs';

const vendor = '2e58f87d8350ad51224617a041c6e041d52f8444';
const root = 'third_party/test262/';
const pilot = [
  'intl402/NumberFormat/prototype/format/default-value.js',
  'intl402/NumberFormat/constructor-options-numberingSystem-invalid.js',
  'language/statements/with/strict-script.js',
  'language/module-code/export-default-generator-declaration-binding.js',
  'language/line-terminators/comment-single-lf.js',
  'language/expressions/this/S11.1.1_A3.1.js',
];
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const git = (cwd, ...args) => execFileSync('git', ['--no-replace-objects', ...args], { cwd, encoding: 'utf8' }).trim();

function countVariants(node) {
  return Array.isArray(node) ? node.length - 1 : Object.values(node).reduce((n, child) => n + countVariants(child), 0);
}

function inputs(file) {
  const { WPT_SRC: checkout, KITESURF_SRC: upstream } = process.env;
  assert.ok(checkout && upstream, 'Set WPT_SRC and KITESURF_SRC to pinned checkouts');
  const { wpt, manifestSha256 } = JSON.parse(readFileSync(join(ROOT, 'tools/wpt-shards-baseline.json')));
  const { revisions } = loadManifest();
  assert.equal(revisions.wpt, wpt);
  const manifestCheck = verifySuiteManifest('wpt', { checkout, upstream, strict: true });
  const bytes = readFileSync(file);
  assert.equal(digest(bytes), manifestSha256, 'Full WPT manifest digest mismatch');
  const manifest = JSON.parse(bytes);
  assert.equal(manifest.version, 9);
  assert.equal(manifest.url_base, '/');

  // Match the committed blobs to the files read by the official runner.
  for (const dir of [checkout, upstream]) git(dir, 'diff', '--quiet', 'HEAD', '--');
  const blob = path => git(checkout, 'rev-parse', wpt + ':' + path);
  const source = path => git(checkout, 'cat-file', 'blob', blob(path));
  assert.equal(source(root + 'vendored.toml').match(/^rev = "([a-f0-9]+)"$/m)?.[1], vendor);
  return {checkout, wpt, revisions, manifestCheck, manifestSha256, manifest, blob, source};
}

function selection(file) {
  const {wpt, revisions, manifestCheck, manifestSha256, manifest, blob, source} = inputs(file);
  const defaultIncludes = ['assert.js', 'sta.js'].map(name => {
    const path = root + 'harness/' + name;
    return { path, blob: blob(path) };
  });
  const paths = pilot.map(name => root + 'test/' + name);
  const headers = paths.map(path => source(path).match(/\/\*---([\s\S]*?)---\*\//)[1]);
  const parse = 'import json,sys,yaml; json.dump([yaml.safe_load(s) for s in json.load(sys.stdin)],sys.stdout)';
  const metadata = JSON.parse(execFileSync('python3', ['-I', '-c', parse], { input: JSON.stringify(headers) }));
  const rows = paths.map((path, i) => {
    const entry = path.split('/').reduce((node, key) => node[key], manifest.items.test262);
    assert.equal(entry.length, 2);
    assert.equal(entry[0], blob(path));
    const [url, extras] = entry[1];
    const { flags = [], features = [], includes = [], negative = null } = metadata[i];
    assert.deepEqual(includes, []);
    assert.ok(flags.length <= 1 && flags.every(f => ['module', 'onlyStrict', 'noStrict'].includes(f)));
    const mode = flags.includes('module') ? 'module' : flags.includes('onlyStrict') ? 'strict-script' :
      flags.includes('noStrict') ? 'non-strict-script' : 'script';
    const suffix = mode === 'module' ? '-module' : mode === 'strict-script' ? '.strict' : '';
    assert.equal(url, path.slice(0, -3) + '.test262' + suffix + '.html');
    return { type: 'test262', url: '/' + url, extras, path, blob: entry[0], flags, features, includes, mode, negative };
  });
  assert.equal(new Set(rows.map(r => r.url)).size, 6);
  const cohort = countVariants(manifest.items.test262);
  return { wpt, manifestSha256, vendor, upstream: revisions.upstream, manifestCheck, defaultIncludes,
    cohort, selected: rows.length, rows };
}

function outerEvidence({ harness, subtests }) {
  if (!harness) return 'no-harness-result';
  if (harness.status !== 'OK') return 'harness-incomplete';
  if (subtests?.length !== 1 || subtests[0].name !== 'Test') return 'unexpected-subtests';
  return 'wrapper-subtest';
}

// Pure reconciliation for offline checks. The CLI binds build to the current checkout.
export function reconcile(map, host, build, { tests, results, summary, raw, exitCode }) {
  assert.ok(['node', 'native'].includes(host));
  assert.equal(build.hostMode, host);
  assert.match(build.gitCommit, /^[a-f0-9]{40}$/);
  assert.equal(summary.build.gitCommit, build.gitCommit, 'Result belongs to another Surf commit');
  for (const sha of [build.ksEngineSha256, build.hostSha256]) assert.match(sha, /^[a-f0-9]{64}$/);
  assert.deepEqual(summary.build, build);
  assert.deepEqual(summary.manifest, map.manifestCheck);
  assert.equal(summary.suite, 'wpt');
  assert.equal(summary.once, true);
  assert.equal(summary.freshContext, true);
  assert.equal(summary.timeoutMs, 31000);
  assert.equal(summary.workers, 1);
  assert.equal(summary.retries, 0);
  assert.equal(summary.wptHost, host === 'native' ? 'localhost' : 'web-platform.test');
  if (host === 'native') {
    assert.equal(summary.alternateHost, '127.0.0.1');
    assert.equal(summary.nativeLimitations.loadingPolicyPreserved, true);
    assert.equal(summary.nativeLimitations.skippedHttpsCount, 0);
  }

  const urls = map.rows.map(r => r.url);
  assert.deepEqual(tests, urls);
  assert.equal(summary.total, urls.length);
  assert.equal(summary.unlisted, urls.length);
  assert.equal(raw.truncated, false);
  assert.equal(raw.requested, urls.length);
  const coverage = detectCoverage(urls, raw.results.map(r => r.test));
  assert.ok(coverage.ok && detectCoverage(urls, Object.keys(results)).ok);
  assert.deepEqual(summary.coverage, coverage);
  const counts = {}, evidenceCounts = {};
  const rows = map.rows.map(row => {
    const report = raw.results.find(r => r.test === row.url);
    const { actual, harness, subtests = [] } = report;
    assert.ok(!report.rerun && !report.originalActual && !report.retried && (report.attempts ?? 1) === 1);
    assert.equal(report.expected, 'PASS');
    assert.equal(report.unexpected, actual !== 'PASS');
    const failed = subtests.filter(s => s.status !== 'PASS').map(s => [s.name, s.status, s.message ?? null]);
    const result = results[row.url];
    assert.deepEqual(result, { actual, theirs: 'UNLISTED', reason: report.reason ?? harness?.message ?? null,
      pass: subtests.length - failed.length, failed });
    const evidence = outerEvidence(report);
    if (evidence === 'wrapper-subtest') assert.equal(actual, failed.length ? 'FAIL' : 'PASS');
    counts[actual] = (counts[actual] ?? 0) + 1;
    evidenceCounts[evidence] = (evidenceCounts[evidence] ?? 0) + 1;
    // The outer reporter cannot prove the phase or type of an inner throw.
    return { ...row, result, outerEvidence: evidence, harness, subtests,
      innerReporter: 'unobserved', observedPhase: row.negative ? 'unknown' : null, observedType: null };
  });
  assert.deepEqual(counts, summary.actual);
  assert.deepEqual(counts, raw.summary.byOutcome);
  assert.equal(raw.summary.total, urls.length);
  assert.equal(raw.summary.expected, counts.PASS ?? 0);
  assert.equal(raw.summary.unexpectedFail, urls.length - raw.summary.expected);
  assert.equal(raw.summary.unexpectedPass, 0);
  assert.equal(summary.unlistedPass, raw.summary.expected);
  assert.equal(exitCode, counts.PASS === urls.length ? '0' : '1');
  return { counts, evidenceCounts, rows };
}

function receipt(map, host, dir) {
  assert.ok(['node', 'native'].includes(host));
  assert.equal(git(ROOT, 'status', '--porcelain', '--untracked-files=normal'), '', 'Use a clean Surf checkout');
  const build = buildIds({ hostPath: host === 'native' ? join(ROOT, 'out/ks-serve') : null });
  const tree = git(ROOT, 'rev-parse', 'HEAD^{tree}');
  const sha256 = {};
  function read(key) {
    const bytes = readFileSync(key === 'tests' ? join(dir, 'tests.json') :
      join(dir, host, key === 'exitCode' ? 'exit-code' : key + '.json'));
    sha256[key] = digest(bytes);
    return key === 'exitCode' ? bytes.toString().trim() : JSON.parse(bytes);
  }
  const data = { tests: read('tests'), results: read('results'), summary: read('summary'),
    raw: read('raw'), exitCode: read('exitCode') };
  return { ...map, host, build, tree, attempt: 1, sha256, exitCode: data.exitCode, ...reconcile(map, host, build, data) };
}

const bootstrap = ['resources/testharness.js', 'resources/testharnessreport.js',
  'resources/test262/test262-reporter.js', 'resources/test262/test262-provider.js',
  'tools/serve/serve.py', 'tools/manifest/test262.py'];
const harness = root + 'harness/';
const controls = [
  ...['basic', 'basic-failure', 'negative-parse', 'negative-early', 'negative-resolution', 'negative',
    'negative-error', 'negative-failure', 'module', 'module-failure', 'strict-failure', 'async']
    .map(name => 'infrastructure/test262/' + name + '.js'),
  root + 'test/built-ins/Array/isArray/descriptor.js',
  root + 'test/annexB/built-ins/Date/prototype/getYear/length.js',
  root + 'test/language/eval-code/indirect/parse-failure-2.js',
  root + 'test/language/export/escaped-default.js',
  root + 'test/language/module-code/instn-named-err-not-found.js',
  root + 'test/language/module-code/eval-self-abrupt.js',
  root + 'test/built-ins/Atomics/wait/false-for-timeout.js',
  harness + 'assert.js',
];

function* sources(tree, prefix = '') {
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix + key;
    if (Array.isArray(value)) yield [path, value];
    else yield* sources(value, path + '/');
  }
}

// Capability describes the adapter, not which ECMAScript features pass.
// Keep every excluded input in its shard with the first applicable reason.
function needsAgent(apis, includes) {
  return apis.includes('agent') || includes.includes('atomicsHelper.js');
}

function unsupported({path, flags, features, includes, negative, apis, mode}, version = 1) {
  if (path.startsWith(harness)) return 'harness-source';
  if (version === 1) {
    if (flags.includes('raw')) return 'raw-with-wrapper-harness';
    if (flags.some(f => f === 'CanBlockIsTrue' || f === 'CanBlockIsFalse')) return 'blocking-mode';
    if (flags.some(f => !['noStrict','onlyStrict','module','generated','async'].includes(f))) return 'unknown-flag';
    if (flags.includes('noStrict') && mode !== 'script') return 'conflicting-mode';
    if (negative && (!['parse','early','resolution','runtime'].includes(negative.phase) ||
        !negative.type || (negative.phase === 'resolution' && mode !== 'module'))) return 'negative-metadata';
    if (features.includes('host-gc-required') || apis.includes('gc')) return 'host-gc';
    if (features.includes('IsHTMLDDA') || apis.includes('IsHTMLDDA')) return 'IsHTMLDDA';
    if (apis.includes('AbstractModuleSource')) return 'AbstractModuleSource';
    if (needsAgent(apis, includes)) return 'agents';
    return null;
  }
  if (flags.some(f => !['noStrict','onlyStrict','module','generated','async','raw','CanBlockIsTrue','CanBlockIsFalse'].includes(f)))
    return 'unknown-flag';
  if (flags.includes('noStrict') && mode !== 'script') return 'conflicting-mode';
  if (flags.includes('CanBlockIsTrue') && flags.includes('CanBlockIsFalse')) return 'conflicting-mode';
  if (flags.includes('CanBlockIsTrue') && (mode !== 'script' || flags.includes('raw') || flags.includes('async')))
    return 'conflicting-mode';
  if (flags.includes('raw') && (mode === 'strict' || flags.includes('async') || includes.length > 0))
    return 'conflicting-mode';
  if (negative && (!['parse','early','resolution','runtime'].includes(negative.phase) ||
      !negative.type || (negative.phase === 'resolution' && mode !== 'module'))) return 'negative-metadata';
  if (version === 2 && needsAgent(apis, includes)) return 'agents';
  return null;
}

export function variant(path, blob, [url, extras], [flags, features, includes, negative, apis], version = 1) {
  assert([1, 2, 3].includes(version), 'Unsupported Test262 plan version');
  for (const list of [flags, features, includes, apis])
    assert(Array.isArray(list) && list.every(v => typeof v === 'string'), path);
  assert.match(blob, /^[a-f0-9]{40}$/);
  let mode = 'script', suffix = '.test262.html';
  if (flags.includes('module')) { mode = 'module'; suffix = '.test262-module.html'; }
  else if (flags.includes('onlyStrict')) { mode = 'strict'; suffix = '.test262.strict.html'; }
  assert.equal(url, path.slice(0, -3) + suffix, 'Unexpected WPT wrapper for ' + path);
  const isRaw = version >= 2 && flags.includes('raw');
  const files = isRaw ? [] : ['assert.js', 'sta.js', ...includes];
  if (!isRaw && flags.includes('async')) files.push('doneprintHandle.js');
  const row = {type:'test262', url:'/' + url, path, blob, mode, flags, features, includes, negative,
    apis, extras, harness:files.map(name => harness + name)};
  if (version >= 2) {
    row.execution = 'window';
    if (isRaw) row.execution = 'raw';
    else if (flags.includes('CanBlockIsTrue')) row.execution = 'worker';
    else if (version === 3 && !path.startsWith(harness) && needsAgent(apis, includes)) row.execution = 'agent';
  }
  return {...row, unsupported:unsupported(row, version)};
}

export function planShards(rows, groups = [], size = 128) {
  assert(Number.isSafeInteger(size) && size > 0);
  const rest = new Set(rows.map(r => r.url));
  assert.equal(rest.size, rows.length, 'Duplicate manifest variant');
  const shards = [];
  function add(urls) {
    assert(urls.length && urls.every(url => rest.delete(url)), 'Duplicate or unknown shard URL');
    shards.push({index:shards.length, urls, sha256:digest(urls.join('\n') + '\n')});
  }
  for (const urls of groups) add(urls);
  const sorted = [...rest].sort();
  for (let i = 0; i < sorted.length; i += size) add(sorted.slice(i, i + size));
  assert.equal(rest.size, 0);
  return shards;
}

export function verifyShards(rows, shards) {
  const urls = [];
  for (const [i, shard] of shards.entries()) {
    assert.equal(shard.index, i);
    assert(shard.urls.length);
    assert.equal(shard.sha256, digest(shard.urls.join('\n') + '\n'));
    urls.push(...shard.urls);
  }
  assert.equal(new Set(urls).size, urls.length);
  assert.deepEqual(urls.sort(), rows.map(r => r.url).sort());
}

function full(file, version = 1) {
  assert([1, 2, 3].includes(version), 'Unsupported Test262 plan version');
  const {checkout, wpt, revisions, manifestCheck, manifestSha256, manifest} = inputs(file);
  const entries = [...sources(manifest.items.test262)];
  const metadata = JSON.parse(execFileSync('python3', ['-I', join(ROOT, 'tools/wpt-test262-meta.py')], {
    cwd:checkout, input:JSON.stringify(entries.map(([path, [blob]]) => [path, blob])), maxBuffer:32 << 20,
  }));
  const files = {};
  const tree = new Map();
  const blobs = execFileSync('git', ['--no-replace-objects', 'ls-tree', '-r', wpt, '--',
    root, 'infrastructure/test262/', ...bootstrap], {cwd:checkout, encoding:'utf8', maxBuffer:16 << 20}).trim();
  for (const line of blobs.split('\n')) {
    const [, id, path] = line.match(/^\d+ blob (\w+)\t(.+)$/);
    tree.set(path, id);
    if (path.startsWith(harness) || bootstrap.includes(path) || path === root + 'vendored.toml') files[path] = id;
  }
  for (const path of bootstrap) assert(files[path], path);
  const rows = entries.flatMap(([path, [blob, ...variants]], i) =>
    variants.map(item => variant(path, blob, item, metadata[i], version)));
  const modes = {}, exclusions = {};
  for (const row of rows) {
    assert.equal(tree.get(row.path), row.blob, 'Source differs from pinned tree: ' + row.path);
    for (const path of row.harness) assert(Object.hasOwn(files, path), 'Missing harness ' + path);
    modes[row.mode] = (modes[row.mode] ?? 0) + 1;
    if (row.unsupported) exclusions[row.unsupported] = (exclusions[row.unsupported] ?? 0) + 1;
  }
  assert.deepEqual(modes, {script:52331, strict:680, module:847});
  if (version === 3) {
    assert.deepEqual(exclusions, {'harness-source':43});
    assert.equal(rows.filter(row => row.execution === 'agent').length, 112);
  }
  const byPath = new Map(rows.map(r => [r.path, r.url]));
  const groups = [pilot.map(name => root + 'test/' + name), controls];
  const shards = planShards(rows, groups.map(paths => paths.map(p => byPath.get(p))));
  verifyShards(rows, shards);
  const supported = rows.filter(r => !r.unsupported).length;
  return {version, wpt, manifestSha256, vendor, upstream:revisions.upstream, manifestCheck, files,
    cohort:rows.length, modes, supported, unsupported:rows.length - supported, exclusions, shards, rows};
}

const encode = value => JSON.stringify(value) + '\n';

function identity(host) {
  assert(['node','native'].includes(host));
  assert.equal(git(ROOT, 'status', '--porcelain', '--untracked-files=normal'), '', 'Use a clean Surf checkout');
  let hostPath = null;
  if (host === 'native') hostPath = join(ROOT, 'out/ks-serve');
  const build = buildIds({hostPath});
  assert(build.ksEngineSha256 && build.hostSha256);
  return {...build, tree:git(ROOT, 'rev-parse', 'HEAD^{tree}'),
    webSha256:digest(readFileSync(join(ROOT, 'out/assets/web.js'))),
    frameSha256:digest(readFileSync(join(ROOT, 'host/frame.mjs')))};
}

function parseNonNegativeInt(token, label) {
  assert(typeof token === 'string' && /^\d+$/.test(token), `Invalid ${label}: ${token}`);
  const value = Number(token);
  assert(Number.isSafeInteger(value), `Invalid ${label}: ${token}`);
  return value;
}

export function parseShardSelection(tokens, totalShards) {
  assert(Number.isSafeInteger(totalShards) && totalShards > 0, 'Invalid shard count');
  assert(Array.isArray(tokens) && tokens.length > 0, 'Expected at least one shard selector');
  const indexes = [], seen = new Set();
  const push = index => {
    assert(index >= 0 && index < totalShards, `Unknown shard: ${index}`);
    assert(!seen.has(index), `Duplicate shard index: ${index}`);
    seen.add(index);
    indexes.push(index);
  };
  for (const token of tokens) {
    assert(typeof token === 'string' && token.length > 0, 'Invalid shard selector');
    const range = token.match(/^(\d+)\.\.(\d+)$/);
    if (range) {
      const start = parseNonNegativeInt(range[1], 'shard range start');
      const end = parseNonNegativeInt(range[2], 'shard range end');
      assert(start <= end, `Invalid shard range: ${token}`);
      assert(end < totalShards, `Shard range out of bounds: ${token}`);
      for (let i = start; i <= end; i++) push(i);
    } else {
      push(parseNonNegativeInt(token, 'shard index'));
    }
  }
  return indexes;
}

export function parseRunOptions(args, totalShards) {
  assert(Number.isSafeInteger(totalShards) && totalShards > 0, 'Invalid shard count');
  let workers = 1, hasWorkers = false, start = null, count = null, all = false;
  const positionals = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--all') {
      assert(!all, 'Duplicate --all option');
      all = true;
      continue;
    }
    const opt = arg.match(/^--(workers|start|count)(?:=(.*))?$/);
    if (opt) {
      const name = opt[1];
      let raw = opt[2];
      if (raw === undefined) {
        assert(i + 1 < args.length, `Missing value for --${name}`);
        raw = args[++i];
      }
      const value = parseNonNegativeInt(raw, `--${name}`);
      if (name === 'workers') {
        assert(!hasWorkers, 'Duplicate --workers option');
        assert(value >= 1 && value <= MAX_WORKERS, `workers must be between 1 and ${MAX_WORKERS}`);
        workers = value;
        hasWorkers = true;
      } else if (name === 'start') {
        assert(start === null, 'Duplicate --start option');
        start = value;
      } else {
        assert(count === null, 'Duplicate --count option');
        count = value;
      }
      continue;
    }
    assert(!arg.startsWith('--'), `Unknown option: ${arg}`);
    positionals.push(arg);
  }
  const hasRange = start !== null || count !== null;
  if (hasRange) {
    assert(start !== null && count !== null, '--start and --count must be specified together');
    assert(!all && positionals.length === 0, '--start/--count cannot be combined with --all or positional shards');
    assert(start >= 0 && start < totalShards, `Shard start out of bounds: ${start}`);
    assert(count >= 1, '--count must be positive');
    assert(count <= totalShards - start, 'Shard count out of bounds');
    return {indexes:Array.from({length:count}, (_, i) => start + i), workers};
  }
  if (all) {
    assert(positionals.length === 0, '--all cannot be combined with positional shards');
    return {indexes:Array.from({length:totalShards}, (_, i) => i), workers};
  }
  return {indexes:parseShardSelection(positionals, totalShards), workers};
}

function select(plan, indexes) {
  assert(indexes.length && new Set(indexes).size === indexes.length, 'Expected distinct shard numbers');
  const lookup = new Map(plan.rows.map(r => [r.url, r]));
  return indexes.flatMap(index => {
    assert(Number.isSafeInteger(index) && plan.shards[index], 'Unknown shard');
    return plan.shards[index].urls.map(url => lookup.get(url));
  });
}

function totals(cohort, rows) {
  const counts = {pass:0, fail:0, harness_setup:0, timeout:0, unsupported:0};
  for (const {status} of rows) counts[status]++;
  const attempted = rows.length - counts.unsupported;
  return {cohort, selected:rows.length, attempted, unrun:cohort - attempted,
    semanticDenominator:counts.pass + counts.fail, ...counts};
}

// A receipt is a deterministic projection of first-attempt browser events.
// Rebuild it on audit, including row order, provenance and all denominators.
export function makeReceipt(plan, planSha256, build, indexes, events, runAttempt) {
  if (runAttempt !== undefined) assert(Number.isSafeInteger(runAttempt) && runAttempt >= 1, 'Invalid workflow attempt');
  const version = plan.version ?? 1;
  assert([1, 2, 3].includes(version), 'Unsupported Test262 plan version');
  const selected = select(plan, indexes);
  assert.equal(events.length, selected.length);
  const host = build.hostMode;
  const rows = selected.map((row, i) => {
    const {type, url, path, blob, mode, negative} = row;
    const trace = events[i];
    const base = {wpt:plan.wpt, type, url, host, path, blob, mode, negative};
    if (version >= 2) base.execution = row.execution ?? 'window';
    return {...base, trace, ...classify(row, trace)};
  });
  const receipt = {version, planSha256, manifestSha256:plan.manifestSha256, vendor:plan.vendor,
    host, build, indexes, attempt:1, totals:totals(plan.cohort, rows), rows};
  if (runAttempt !== undefined) receipt.runAttempt = runAttempt;
  return receipt;
}

function verifyReceiptInput(plan, planSha256, {bytes, sha256, build}) {
  assert.match(sha256, /^[a-f0-9]{64}$/, 'Invalid receipt SHA-256');
  assert.equal(digest(bytes), sha256, 'Changed receipt');
  let text = bytes;
  if (typeof bytes !== 'string')
    text = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(bytes);
  const data = JSON.parse(text);
  const expected = makeReceipt(plan, planSha256, build, data.indexes, data.rows.map(r => r.trace), data.runAttempt);
  assert.deepEqual(data, expected);
  const canonical = JSON.stringify(expected);
  assert(text === canonical || text === canonical + '\n', 'Non-canonical or duplicate-key receipt JSON');
  return data;
}

// Deterministically merge disjoint single-host receipts for one pinned plan and build.
export function mergeReceipts(plan, planSha256, inputs) {
  assert(Array.isArray(inputs) && inputs.length > 0, 'Expected at least one receipt to merge');
  let targetHost = null, targetBuild = null, runAttempt;
  const byShard = new Map(), seenUrls = new Set();
  for (const item of inputs) {
    const data = verifyReceiptInput(plan, planSha256, item);
    assert(['node','native'].includes(data.host), 'Invalid receipt host');
    if (targetHost === null) {
      runAttempt = data.runAttempt;
      targetHost = data.host;
      targetBuild = item.build;
    } else {
      assert.equal(data.runAttempt, runAttempt, 'Mixed workflow attempts');
      assert.equal(data.host, targetHost, 'Cannot merge receipts from different hosts');
      assert.deepEqual(item.build, targetBuild, 'Cannot merge receipts from different builds');
    }
    let offset = 0;
    for (const index of data.indexes) {
      assert(!byShard.has(index), 'Overlapping shard: ' + index);
      const shardUrls = plan.shards[index].urls;
      const shardRows = data.rows.slice(offset, offset + shardUrls.length);
      assert.equal(shardRows.length, shardUrls.length, 'Missing URLs in shard: ' + index);
      const shardEvents = shardRows.map((row, j) => {
        assert.equal(row.url, shardUrls[j], 'Row URL mismatch in shard: ' + index);
        assert(!seenUrls.has(row.url), 'Overlapping URL: ' + row.url);
        seenUrls.add(row.url);
        return row.trace;
      });
      byShard.set(index, shardEvents);
      offset += shardUrls.length;
    }
    assert.equal(offset, data.rows.length, 'Unexpected trailing rows');
  }
  const mergedIndexes = [...byShard.keys()].sort((a, b) => a - b);
  const mergedEvents = mergedIndexes.flatMap(index => byShard.get(index));
  return makeReceipt(plan, planSha256, targetBuild, mergedIndexes, mergedEvents, runAttempt);
}

export function ledger(plan, planSha256, inputs) {
  const byURL = new Map(plan.rows.map(({type, url, blob, unsupported}) =>
    [url, {wpt:plan.wpt, type, url, blob, unsupported, receipts:{}}]));
  const hosts = {}, snapshots = [];
  for (const item of inputs) {
    const data = verifyReceiptInput(plan, planSha256, item);
    if (snapshots.length) assert.equal(data.runAttempt, snapshots[0].runAttempt, 'Mixed workflow attempts');
    const {host, rows} = data;
    assert(['node','native'].includes(host));
    for (const {url, status, reason, observedPhase, observedType} of rows) {
      const row = byURL.get(url);
      assert(!row.receipts[host], 'Duplicate host/URL receipt');
      row.receipts[host] = {sha256:item.sha256, status, reason, observedPhase, observedType};
    }
    snapshots.push({sha256:item.sha256, build:item.build, indexes:data.indexes, runAttempt:data.runAttempt});
  }
  const rows = [...byURL.values()];
  for (const host of ['node','native']) {
    hosts[host] = totals(plan.cohort, rows.map(row => row.receipts[host]).filter(Boolean));
  }
  return {version:plan.version ?? 1, planSha256, hosts, snapshots, rows};
}

function readReceiptPairs(args) {
  assert(args.length && args.length % 2 === 0, 'Expected RECEIPT SHA256 pairs');
  const inputs = [];
  for (let i = 0; i < args.length; i += 2) {
    const bytes = readFileSync(args[i]);
    inputs.push({bytes, sha256:args[i+1], build:identity(JSON.parse(bytes).host)});
  }
  return inputs;
}

async function main(argv) {
  const [action, ...rest] = argv;
  if (['--map','--tests','--receipt'].includes(action)) {
    const [manifest, file, ...args] = rest;
    const map = selection(manifest);
    let output = map;
    if (action === '--receipt') {
      assert(file && args.length === 1);
      output = receipt(map, file, args[0]);
    } else {
      assert(!file);
      if (action === '--tests') output = map.rows.map(r => r.url);
    }
    console.log(JSON.stringify(output, null, 2));
    return;
  }
  assert(['--full','--verify','--run','--merge','--audit'].includes(action), 'Unknown action');
  if (action === '--full') {
    let version = 1, hasVersion = false;
    const pos = [];
    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i];
      if (arg === '--v2' || arg === '--v3') {
        assert(!hasVersion, 'Duplicate plan version option');
        version = Number(arg.slice(3)); hasVersion = true;
      } else if (arg === '--plan-version' || arg.startsWith('--plan-version=')) {
        assert(!hasVersion, 'Duplicate plan version option');
        const raw = arg === '--plan-version' ? rest[++i] : arg.slice('--plan-version='.length);
        assert(['1', '2', '3'].includes(raw), `Invalid --plan-version: ${raw}`);
        version = Number(raw); hasVersion = true;
      } else {
        assert(!arg.startsWith('--'), `Unknown option: ${arg}`);
        pos.push(arg);
      }
    }
    assert.equal(pos.length, 1, 'Expected single manifest path for --full');
    process.stdout.write(encode(full(pos[0], version)));
    return;
  }
  const [manifest, file, ...args] = rest;
  const planBytes = readFileSync(file);
  const planVersion = JSON.parse(planBytes).version;
  assert([1, 2, 3].includes(planVersion), `Unsupported Test262 plan version: ${planVersion}`);
  const plan = full(manifest, planVersion);
  const canonical = encode(plan);
  const sha256 = digest(canonical);
  assert.equal(digest(planBytes), sha256, 'Plan differs from pinned reconstruction');
  if (action === '--verify') {
    assert.equal(args.length, 0);
    const {version, cohort, modes, supported, unsupported, exclusions} = plan;
    console.log(JSON.stringify({version, sha256, cohort, modes, supported, unsupported, exclusions, shards:plan.shards.length}));
    return;
  }
  if (action === '--audit') {
    process.stdout.write(encode(ledger(plan, sha256, readReceiptPairs(args))));
    return;
  }
  if (action === '--merge') {
    const merged = mergeReceipts(plan, sha256, readReceiptPairs(args));
    const bytes = encode(merged);
    process.stdout.write(bytes);
    console.error(JSON.stringify({host:merged.host, sha256:digest(bytes),
      shards:merged.indexes.length, ...merged.totals}));
    return;
  }
  const {indexes, workers} = parseRunOptions(args, plan.shards.length);
  const rows = select(plan, indexes);
  let host = 'node';
  if (process.env.KS_HOST) {
    assert.equal(process.env.KS_HOST, 'out/ks-serve');
    host = 'native';
  }
  const build = identity(host);
  let runAttempt;
  if (process.env.GITHUB_RUN_ATTEMPT !== undefined) {
    runAttempt = parseNonNegativeInt(process.env.GITHUB_RUN_ATTEMPT, 'workflow attempt');
    assert(runAttempt > 0, 'Invalid workflow attempt');
  }
  const events = await execute(rows, process.env.KS_HOST, {workers});
  assert.deepEqual(identity(host), build);
  git(process.env.WPT_SRC, 'diff', '--quiet', 'HEAD', '--');
  const result = makeReceipt(plan, sha256, build, indexes, events, runAttempt);
  const bytes = encode(result);
  process.stdout.write(bytes);
  console.error(JSON.stringify({host, sha256:digest(bytes), shards:indexes.length, workers, ...result.totals}));
  if (result.totals.pass !== rows.length) process.exitCode = 1;
}

if (import.meta.main) await main(process.argv.slice(2));
