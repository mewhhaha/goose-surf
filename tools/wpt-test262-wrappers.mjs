// Selection and receipt only. test/wpt-suite.mjs owns all browser execution.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildIds, detectCoverage, ROOT, sha256File, verifySuiteManifest } from '../test/manifest.mjs';

const json = path => JSON.parse(readFileSync(path, 'utf8'));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

function selection(manifest) {
  const { WPT_SRC: checkout, KITESURF_SRC: upstream } = process.env;
  assert.ok(checkout && upstream && manifest, 'Set WPT_SRC and KITESURF_SRC and supply MANIFEST.json');
  verifySuiteManifest('wpt', { upstream, checkout, strict: true });
  const mapper = fileURLToPath(new URL('./wpt-test262-pilot.mjs', import.meta.url));
  const map = JSON.parse(execFileSync(process.execPath, [mapper, '--map', checkout, manifest]));
  assert.equal(map.comparisonEngine, null);
  assert.equal(map.rows.length, 6);
  assert.equal(new Set(map.rows.map(r => r.url)).size, 6);
  // The mapper reads immutable Git blobs. The official server reads the worktree.
  git(checkout, 'diff', '--quiet', 'HEAD', '--', ...map.rows.map(r => r.path),
    ...map.defaultIncludes.map(r => r.path), 'resources/test262', 'resources/testharness.js',
    'resources/testharnessreport.js', 'tools/serve/serve.py', 'tools/manifest/test262.py');
  git(upstream, 'diff', '--quiet', 'HEAD', '--', 'scripts/wpt-exec.mjs', 'scripts/wpt-shared.mjs',
    'scripts/wpt-testdriver.mjs', 'scripts/wpt-ref-cache.mjs');
  return map;
}

function outerEvidence({ harness, subtests }) {
  if (!harness) return 'no-harness-result';
  if (harness.status !== 'OK') return 'harness-incomplete';
  if (subtests?.length !== 1 || subtests[0].name !== 'Test') return 'unexpected-subtests';
  return 'wrapper-subtest';
}

function receipt(map, host, rawPath) {
  assert.ok(['node', 'native'].includes(host));
  const { TESTS, RESULTS, SUMMARY } = process.env;
  const summary = json(SUMMARY), results = json(RESULTS), raw = json(rawPath);
  const urls = map.rows.map(r => r.url);
  assert.deepEqual(json(TESTS), urls);
  assert.equal(summary.suite, 'wpt');
  assert.ok(summary.manifest.ok && summary.coverage.ok && summary.once && summary.freshContext);
  assert.equal(summary.timeoutMs, 31000);
  assert.equal(summary.workers, 1);
  assert.equal(summary.retries, 0);
  assert.equal(summary.total, urls.length);
  assert.equal(summary.unlisted, urls.length);
  assert.equal(summary.wptHost, host === 'native' ? 'localhost' : 'web-platform.test');
  if (host === 'native') assert.ok(summary.nativeLimitations.loadingPolicyPreserved);
  const build = buildIds({ hostPath: host === 'native' ? 'out/ks-serve' : null });
  assert.ok(build.gitCommit && build.ksEngineSha256 && build.hostSha256);
  assert.deepEqual(summary.build, build);
  const rows = joinReports(map.rows, raw, results);
  return { wpt: map.wpt, vendor: map.vendor, manifestSha256: map.manifestSha256,
    defaultIncludes: map.defaultIncludes, build, tree: git(ROOT, 'rev-parse', 'HEAD^{tree}'), attempt: 1,
    sha256: { tests: sha256File(TESTS), results: sha256File(RESULTS), summary: sha256File(SUMMARY),
      raw: sha256File(rawPath) }, rows };
}

function joinReports(cases, raw, results) {
  const urls = cases.map(r => r.url);
  assert.equal(raw.truncated, false);
  assert.equal(raw.requested, urls.length);
  assert.ok(detectCoverage(urls, raw.results.map(r => r.test)).ok);
  assert.ok(detectCoverage(urls, Object.keys(results)).ok);
  return cases.map(row => {
    const report = raw.results.find(r => r.test === row.url);
    const result = results[row.url];
    assert.equal(result.theirs, 'UNLISTED');
    assert.equal(report.actual, result.actual);
    const subtests = report.subtests ?? [];
    assert.equal(subtests.filter(s => s.status === 'PASS').length, result.pass);
    assert.deepEqual(subtests.filter(s => s.status !== 'PASS').map(s => [s.name, s.status, s.message ?? null]),
      result.failed);
    return { ...row, result, outerEvidence: outerEvidence(report), harness: report.harness, subtests,
      innerReporter: 'unobserved', observedPhase: row.negative ? 'unknown' : null, observedType: null };
  });
}

const [action, manifest, host, rawPath] = process.argv.slice(2);
if (action === '--self-test') {
  const harness = { status: 'OK' };
  assert.equal(outerEvidence({}), 'no-harness-result');
  assert.equal(outerEvidence({ harness: { status: 'TIMEOUT' } }), 'harness-incomplete');
  assert.equal(outerEvidence({ harness, subtests: [] }), 'unexpected-subtests');
  assert.equal(outerEvidence({ harness, subtests: [{ name: 'Other' }] }), 'unexpected-subtests');
  const cases = [{ url: '/synthetic', negative: { phase: 'parse', type: 'SyntaxError' } }];
  const failed = { name: 'Test', status: 'FAIL', message: 'Expected SyntaxError' };
  const report = { test: '/synthetic', actual: 'FAIL', harness, subtests: [failed] };
  const raw = { requested: 1, truncated: false, results: [report] };
  const results = { '/synthetic': { actual: 'FAIL', theirs: 'UNLISTED', pass: 0,
    failed: [['Test', 'FAIL', failed.message]] } };
  const [row] = joinReports(cases, raw, results);
  assert.equal(row.outerEvidence, 'wrapper-subtest');
  assert.equal(row.result.actual, 'FAIL');
  assert.equal(row.observedPhase, 'unknown');
  assert.equal(row.observedType, null);
  assert.throws(() => joinReports(cases, raw, {}), assert.AssertionError);
  assert.throws(() => joinReports(cases, { ...raw, results: [report, report] }, results), assert.AssertionError);
  assert.throws(() => joinReports(cases, { ...raw, truncated: true }, results), assert.AssertionError);
  console.log('Synthetic receipt checks verified. Zero browser runs.');
} else if (action === '--tests' || action === '--receipt') {
  const map = selection(manifest);
  const output = action === '--tests' ? map.rows.map(r => r.url) : receipt(map, host, rawPath);
  console.log(JSON.stringify(output, null, 2));
} else {
  throw new Error('Expected --self-test, --tests MANIFEST.json or --receipt MANIFEST.json HOST HTTP_REPORT');
}
