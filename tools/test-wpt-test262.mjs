// Synthetic records only. No checkout, browser or JavaScript test execution required.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { reconcile, variant, planShards, verifyShards, makeReceipt, ledger } from './wpt-test262.mjs';
import { classify, sourceURL } from './wpt-test262-adapter.mjs';

const url = '/synthetic.test262.strict.html';
const parse = { phase: 'parse', type: 'SyntaxError' };
const build = { hostMode: 'node', gitCommit: 'a'.repeat(40), ksEngineSha256: 'b'.repeat(64),
  hostSha256: 'c'.repeat(64), ksEngineLibrarySha256: 'd'.repeat(64) };
const map = { manifestCheck: { ok: true }, rows: [{ url, negative: parse }] };
const read = data => reconcile(map, 'node', build, data);

function record(actual = 'PASS', subtests = [{ name: 'Test', status: 'PASS' }], harness = { status: 'OK' }) {
  const unexpected = actual !== 'PASS';
  const failed = subtests.filter(s => s.status !== 'PASS').map(s => [s.name, s.status, s.message ?? null]);
  const result = { actual, theirs: 'UNLISTED', reason: null, pass: subtests.length - failed.length, failed };
  return {
    tests: [url], results: { [url]: result }, exitCode: actual === 'PASS' ? '0' : '1',
    raw: { requested: 1, truncated: false, summary: { total: 1, byOutcome: { [actual]: 1 },
      expected: Number(!unexpected), unexpectedFail: Number(unexpected), unexpectedPass: 0 },
      results: [{ test: url, expected: 'PASS', actual, unexpected, harness, subtests }] },
    summary: { build: { ...build }, manifest: { ok: true }, suite: 'wpt', freshContext: true,
      once: true, workers: 1, timeoutMs: 31000, retries: 0, wptHost: 'web-platform.test',
      coverage: { ok: true, missing: [], duplicates: [], unexpected: [] },
      total: 1, unlisted: 1, unlistedPass: Number(actual === 'PASS'), actual: { [actual]: 1 } },
  };
}

test('outer status and error text cannot prove parse or runtime exceptions', () => {
  const failure = record('FAIL', [{ name: 'Test', status: 'FAIL', message: 'Expected SyntaxError' }]);
  for (const negative of [parse, { phase: 'runtime', type: 'Test262Error' }, null]) {
    for (const data of [record(), failure]) {
      const { rows: [row] } = reconcile({ ...map, rows: [{ url, negative }] }, 'node', build, data);
      assert.equal(row.outerEvidence, 'wrapper-subtest');
      assert.equal(row.result.actual, data.results[url].actual);
      assert.deepEqual(row.negative, negative);
      assert.equal(row.observedPhase, negative ? 'unknown' : null);
      assert.equal(row.observedType, null);
      assert.equal(row.innerReporter, 'unobserved');
    }
  }
});

test('missing harness, timeout and empty or unfamiliar subtests remain distinguishable', () => {
  assert.deepEqual(read(record('ERROR', [], null)).evidenceCounts, { 'no-harness-result': 1 });
  assert.deepEqual(read(record('TIMEOUT', [], { status: 'TIMEOUT' })).counts, { TIMEOUT: 1 });
  assert.equal(read(record('TIMEOUT', [], { status: 'TIMEOUT' })).rows[0].outerEvidence, 'harness-incomplete');
  for (const tests of [[], [{ name: 'Other', status: 'PASS' }]]) {
    const result = read(record('PASS', tests));
    assert.equal(result.counts.PASS, 1);
    assert.deepEqual(result.evidenceCounts, { 'unexpected-subtests': 1 });
  }
});

test('require the requested host, source commit, engine, library and host hashes', () => {
  for (const field of Object.keys(build)) {
    const data = record();
    data.summary.build[field] = 'different';
    assert.throws(() => read(data), assert.AssertionError, field);
  }
  assert.throws(() => reconcile(map, 'native', build, record()), assert.AssertionError);
  const native = { ...build, hostMode: 'native' };
  const data = record();
  Object.assign(data.summary, { build: native, wptHost: 'localhost', alternateHost: '127.0.0.1',
    nativeLimitations: { skippedHttpsCount: 0, loadingPolicyPreserved: true } });
  reconcile(map, 'native', native, data);
  data.summary.nativeLimitations.loadingPolicyPreserved = false;
  assert.throws(() => reconcile(map, 'native', native, data), assert.AssertionError);
});

test('reject incomplete, duplicate, retried or inconsistent evidence', () => {
  for (const change of [
    d => d.tests.push(url), d => d.raw.results.push(d.raw.results[0]), d => delete d.results[url],
    d => d.raw.truncated = true, d => d.raw.results[0].attempts = 2, d => d.summary.retries++,
    d => d.raw.results[0].rerun = true, d => d.raw.results[0].originalActual = 'TIMEOUT',
    d => d.summary.once = false, d => d.summary.freshContext = false, d => d.summary.workers++,
    d => d.summary.timeoutMs++, d => d.summary.manifest.ok = false, d => d.summary.actual.PASS++,
    d => d.raw.summary.byOutcome.PASS++, d => d.results[url].pass--, d => d.exitCode = '1',
    d => d.raw.results[0].test += '?variant', d => d.raw.results[0].actual = 'FAIL',
  ]) {
    const data = record();
    change(data);
    assert.throws(() => read(data), assert.AssertionError, String(change));
  }
});

function sample(name, suffix = '.test262.html', {flags = [], features = [], includes = [], negative = null, apis = []} = {}) {
  return variant(name + '.js', 'a'.repeat(40), [name + suffix, {}], [flags, features, includes, negative, apis]);
}

const classic = sample('script');
const strict = sample('strict', '.test262.strict.html', {flags:['onlyStrict'], negative:parse});
const resolution = {phase:'resolution', type:'SyntaxError'};
const moduleRow = sample('module', '.test262-module.html', {flags:['module'], negative:resolution});
const skipped = sample('raw', undefined, {flags:['raw']});

function trace(row, type = null, report = 0) {
  let errors = [], outer = 0;
  if (type) errors = [{setup:false, type}];
  if (report !== 0) outer = 1;
  return {reports:[report], completion:{status:0,tests:[['Test',outer]]}, child:{started:true,errors},
    scripts:['/resources/testharness.js', '/resources/testharnessreport.js',
      '/resources/test262/test262-reporter.js', '/resources/test262/test262-provider.js',
      ...row.harness.map(p => '/' + p), sourceURL(row)], failed:[], resources:[], phases:[]};
}

test('map the wrapper actually served and retain flags, harness order and nested include paths', () => {
  const row = sample('gen', undefined, {flags:['generated','noStrict','async'], features:['cross-realm'],
    includes:['sm/non262-Date-shell.js','propertyHelper.js']});
  assert.equal(row.mode, 'script');
  assert.deepEqual(row.features, ['cross-realm']);
  assert.deepEqual(row.flags, ['generated','noStrict','async']);
  assert.deepEqual(row.harness, ['assert.js','sta.js',...row.includes,'doneprintHandle.js']
    .map(name => 'third_party/test262/harness/' + name));
  assert.equal(sourceURL(strict), '/strict.test262.strict.js');
  assert.equal(sourceURL(moduleRow), '/module.js');
  assert.deepEqual(moduleRow.negative, resolution);
  assert.throws(() => sample('wrong', undefined, {flags:['onlyStrict']}));
  assert.throws(() => sample('wrong', '.test262.strict.html', {flags:['module']}));
});

test('record explicit capability limits without turning a language feature into a skip', () => {
  assert.equal(sample('temporal', undefined, {features:['Temporal']}).unsupported, null);
  for (const [options, reason] of [
    [{flags:['raw']}, 'raw-with-wrapper-harness'], [{flags:['CanBlockIsFalse']}, 'blocking-mode'],
    [{apis:['agent']}, 'agents'], [{features:['IsHTMLDDA']}, 'IsHTMLDDA'],
    [{features:['host-gc-required']}, 'host-gc'], [{apis:['AbstractModuleSource']}, 'AbstractModuleSource'],
    [{flags:['future']}, 'unknown-flag'], [{negative:resolution}, 'negative-metadata'],
  ]) assert.equal(sample('x', undefined, options).unsupported, reason);
  assert.equal(sample('third_party/test262/harness/assert').unsupported, 'harness-source');
  assert.equal(classify(skipped, null).status, 'unsupported');
  assert.throws(() => classify(skipped, trace(skipped)));
});

test('an exception matching the type in the wrong phase cannot pass even with outer PASS', () => {
  const event = trace(strict, 'SyntaxError');
  assert.equal(classify(strict, event).reason, 'wrong-phase');
  const runtime = {...strict, negative:{phase:'runtime', type:'SyntaxError'}};
  assert.equal(classify(runtime, event).status, 'pass');
  event.failed.push(event.scripts.pop());
  assert.equal(classify(runtime, event).reason, 'wrong-phase');
  assert.equal(classify(strict, event).status, 'pass');
  assert.equal(classify({...strict, negative:{...parse, phase:'early'}}, event).status, 'pass');
  event.child.errors[0].type = 'TypeError';
  assert.equal(classify(strict, event).reason, 'wrong-type');
});

test('module target parse, dependency parse, link and evaluation are distinct', () => {
  const e = trace(moduleRow, 'SyntaxError');
  e.phases.push('resolution');
  assert.equal(classify(moduleRow, e).status, 'pass');
  e.failed.push('/dependency.js');
  assert.equal(classify(moduleRow, e).status, 'pass');
  e.phases = ['evaluation','resolution'];
  assert.equal(classify(moduleRow, e).reason, 'wrong-phase');
  e.phases = ['resolution'];
  e.failed.push(e.scripts.pop());
  assert.equal(classify(moduleRow, e).observedPhase, 'parse');
  assert.equal(classify(moduleRow, e).reason, 'wrong-phase');
  e.phases = ['fetch'];
  assert.equal(classify(moduleRow, e).status, 'harness_setup');
});

test('a normal internal assertion, a failed assertion and a required Test262Error differ', () => {
  const negative = {...classic, negative:{phase:'runtime',type:'Test262Error'}};
  assert.equal(classify(classic, trace(classic)).status, 'pass');
  assert.equal(classify(classic, trace(classic, 'Test262Error', 1)).reason, 'assertion');
  assert.equal(classify(negative, trace(negative, 'Test262Error')).status, 'pass');
  assert.equal(classify(negative, trace(negative, null, 1)).reason, 'missing-throw');
  assert.equal(classify(negative, trace(negative, 'RangeError', 2)).reason, 'wrong-type');
  assert.equal(classify(classic, trace(classic, 'RangeError', 2)).reason, 'unexpected-throw');
});

test('missing includes, setup exceptions and incomplete reports never count as semantic passes', () => {
  for (const edit of [e => e.scripts.shift(), e => e.resources.push('/bad.js'), e => e.reports.push(0),
    e => e.child.errors.push({type:'TypeError',setup:true}), e => e.child.started = false,
    e => e.completion.tests[0][0] = 'Other', e => e.completion.status = 1, e => e.reports[0] = 2]) {
    const event = trace(classic);
    edit(event);
    assert.equal(classify(classic, event).status, 'harness_setup');
  }
  assert.equal(classify(classic, {problem:'timeout'}).status, 'timeout');
});

const rows = [classic, strict, moduleRow, skipped];
const shards = planShards(rows, [[classic.url, skipped.url]], 1);
test('shard membership is independent of traversal order and covers every URL exactly once', () => {
  verifyShards(rows, shards);
  assert.deepEqual(shards, planShards([...rows].reverse(), [[classic.url, skipped.url]], 1));
  assert.throws(() => planShards([...rows,classic]));
  assert.throws(() => planShards(rows, [[strict.url], [strict.url]]));
  assert.throws(() => planShards(rows, [['/unknown']]));
  assert.throws(() => verifyShards(rows, shards.slice(0, -1)));
  assert.throws(() => verifyShards(rows, [...shards, {...shards[1], index:3}]));
  assert.throws(() => verifyShards(rows, [{...shards[0], sha256:'stale'}, ...shards.slice(1)]));
});

const plan = {rows, shards, wpt:'a'.repeat(40), cohort:rows.length, vendor:'b'.repeat(40), manifestSha256:'c'.repeat(64)};
const pin = 'e'.repeat(64);
function input(hostMode, edit = () => {}) {
  const identity = {...build, hostMode, tree:'d'.repeat(40)};
  const receipt = makeReceipt(plan, pin, identity, [0], [trace(classic),null]);
  edit(receipt);
  const bytes = Buffer.from(JSON.stringify(receipt));
  return {bytes, sha256:createHash('sha256').update(bytes).digest('hex'), build:identity};
}

test('ledger keeps both hosts separate, unsupported and unselected rows out of pass denominator', () => {
  const node = input('node'), native = input('native');
  const result = ledger(plan, pin, [node,native]);
  assert.deepEqual(result.hosts.node, {cohort:4,selected:2,attempted:1,unrun:3,semanticDenominator:1,
    pass:1,fail:0,harness_setup:0,timeout:0,unsupported:1});
  assert.equal(result.rows[0].wpt, plan.wpt);
  assert.deepEqual(Object.keys(result.rows[0].receipts), ['node','native']);
  assert.deepEqual(result.rows[1].receipts, {});
  assert.equal(ledger(plan, pin, [node]).hosts.native.unrun, 4);
  assert.throws(() => ledger(plan, pin, [node,node]));
  assert.throws(() => makeReceipt(plan, pin, build, [0], [trace(classic)]));
});

test('audit recomputes phase, status, plan, commit, selection, counts and raw digest', () => {
  for (const edit of [r => r.rows.reverse(), r => r.rows.pop(), r => r.rows[0].status = 'fail',
    r => r.rows[0].trace.child.started = false, r => r.rows[0].observedPhase = 'parse',
    r => r.rows[0].blob = 'wrong', r => r.totals.pass++, r => r.rows[0].url += '?other',
    r => r.rows[0].type = 'testharness', r => r.rows[0].wpt = 'stale', r => r.planSha256 = 'stale',
    r => r.build = {...r.build, tree:'other'}, r => r.host = 'native', r => r.attempt++])
    assert.throws(() => ledger(plan, pin, [input('node', edit)]), String(edit));
  assert.throws(() => ledger(plan, pin, [{...input('node'), sha256:'stale'}]));
});
