// Offline by default. WPT_SRC also exercises the real loopback wrapper handlers.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFileSync, spawn } from 'node:child_process';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  reconcile, variant, planShards, verifyShards, makeReceipt, ledger,
  parseShardSelection, parseRunOptions, mergeReceipts,
} from './wpt-test262.mjs';
import { classify, sourceURL, workerURL, observe, runPool, runWorker, MAX_WORKERS } from './wpt-test262-adapter.mjs';
import { SharedMemory, waitTimeout } from '../host/shared-memory.mjs';
import { ROOT } from '../test/manifest.mjs';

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

test('shard range and run option parsing supports ranges, --start/--count, --all and --workers', () => {
  assert.deepEqual(parseShardSelection(['0', '1'], 423), [0, 1]);
  assert.deepEqual(parseShardSelection(['2', '0'], 423), [2, 0]);
  assert.deepEqual(parseShardSelection(['0..3'], 423), [0, 1, 2, 3]);
  assert.deepEqual(parseShardSelection(['0', '2..4', '422'], 423), [0, 2, 3, 4, 422]);

  assert.deepEqual(parseRunOptions(['0', '1'], 423), {indexes:[0, 1], workers:1});
  assert.deepEqual(parseRunOptions(['--workers', '4', '0..2'], 423), {indexes:[0, 1, 2], workers:4});
  assert.deepEqual(parseRunOptions(['--workers=4', '--start=0', '--count=3'], 423), {indexes:[0, 1, 2], workers:4});
  assert.deepEqual(parseRunOptions(['--start', '420', '--count', '3'], 423), {indexes:[420, 421, 422], workers:1});
  assert.deepEqual(parseRunOptions(['--all', '--workers', String(MAX_WORKERS)], 5), {
    indexes:[0, 1, 2, 3, 4], workers:MAX_WORKERS,
  });

  for (const bad of [
    ['--start', '420', '--count', '10'], ['--start=0', '--count=424'], ['--count=', '--start=0'],
    ['--start=0', '--start=1', '--count=2'], ['--start=1', '--count=2', '--count=3'],
    ['--all', '--start=0', '--count=1'], ['--all='], ['0..'], ['..3'], ['9007199254740992'],
    [], ['0', '0'], ['0..2', '2..3'], ['3..1'], ['423'], ['0..423'], ['-1'], ['1.5'], ['abc'], [''],
    ['--start', '0'], ['--count', '5'], ['--start', '423', '--count', '1'], ['--start', '0', '--count', '0'],
    ['--start', '0', '--count', '2', '3'], ['--start', '0', '--count', '2', '--all'], ['--all', '0'],
    ['--workers', '0', '0'], ['--workers', String(MAX_WORKERS + 1), '0'], ['--workers', 'abc', '0'],
    ['--workers'], ['--workers', '2', '--workers', '3', '0'], ['--unknown', '0'], ['--all', '--all'],
  ]) {
    assert.throws(() => parseRunOptions(bad, 423), assert.AssertionError, JSON.stringify(bad));
  }
});

test('parallel worker pool preserves exact row order, skips unsupported rows and matches single-worker receipts', async () => {
  const poolRows = [classic, skipped, strict, moduleRow, sample('extra')];
  const makeTrace = row => {
    if (row === strict) {
      const e = trace(strict, 'SyntaxError');
      e.failed.push(e.scripts.pop());
      return e;
    }
    if (row === moduleRow) {
      const e = trace(moduleRow, 'SyntaxError');
      e.phases.push('resolution');
      return e;
    }
    return trace(row);
  };
  const delays = new Map([[classic, 18], [strict, 3], [moduleRow, 12], [poolRows[4], 1]]);
  const run = async workers => {
    const startedWorkers = new Set();
    const events = await runPool(poolRows, workers, async (workerId, next, record) => {
      startedWorkers.add(workerId);
      for (let item = next(); item; item = next()) {
        assert.equal(item.row.unsupported, null);
        await new Promise(resolve => setTimeout(resolve, delays.get(item.row) ?? 0));
        record(item.index, makeTrace(item.row));
      }
    });
    return {events, startedWorkers};
  };

  const single = await run(1);
  assert.equal(single.startedWorkers.size, 1);
  assert.equal(single.events[1], null);

  const poolShards = planShards(poolRows, [poolRows.map(r => r.url)], 128);
  const poolPlan = {...plan, rows:poolRows, shards:poolShards, cohort:poolRows.length};
  const identity = {...build, hostMode:'node', tree:'d'.repeat(40)};
  const baseline = JSON.stringify(makeReceipt(poolPlan, pin, identity, [0], single.events));

  for (const w of [2, 4, 8]) {
    const multi = await run(w);
    assert.equal(multi.startedWorkers.size, Math.min(w, 4));
    assert.deepEqual(multi.events, single.events);
    assert.equal(JSON.stringify(makeReceipt(poolPlan, pin, identity, [0], multi.events)), baseline);
  }

  let invoked = 0;
  const onlySkipped = await runPool([skipped, skipped], 4, async () => { invoked++; });
  assert.deepEqual(onlySkipped, [null, null]);
  assert.equal(invoked, 0);

  for (const bad of [0, -1, 1.5, MAX_WORKERS + 1, Number.NaN]) {
    await assert.rejects(() => runPool(poolRows, bad, async () => {}), assert.AssertionError, String(bad));
  }
});

test('hostile thrown values cannot fake a matching constructor or suppress the error', () => {
  const parent = {};
  const types = runInNewContext(`
    const window = {}, handlers = {};
    function addEventListener(name, fn) { handlers[name] = fn; }
    (${observe})();
    window.test262Setup = () => {};
    window.test262Setup();
    Array.prototype.push = () => { throw null };
    const hostile = {get name() { throw null }, get constructor() { throw null }};
    for (const error of [hostile, Object.create(null), null, undefined, 0, 'TypeError',
      {constructor:{name:'TypeError'}}, new (class TypeError {})(), new TypeError()]) {
      handlers.error({target:window, error});
    }
    handlers.unhandledrejection({reason:new Proxy({}, {getPrototypeOf() { throw null }})});
    window.__surf262.errors.map(e => e.type)
  `, {parent, top:parent});
  const negative = {...classic, negative:{phase:'runtime', type:'TypeError'}};
  assert.equal(types.length, 10);
  for (const [i, type] of types.entries()) {
    const event = trace(classic);
    event.child.errors = [{type, setup:false}];
    assert.equal(classify(classic, event).reason, 'unexpected-throw');
    assert.equal(classify(negative, event).status === 'pass', i === 8);
  }
});

test('raw wrappers run without init scripts and detaching releases pending worker commands', async () => {
  const handlers = new Map(), commands = [], injected = [];
  const cdp = {
    on(event, fn) { handlers.set(event, fn); },
    off(event, fn) { assert.equal(handlers.get(event), fn); handlers.delete(event); },
    async send(method) { commands.push(method); },
  };
  const host = {
    child:{exitCode:null, signalCode:null}, stop() {},
    browser:{
      isConnected:() => true, close() {},
      newPage() {
        return {
          setDefaultTimeout() {}, on() {}, close() {},
          context:() => ({newCDPSession:() => cdp}),
          addInitScript(fn) { injected.push(fn); },
          goto(url) {
            if (url.includes('raw')) {
              assert.deepEqual(injected, []);
              assert.deepEqual(commands, ['Debugger.enable', 'Runtime.enable']);
            } else {
              const sessionId = 'worker';
              handlers.get('Target.attachedToTarget')({sessionId, targetInfo:{type:'worker'}});
              handlers.get('Target.detachedFromTarget')({sessionId});
            }
            return null;
          },
        };
      },
    },
  };
  const rows = [{...sample('raw'), execution:'raw'}, {...sample('worker'), execution:'worker'}];
  const events = await runPool(rows, 1, (_, next, record, signal) =>
    runWorker(next, record, signal, '', async () => host));
  assert.deepEqual(events, [{problem:'navigation'}, {problem:'navigation'}]);
  assert(commands.includes('Target.sendMessageToTarget'));
  assert(!commands.includes('Kitesurf.setGcBinding'));
  assert(![...handlers.keys()].some(event => event.startsWith('Target.')));
});

test('each timeout, transport failure or failed close recycles only for the next URL', async () => {
  const visits = [], stopped = [];
  let started = 0;
  async function startHost() {
    const id = ++started;
    return {
      child:{exitCode:null, signalCode:null}, stop() { stopped.push(id); },
      browser:{
        isConnected:() => true, close:async () => {},
        async newPage() {
          return {
            setDefaultTimeout() {}, on() {}, addInitScript() {},
            context:() => ({newCDPSession:() => ({on() {}, send() {}})}),
            goto(url) {
              visits.push([id, url]);
              if (id === 1) throw {get name() { throw null }, get message() { throw null }};
              if (id === 2) throw new DOMException('timeout', 'TimeoutError');
              return null;
            },
            close() { if (id === 3) throw Object.create(null); },
          };
        },
      },
    };
  }
  const inputs = ['a','b','c','d','e'].map(name => sample(name));
  const events = await runPool(inputs, 1, (_, next, record, signal) =>
    runWorker(next, record, signal, '', startHost));
  assert.deepEqual(events.map(e => e.problem), ['transport','timeout','navigation','navigation','navigation']);
  assert.deepEqual(visits, inputs.map((row, i) => [Math.min(i + 1, 4), row.url]));
  assert.deepEqual(stopped, [1,2,3,4]);
});

test('pool abort waits for sibling cleanup and releases signal listeners', async () => {
  const before = process.listenerCount('SIGINT');
  let cleaned = false;
  await assert.rejects(runPool([classic, strict], 2, async (id, next, record, signal) => {
    if (id === 1) throw new Error('startup failed');
    await new Promise(resolve => signal.addEventListener('abort', resolve, {once:true}));
    await new Promise(resolve => setImmediate(resolve));
    cleaned = true;
  }), /startup failed/);
  assert(cleaned);
  assert.equal(process.listenerCount('SIGINT'), before);
});

test('mergeReceipts deterministically combines disjoint batches and rejects tampering, overlap or mixed builds', () => {
  const hashBytes = bytes => createHash('sha256').update(bytes).digest('hex');
  const strictPass = trace(strict, 'SyntaxError');
  strictPass.failed.push(strictPass.scripts.pop());
  const modPass = trace(moduleRow, 'SyntaxError');
  modPass.phases.push('resolution');
  const shardEvents = new Map([
    [0, [trace(classic), null]],
    [1, [modPass]],
    [2, [strictPass]],
  ]);
  const makeBatch = (hostMode, indexes, {edit = () => {}, buildOverrides = {}, rawEdit = null} = {}) => {
    const identity = {...build, hostMode, tree:'d'.repeat(40), webSha256:'1'.repeat(64),
      frameSha256:'2'.repeat(64), ...buildOverrides};
    const receipt = makeReceipt(plan, pin, identity, indexes, indexes.flatMap(i => structuredClone(shardEvents.get(i))));
    edit(receipt);
    let raw = JSON.stringify(receipt) + '\n';
    if (rawEdit) raw = rawEdit(raw);
    const bytes = Buffer.from(raw);
    return {bytes, sha256:hashBytes(bytes), build:identity};
  };

  const nodeA = makeBatch('node', [2, 0]);
  const nodeB = makeBatch('node', [1]);
  const mergedAB = mergeReceipts(plan, pin, [nodeA, nodeB]);
  const mergedBA = mergeReceipts(plan, pin, [nodeB, nodeA]);
  assert.equal(JSON.stringify(mergedAB), JSON.stringify(mergedBA));
  assert.deepEqual(mergedAB.indexes, [0, 1, 2]);
  assert.deepEqual(mergedAB.totals, {
    cohort:4, selected:4, attempted:3, unrun:1, semanticDenominator:3,
    pass:3, fail:0, harness_setup:0, timeout:0, unsupported:1,
  });

  // Single batch canonicalizes non-ascending shard order.
  const canonicalA = mergeReceipts(plan, pin, [nodeA]);
  assert.deepEqual(canonicalA.indexes, [0, 2]);

  // Merged receipts audit cleanly alongside the other host.
  const nativeAll = makeBatch('native', [0, 1, 2]);
  const mergedBytes = Buffer.from(JSON.stringify(mergedAB) + '\n');
  const audited = ledger(plan, pin, [
    {bytes:mergedBytes, sha256:hashBytes(mergedBytes), build:nodeA.build},
    nativeAll,
  ]);
  assert.equal(audited.hosts.node.attempted, 3);
  assert.equal(audited.hosts.native.attempted, 3);

  // Reject empty, mixed host, mixed build, overlapping shards, bad digest, missing rows,
  // retry spoofing, tampered trace, and duplicate JSON keys.
  assert.throws(() => mergeReceipts(plan, pin, []));
  assert.throws(() => mergeReceipts(plan, pin, [nodeA, makeBatch('native', [1])]), /different hosts/);
  for (const field of ['gitCommit', 'tree', 'ksEngineSha256', 'hostSha256', 'webSha256', 'frameSha256']) {
    const other = makeBatch('node', [1], {buildOverrides:{[field]:'f'.repeat(field === 'gitCommit' || field === 'tree' ? 40 : 64)}});
    assert.throws(() => mergeReceipts(plan, pin, [nodeA, other]), /different builds/, field);
  }
  assert.throws(() => mergeReceipts(plan, pin, [nodeA, makeBatch('node', [0, 1])]), /Overlapping shard/);
  assert.throws(() => mergeReceipts(plan, pin, [nodeA, nodeA]), /Overlapping shard/);
  assert.throws(() => mergeReceipts(plan, pin, [{...nodeA, sha256:'0'.repeat(64)}]), /Changed receipt/);

  for (const edit of [
    r => r.rows.pop(),
    r => r.rows.reverse(),
    r => r.attempt = 2,
    r => r.retried = true,
    r => r.rows[0].retried = true,
    r => r.rows[0].trace.retried = true,
    r => r.rows[0].trace.attempts = 2,
    r => r.rows[0].trace.child.started = false,
    r => r.rows[0].trace.child.started = 1,
    r => r.rows[0].trace.child.attempt = 2,
    r => r.rows[0].trace.completion.tests[0].push(0),
    r => r.rows[0].trace.completion.retried = true,
    r => r.rows[0].trace.scripts.push({attempt:2}),
    r => r.rows[0].status = 'fail',
    r => r.planSha256 = '0'.repeat(64),
  ]) {
    assert.throws(() => mergeReceipts(plan, pin, [makeBatch('node', [0], {edit})]), String(edit));
  }

  const rerun = makeBatch('node', [1], {edit:r => r.runAttempt = 2});
  assert.equal(mergeReceipts(plan, pin, [rerun]).runAttempt, 2);
  assert.throws(() => mergeReceipts(plan, pin, [nodeA, rerun]), /Mixed workflow attempts/);
  assert.throws(() => ledger(plan, pin, [nodeA, rerun]), /Mixed workflow attempts/);
  for (const edit of [r => r.runAttempt = 0, r => r.rows[0].trace.child.errors[0].setup = 0,
    r => r.rows[0].trace.child.errors[0].attempt = 2, r => r.rows[0].trace.child.errors[0].type = 'TypeError']) {
    assert.throws(() => mergeReceipts(plan, pin, [makeBatch('node', [1], {edit})]));
  }
  const dupKeyBatch = makeBatch('node', [1], {rawEdit:raw => raw.replace('"attempt":1', '"attempt":2,"attempt":1')});
  assert.throws(() => mergeReceipts(plan, pin, [dupKeyBatch]), /Non-canonical or duplicate-key/);
});

test('scheduled Test262 CI workflow is non-blocking, pinned and wired to merge and unified ledger', () => {
  const text = readFileSync(join(ROOT, '.github/workflows/wpt-test262-scheduled.yml'), 'utf8');
  for (const block of text.matchAll(/^        run: \|\n((?:          .*\n|\n)+)/gm))
    assert.doesNotMatch(block[1], /\$\{\{/);
  for (const line of text.split('\n').filter(line => /^          (name|pattern): test262-/.test(line)))
    assert.match(line, /github.run_attempt/);
  const matrix = text.split(`python3 - <<'PY' >> "$GITHUB_OUTPUT"\n`)[1]
    .split('\n          PY')[0].replace(/^          /gm, '');
  const generate = (overrides = {}) => execFileSync('python3', ['-I', '-c', matrix], {
    env:{...process.env, INPUT_START:'0', INPUT_COUNT:'423', INPUT_BATCH:'36',
      INPUT_HOSTS:'both', INPUT_WORKERS:'4', ...overrides}, encoding:'utf8', stdio:'pipe',
  });
  const {include} = JSON.parse(generate().split('matrix=')[1]);
  for (const host of ['node', 'native'])
    assert.deepEqual(parseShardSelection(include.filter(b => b.host === host).map(b => b.range), 423),
      parseRunOptions(['--all'], 423).indexes);
  for (const options of [{INPUT_START:'1'}, {INPUT_BATCH:'1'}, {INPUT_HOSTS:'other'}, {INPUT_WORKERS:'0'}])
    assert.throws(() => generate(options));
  assert.match(text, /^on:\n[\s\S]*?\bschedule:\n[\s\S]*?\bworkflow_dispatch:/m);
  assert.doesNotMatch(text, /^\s+pull_request:/m);
  assert.doesNotMatch(text, /^\s+push:/m);
  assert.match(text, /permissions:\n\s+contents:\s+read/);
  for (const pinValue of [
    'ed5a113c628a2fe255aad1861b2b6e6c230b1817',
    '7c050cb21480ae52cc9a811806bcdf9bc76f69be',
    'eafdc124a9e848c038ea79d281224b6189eb3ace8736a6077d58e754c482bfe4',
    '37bed5adea85d457f319bb4b913da8b6b07346fb29949aa220ab06dabf4d1bf6',
  ]) {
    assert.ok(text.includes(pinValue), `Workflow missing pin ${pinValue}`);
  }
  const uses = [...text.matchAll(/uses:\s*([^\s#]+)/g)].map(m => m[1]);
  assert.ok(uses.length >= 6);
  for (const action of uses) {
    assert.match(action, /@[a-f0-9]{40}$/, `Action not pinned by commit SHA: ${action}`);
  }
  for (const token of [
    'path: out/wpt', 'path: out/kitesurf', '--workers', '--merge', '--audit',
    'tools/wpt-ledger.py', '--test262-plan', 'tools/wpt-conformance.py', '--current-tree', '--verify',
    'out/ks-serve',
  ]) {
    assert.ok(text.includes(token), `Workflow missing ${token}`);
  }
});

test('merged and split Test262 batch receipts ingest byte-identically into wpt-ledger and wpt-conformance', () => {
  const dir = mkdtempSync(join(tmpdir(), 'test-wpt-test262-ledger-'));
  try {
    const hashBytes = bytes => createHash('sha256').update(bytes).digest('hex');
    const copy = rel => {
      const dest = join(dir, rel);
      mkdirSync(dirname(dest), {recursive:true});
      copyFileSync(join(ROOT, rel), dest);
    };
    for (const rel of [
      'tools/wpt-ledger.py', 'tools/wpt-conformance.py', 'tools/wpt-non-automatic.py',
      'tools/wpt-shards.py', 'tools/print-ledger.py', 'tools/manual_wpt.py', 'tools/manual-wpt-batches.json', 'tools/aam_wpt.py',
      'test/scorecard-manifest.json', 'test/wpt-suite.mjs', 'test/wpt-sites.json', 'docs/wpt-conformance/summary.json',
    ]) copy(rel);

    const wptPin = JSON.parse(readFileSync(join(ROOT, 'test/scorecard-manifest.json'), 'utf8')).revisions.wpt;
    const blobFor = s => createHash('sha256').update(s).digest('hex').slice(0, 40);
    const r0 = variant('infrastructure/test262/basic.js', blobFor('r0'),
      ['infrastructure/test262/basic.test262.html', {}], [[], [], [], null, []]);
    const r1 = variant('third_party/test262/test/strict.js', blobFor('r1'),
      ['third_party/test262/test/strict.test262.strict.html', {}], [['onlyStrict'], [], [], parse, []]);
    const r2 = variant('third_party/test262/test/mod.js', blobFor('r2'),
      ['third_party/test262/test/mod.test262-module.html', {}], [['module'], [], ['propertyHelper.js'], resolution, []]);
    const r3 = variant('third_party/test262/harness/assert.js', blobFor('r3'),
      ['third_party/test262/harness/assert.test262.html', {}], [[], [], [], null, []]);
    const tRows = [r0, r1, r2, r3];
    const tShards = planShards(tRows, [[r0.url], [r1.url], [r2.url, r3.url]], 2);

    const manifestObj = {
      version: 9,
      url_base: '/',
      items: {
        support: {'empty.txt': ['0'.repeat(40), []]},
        testharness: {'dom/ok.html': [blobFor('dom'), [null, {}]]},
        test262: Object.fromEntries(tRows.map(r => [r.path, [r.blob, [r.url.slice(1), {}]]])),
      },
    };
    const manifestBytes = Buffer.from(JSON.stringify(manifestObj));
    const manifestPath = join(dir, 'manifest.json');
    writeFileSync(manifestPath, manifestBytes);
    const manifestSha256 = hashBytes(manifestBytes);

    const runnerUrls = ['/dom/ok.html'];
    const allUrls = [...runnerUrls, ...tRows.map(r => r.url)];
    const areas = {};
    for (const u of allUrls) {
      const area = u.split('/')[1];
      areas[area] = (areas[area] ?? 0) + 1;
    }
    const countsObj = {
      areas: Object.fromEntries(Object.entries(areas).sort()),
      types: {support:[1, 0, 0], test262:[tRows.length, tRows.length, tRows.length], testharness:[1, 1, 1]},
    };
    const countsBytes = Buffer.from(JSON.stringify(countsObj, null, 2) + '\n');
    const baseline = {
      wpt: wptPin,
      sourceFiles: tRows.length + 2,
      allUrls: allUrls.length,
      runnerUrls: runnerUrls.length,
      manifestSha256,
      countsSha256: hashBytes(countsBytes),
      runnerSha256: hashBytes(Buffer.from(runnerUrls.join('\n') + '\n')),
      missingReceipts: {node:1, native:1, either:1},
    };
    writeFileSync(join(dir, 'tools/wpt-shards-baseline.json'), JSON.stringify(baseline));

    const vendor = 'b'.repeat(40);
    const synthPlan = {
      version:1, wpt:wptPin, manifestSha256, vendor, cohort:tRows.length,
      shards:tShards, rows:tRows,
    };
    const planBytes = Buffer.from(JSON.stringify(synthPlan) + '\n');
    const planPath = join(dir, 'test262-full.json');
    writeFileSync(planPath, planBytes);
    const planSha256 = hashBytes(planBytes);

    writeFileSync(join(dir, 'tools/wpt-receipt-pins.json'), JSON.stringify({
      manifestSha256,
      sourcesSha256: '9'.repeat(64),
      vendor,
      planSha256,
      fixtures: {},
      shards: tShards.slice(0, 2).map(s => s.urls.map(u => {
        const row = tRows.find(r => r.url === u);
        return [row.url, row.negative, row.unsupported, row.harness.slice(2)];
      })),
    }));

    const commit = 'a'.repeat(40), tree = 'd'.repeat(40);
    const snapPath = join(dir, 'snapshot.json');
    writeFileSync(snapPath, JSON.stringify({pin:wptPin, commit, tree, run:'t262-merge-test', runAttempt:1}));

    const t0 = trace(r0);
    const t1 = trace(r1, 'SyntaxError');
    t1.failed.push(t1.scripts.pop());
    const t2 = trace(r2, 'SyntaxError');
    t2.phases.push('resolution');
    const hostBuild = hostMode => ({
      gitCommit:commit, hostMode, ksEngineSha256:'e'.repeat(64),
      hostSha256:(hostMode === 'node' ? '1' : '2').repeat(64), tree,
    });
    const writeReceipt = (name, obj) => {
      const bytes = Buffer.from(JSON.stringify(obj) + '\n');
      const p = join(dir, name);
      writeFileSync(p, bytes);
      return {path:p, bytes, sha256:hashBytes(bytes)};
    };

    const splitFiles = [], mergedFiles = [];
    for (const host of ['node', 'native']) {
      const b = hostBuild(host);
      const batchA = writeReceipt(`${host}-a.json`, makeReceipt(synthPlan, planSha256, b, [0, 2], [t0, t2, null]));
      const batchB = writeReceipt(`${host}-b.json`, makeReceipt(synthPlan, planSha256, b, [1], [t1]));
      const merged = mergeReceipts(synthPlan, planSha256, [
        {bytes:batchB.bytes, sha256:batchB.sha256, build:b},
        {bytes:batchA.bytes, sha256:batchA.sha256, build:b},
      ]);
      const mergedFile = writeReceipt(`${host}-merged.json`, merged);
      splitFiles.push('--test262', batchA.path, '--test262', batchB.path);
      mergedFiles.push('--test262', mergedFile.path);
    }

    const splitDir = join(dir, 'ledger-split');
    const mergedDir = join(dir, 'ledger-merged');
    execFileSync('python3', ['-B', 'tools/wpt-ledger.py', manifestPath, splitDir,
      '--snapshot', snapPath, '--test262-plan', planPath, ...splitFiles], {cwd:dir});
    execFileSync('python3', ['-B', 'tools/wpt-ledger.py', manifestPath, mergedDir,
      '--snapshot', snapPath, '--test262-plan', planPath, ...mergedFiles], {cwd:dir});

    // coverage.jsonl and summary.json must be byte-identical between split and merged batches!
    assert.deepEqual(readFileSync(join(splitDir, 'coverage.jsonl')), readFileSync(join(mergedDir, 'coverage.jsonl')));
    assert.deepEqual(readFileSync(join(splitDir, 'summary.json')), readFileSync(join(mergedDir, 'summary.json')));

    const summary = JSON.parse(readFileSync(join(mergedDir, 'summary.json'), 'utf8'));
    for (const host of ['node', 'native']) {
      assert.deepEqual(summary.types.test262.hosts[host].first, {pass:3, unsupported:1});
    }

    // Current-tree conformance report and --verify succeed against the merged ledger directory.
    const confBytes = execFileSync('python3', ['-B', 'tools/wpt-conformance.py',
      '--manifest', manifestPath, '--current-tree', '--ledger', mergedDir], {cwd:dir});
    const confPath = join(dir, 'conformance.json');
    writeFileSync(confPath, confBytes);
    execFileSync('python3', ['-B', 'tools/wpt-conformance.py',
      '--manifest', manifestPath, '--current-tree', '--ledger', mergedDir, '--verify', confPath], {cwd:dir});

    const retry = writeReceipt('retry.json', makeReceipt(synthPlan, planSha256, hostBuild('node'), [0], [t0], 2));
    const retryDir = join(dir, 'retry');
    const ingest = () => execFileSync('python3', ['-B', 'tools/wpt-ledger.py', manifestPath, retryDir,
      '--snapshot', snapPath, '--test262-plan', planPath, '--test262', retry.path], {cwd:dir, stdio:'pipe'});
    assert.throws(ingest, /workflow attempt mismatch/);
    const original = readFileSync(snapPath);
    writeFileSync(snapPath, JSON.stringify({...JSON.parse(original), runAttempt:2}));
    ingest();
    const counts = JSON.parse(readFileSync(join(retryDir, 'summary.json'))).types.test262.hosts.node;
    assert.deepEqual(counts.first, {incomplete:1, unrun:3});
    assert.deepEqual(counts.retries, {pass:1});
    writeFileSync(snapPath, original);

    // Omitting --test262-plan when shard index 2 is present must fail loudly.
    assert.throws(() => execFileSync('python3', ['-B', 'tools/wpt-ledger.py', manifestPath,
      join(dir, 'ledger-no-plan'), '--snapshot', snapPath, ...mergedFiles], {cwd:dir, stdio:'pipe'}));
  } finally {
    rmSync(dir, {recursive:true, force:true});
  }
});

test('v2 capability mapping unlocks raw, blocking-mode, host-gc, IsHTMLDDA and AbstractModuleSource while retaining harness-source and agents', () => {
  const sampleV2 = (name, suffix = '.test262.html', {flags = [], features = [], includes = [], negative = null, apis = []} = {}) =>
    variant(name + '.js', 'a'.repeat(40), [name + suffix, {}], [flags, features, includes, negative, apis], 2);

  const rawClassic = sampleV2('raw-c', undefined, {flags:['raw'], negative:parse});
  assert.equal(rawClassic.unsupported, null);
  assert.equal(rawClassic.execution, 'raw');
  assert.deepEqual(rawClassic.harness, []);

  const rawMod = sampleV2('raw-m', '.test262-module.html', {flags:['raw', 'module']});
  assert.equal(rawMod.unsupported, null);
  assert.equal(rawMod.execution, 'raw');
  assert.deepEqual(rawMod.harness, []);

  const blockTrue = sampleV2('block-true', undefined, {flags:['CanBlockIsTrue']});
  assert.equal(blockTrue.unsupported, null);
  assert.equal(blockTrue.execution, 'worker');
  assert.equal(workerURL(blockTrue), '/block-true.test262-worker.js');

  const blockFalse = sampleV2('block-false', undefined, {flags:['CanBlockIsFalse']});
  assert.equal(blockFalse.unsupported, null);
  assert.equal(blockFalse.execution, 'window');

  for (const options of [
    {features:['host-gc-required']}, {apis:['gc']},
    {features:['IsHTMLDDA']}, {apis:['IsHTMLDDA']},
    {apis:['AbstractModuleSource']},
  ]) {
    const r = sampleV2('cap', undefined, options);
    assert.equal(r.unsupported, null);
    assert.equal(r.execution, 'window');
  }

  for (const [options, reason] of [
    [{apis:['agent']}, 'agents'],
    [{includes:['atomicsHelper.js']}, 'agents'],
    [{flags:['CanBlockIsTrue', 'CanBlockIsFalse']}, 'conflicting-mode'],
    [{flags:['CanBlockIsTrue', 'async']}, 'conflicting-mode'],
    [{flags:['raw', 'async']}, 'conflicting-mode'],
    [{flags:['raw'], includes:['propertyHelper.js']}, 'conflicting-mode'],
    [{flags:['future']}, 'unknown-flag'],
  ]) {
    assert.equal(sampleV2('excl', undefined, options).unsupported, reason, JSON.stringify(options));
  }
  assert.equal(sampleV2('third_party/test262/harness/assert').unsupported, 'harness-source');
});

test('v2 raw and worker classification enforce zero-harness and worker-bootstrap invariants', () => {
  const sampleV2 = (name, suffix = '.test262.html', {flags = [], negative = null} = {}) =>
    variant(name + '.js', 'a'.repeat(40), [name + suffix, {}], [flags, [], [], negative, []], 2);

  const rawRow = sampleV2('raw-ok', undefined, {flags:['raw']});
  const rawNeg = sampleV2('raw-neg', undefined, {flags:['raw'], negative:parse});
  const rawTrace = (row, {parseFail = false, type = null, report = 0} = {}) => ({
    reports:[report],
    completion:{status:0, tests:[['Test', report === 0 ? 0 : 1]]},
    child:{started:true, errors:type ? [{setup:false, type}] : []},
    scripts:parseFail ? ['/resources/testharness.js', '/resources/testharnessreport.js']
      : ['/resources/testharness.js', '/resources/testharnessreport.js', sourceURL(row)],
    failed:parseFail ? [sourceURL(row)] : [],
    resources:[],
    phases:[],
  });

  assert.equal(classify(rawRow, rawTrace(rawRow)).status, 'pass');
  assert.equal(classify(rawNeg, rawTrace(rawNeg, {parseFail:true, type:'SyntaxError'})).status, 'pass');
  for (const forbidden of [
    '/resources/test262/test262-reporter.js',
    '/resources/test262/test262-provider.js',
    '/third_party/test262/harness/assert.js',
    '/third_party/test262/harness/sta.js',
  ]) {
    const bad = rawTrace(rawRow);
    bad.scripts.push(forbidden);
    assert.deepEqual(classify(rawRow, bad), {status:'harness_setup', reason:'unexpected-raw-harness'});
  }

  const failedHarness = rawTrace(rawRow);
  failedHarness.failed.push('/third_party/test262/harness/propertyHelper.js');
  assert.equal(classify(rawRow, failedHarness).reason, 'unexpected-raw-harness');

  const workerRow = sampleV2('wait-ok', undefined, {flags:['CanBlockIsTrue']});
  const wt = trace(workerRow);
  assert.deepEqual(classify(workerRow, wt), {status:'harness_setup', reason:'missing-worker-bootstrap'});
  wt.scripts.push(workerURL(workerRow));
  assert.equal(classify(workerRow, wt).status, 'pass');
});

test('v3 preserves formal helper dispositions and requires both agent bootstraps', () => {
  const mapRow = (path, includes, apis, version) =>
    variant(path + '.js', 'a'.repeat(40), [path + '.test262.html', {}], [[], [], includes, null, apis], version);
  const helpers = Array.from({length:43}, (_, i) =>
    mapRow('third_party/test262/harness/helper' + i, [], ['agent'], 3));
  assert(helpers.every(r => r.unsupported === 'harness-source' && r.execution !== 'agent'));
  for (const [includes, apis] of [[['atomicsHelper.js'], []], [[], ['agent']]]) {
    for (const version of [1, 2]) assert.equal(mapRow('test', includes, apis, version).unsupported, 'agents');
    const row = mapRow('test', includes, apis, 3);
    assert.equal(row.unsupported, null);
    assert.equal(row.execution, 'agent');
    const event = trace(row);
    event.scripts.push(workerURL(row));
    assert.equal(classify(row, event).reason, 'missing-harness');
    event.scripts.push('/resources/surf-agent.js');
    assert.equal(classify(row, event).status, 'pass');
    event.scripts.splice(event.scripts.indexOf(workerURL(row)), 1);
    assert.equal(classify(row, event).reason, 'missing-worker-bootstrap');
  }
  assert.throws(() => mapRow('test', [], [], 4));
});

test('an early host timer leaves the shared waiter eligible for notification', t => {
  let now = 0, pending;
  t.mock.method(performance, 'now', () => now);
  t.mock.method(globalThis, 'setTimeout', (callback, ms) => {
    pending = {callback, ms};
    return pending;
  });
  t.mock.method(globalThis, 'clearTimeout', timer => {
    if (pending === timer) pending = null;
  });
  const broker = new SharedMemory();
  const wakes = [];
  const agent = {sharedMemory:broker, engine:{
    answerDialog() {},
    fetched(_, {sharedWake}) { wakes.push(sharedWake); },
  }};
  const parent = {sharedMemory:broker};
  const expected = '\0'.repeat(4);
  broker.answer(agent, parent, {op:'share', value:expected});
  const word = {id:1, offset:0, size:4};
  const wait = {op:'wait', ...word, expected, timeout:200};
  broker.answer(agent, parent, {...wait, ticket:1});
  now = 199.5;
  pending.callback();
  assert.deepEqual(wakes, []);
  assert.equal(pending.ms, 1);
  broker.answer(agent, parent, {op:'notify', ...word, count:1});
  assert.deepEqual(wakes, [{ticket:1, result:'ok'}]);
  assert.equal(pending, null);
  broker.answer(agent, parent, {...wait, ticket:2});
  now += 200;
  pending.callback();
  assert.deepEqual(wakes.at(-1), {ticket:2, result:'timed-out'});
  assert.equal(pending, null);
});

test('waitTimeout clamps huge intervals, validates inputs and stays cancelled across re-arms and release', t => {
  let now = 10;
  const timers = new Map();
  let nextId = 1, clears = 0;
  t.mock.method(performance, 'now', () => now);
  t.mock.method(globalThis, 'setTimeout', (callback, ms) => {
    const id = nextId++;
    timers.set(id, {callback, ms});
    return id;
  });
  t.mock.method(globalThis, 'clearTimeout', id => {
    clears++;
    timers.delete(id);
  });

  // Invalid inputs reject loudly; Infinity returns an inert no-op canceler.
  for (const bad of [0, -1, -Infinity, NaN, '10'])
    assert.throws(() => waitTimeout(bad, () => {}), RangeError, String(bad));
  const cancelInf = waitTimeout(Infinity, () => assert.fail('Infinity expired'));
  assert.equal(timers.size, 0);
  cancelInf();
  assert.equal(clears, 0);

  // Huge timeouts clamp to signed 32-bit max and re-arm until the deadline passes.
  let expired = 0;
  const cancelHuge = waitTimeout(2 ** 31 + 50, () => expired++);
  assert.equal(timers.size, 1);
  let [id, entry] = [...timers.entries()][0];
  assert.equal(entry.ms, 2 ** 31 - 1);
  now += 2 ** 31 - 1;
  timers.delete(id);
  entry.callback();
  assert.equal(expired, 0);
  assert.equal(timers.size, 1);
  [id, entry] = [...timers.entries()][0];
  assert.equal(entry.ms, 51);
  // Idempotent cancellation clears the active re-armed timer once and ignores stale callbacks.
  cancelHuge();
  cancelHuge();
  assert.equal(timers.size, 0);
  assert.equal(clears, 1);
  now += 100;
  entry.callback();
  assert.equal(expired, 0);

  // Number.MAX_SAFE_INTEGER / Number.MAX_VALUE clamp cleanly and release() cancels leaked timers.
  const broker = new SharedMemory();
  const wakes = [];
  const agent = {sharedMemory:broker, engine:{answerDialog() {}, fetched(_, m) { wakes.push(m); }}};
  const parent = {sharedMemory:broker};
  const expected = '\0'.repeat(4);
  broker.answer(agent, parent, {op:'share', value:expected});
  for (const [i, timeout] of [Number.MAX_SAFE_INTEGER, Number.MAX_VALUE, 2 ** 31].entries()) {
    broker.answer(agent, parent, {op:'wait', id:1, offset:0, size:4, expected, timeout, ticket:i + 1});
  }
  assert.equal(timers.size, 3);
  for (const {ms} of timers.values()) assert.equal(ms, 2 ** 31 - 1);
  broker.release(agent);
  assert.equal(timers.size, 0);
  assert.deepEqual(wakes, []);
});

test('agent runtime resists prototype pollution, report overflow, non-function timers and failed-worker messages', () => {
  const source = readFileSync(join(ROOT, 'tools/wpt-test262-agent.js'), 'utf8');
  const messages = [];
  const workers = [];
  class Worker {
    constructor(pathname) {
      this.closed = false;
      this.listeners = {};
      this.scope = realm(pathname, this);
      this.scope.close = () => { this.closed = true; };
      workers.push(this);
    }
    postMessage(data) {
      if (this.closed) return;
      try {
        this.scope.onmessage({data:structuredClone(data)});
      } catch (err) {
        this.listeners.error?.({message:err.message});
      }
    }
  }
  function realm(pathname, host) {
    const scope = {
      location:{pathname}, Worker, SharedArrayBuffer,
      performance:{now:() => performance.now()}, crossOriginIsolated:true,
      addEventListener(type, fn) { if (host) host.listeners[type] = fn; },
      postMessage:data => messages.push(data),
    };
    runInNewContext('globalThis.self = globalThis;\n' + source, scope);
    return scope;
  }

  // Non-function setTimeout assignment and Object.prototype descriptor pollution.
  const main = realm('/test.test262-worker.js');
  runInNewContext(`
    Object.prototype.get = () => 'bad';
    $262.agent.setTimeout = null;
    if ($262.agent.setTimeout !== null) throw new Error('expected null');
    delete Object.prototype.get;
  `, main);

  // Prototype & global pollution in both coordinator and agent must not break $262.agent.
  const sab = new SharedArrayBuffer(4);
  main.$262.agent.start(`
    Array.prototype.push = () => { throw new Error('polluted push'); };
    Array.prototype.shift = () => { throw new Error('polluted shift'); };
    Atomics.load = Atomics.store = Atomics.wait = Atomics.notify = Atomics.compareExchange =
      () => { throw new Error('polluted Atomics'); };
    String.prototype.charCodeAt = () => 65;
    $262.agent.receiveBroadcast((s, id) => {
      $262.agent.report('clean:' + id);
      $262.agent.leaving();
    });
  `);
  runInNewContext(`
    Array.prototype.push = () => { throw new Error('polluted coord push'); };
    Atomics.load = Atomics.store = Atomics.wait = () => { throw new Error('polluted coord Atomics'); };
    String.fromCharCode = () => 'X';
    String.prototype.startsWith = () => false;
    performance.now = () => { throw new Error('polluted perf'); };
    SharedArrayBuffer = function() { throw new Error('polluted SAB'); };
  `, main);
  main.$262.agent.broadcast(sab, 12);
  assert.equal(main.$262.agent.getReport(), 'clean:12');
  assert.equal(typeof main.$262.agent.monotonicNow(), 'number');
  main.print('Test262:AsyncTestFailure:fail');
  assert.deepEqual(messages.map(m => m.output), ['Test262:AsyncTestFailure:fail']);

  // Report queue overflow fails the agent cleanly, closes it and surfaces through getReport().
  const over = realm('/overflow.test262-worker.js');
  over.$262.agent.start('$262.agent.report("a".repeat(4096));');
  assert.equal(workers.at(-1).closed, true);
  assert.throws(() => over.$262.agent.getReport(), /Test262 agent failed/);

  // Receipt pins expose v1, v2 and v3 plan digests and shards 0..1 consistently.
  const pins = JSON.parse(readFileSync(join(ROOT, 'tools/wpt-receipt-pins.json'), 'utf8'));
  assert.equal(pins.planSha256, '37bed5adea85d457f319bb4b913da8b6b07346fb29949aa220ab06dabf4d1bf6');
  assert.equal(pins.planV2Sha256, '61abff7dfc417262ecc768ed00897f287b572dc51c946dfa7426939d48f51f59');
  assert.equal(pins.planV3Sha256, '0fca9acd8d6b6b87bf22ff0818ad6cb6a5f42ac645b2a63715ee74ad3482c3fe');
  assert.deepEqual(pins.shardsV3, pins.shardsV2);
});

test('agent reports survive synchronous polling, repeated broadcasts, leaving and timer receivers', () => {
  const source = readFileSync(join(ROOT, 'tools/wpt-test262-agent.js'), 'utf8');
  assert.throws(() => runInNewContext(source, {crossOriginIsolated:false}), /isolation/);
  const messages = [];
  let live = 0;
  class Worker {
    constructor(pathname) {
      this.scope = realm(pathname);
      live++;
      this.scope.close = () => live--;
    }
    postMessage(data) { this.scope.onmessage({data:structuredClone(data)}); }
  }
  function realm(pathname) {
    const scope = {location:{pathname}, Worker, SharedArrayBuffer, performance,
      crossOriginIsolated:true, addEventListener() {}, postMessage:data => messages.push(data)};
    runInNewContext('globalThis.self = globalThis;\n' + source, scope);
    return scope;
  }
  const main = realm('/test.test262-worker.js');
  const {agent} = main.$262;
  assert.equal(agent.getReport(), null);
  const before = agent.monotonicNow();
  agent.sleep(1);
  assert(agent.monotonicNow() >= before);
  agent.setTimeout = function() { return this === main.self; };
  assert(agent.setTimeout());
  const sab = new SharedArrayBuffer(4);
  for (let i = 0; i < 2; i++) agent.start(`
    $262.agent.receiveBroadcast((sab, id) => {
      $262.agent.report(Atomics.add(new Int32Array(sab), 0, 1) + '/' + id);
      $262.agent.receiveBroadcast((_, id) => {
        $262.agent.report('');
        $262.agent.report('🐥' + id);
        $262.agent.leaving();
      });
    });
  `);
  assert.throws(() => agent.broadcast(new ArrayBuffer(4)), /SharedArrayBuffer/);
  agent.broadcast(sab, 0xffffffff);
  assert.equal(new Int32Array(sab)[0], 2);
  agent.broadcast(sab);
  assert.equal(live, 0);
  assert.deepEqual(Array.from({length:7}, () => agent.getReport()), ['0/-1','1/-1','','🐥0','','🐥0',null]);
  main.print('ignored');
  main.print('Test262:AsyncTestFailure:TypeError: bad');
  assert.deepEqual(messages.map(m => m.output), ['Test262:AsyncTestFailure:TypeError: bad']);
});

test('pinned agent wrappers isolate both documents and wait for async completion', {
  skip:!process.env.WPT_SRC,
}, async () => {
  const server = spawn('python3', ['-I', '-B', 'tools/wpt-test262-server.py'], {cwd:ROOT, stdio:['pipe','pipe','inherit']});
  const closed = once(server, 'close');
  try {
    const line = await Promise.race([once(server.stdout, 'data'), closed]);
    const origin = 'http://127.0.0.1:' + String(line[0]).trim();
    const prefix = origin + '/third_party/test262/test/built-ins/Atomics/waitAsync/true-for-timeout';
    for (const suffix of ['.test262.html', '.test262-test.html']) {
      const response = await fetch(prefix + suffix);
      assert(response.ok);
      assert.equal(response.headers.get('cross-origin-opener-policy'), 'same-origin');
      assert.equal(response.headers.get('cross-origin-embedder-policy'), 'require-corp');
    }
    const worker = await fetch(prefix + '.test262-worker.js');
    assert.equal(worker.headers.get('cross-origin-embedder-policy'), 'require-corp');
    const body = await worker.text();
    assert.match(body, /surf-agent\.js.*atomicsHelper\.js.*doneprintHandle\.js.*true-for-timeout\.js/);
    assert.doesNotMatch(body, /ok:\s*true/);
    const plain = await fetch(origin + '/infrastructure/test262/basic.test262.html');
    assert(plain.ok);
    assert.equal(plain.headers.get('cross-origin-opener-policy'), null);
    const blockingWorker = await fetch(origin + '/third_party/test262/test/built-ins/Atomics/wait/false-for-timeout.test262.html');
    assert(blockingWorker.ok);
    assert.equal(blockingWorker.headers.get('cross-origin-opener-policy'), null);
    assert.equal(blockingWorker.headers.get('cross-origin-embedder-policy'), null);
    const blockingScript = await fetch(origin + '/third_party/test262/test/built-ins/Atomics/wait/false-for-timeout.test262-worker.js');
    assert(blockingScript.ok);
    assert.equal(blockingScript.headers.get('cross-origin-embedder-policy'), null);
    assert.doesNotMatch(await blockingScript.text(), /surf-agent\.js/);
  } finally {
    server.stdin.end();
    await closed;
  }
});

for (const version of [2, 3]) test(`v${version} receipts merge, audit and ingest into wpt-ledger`, () => {
  const dir = mkdtempSync(join(tmpdir(), 'test-wpt-test262-'));
  try {
    const hashBytes = bytes => createHash('sha256').update(bytes).digest('hex');
    const copy = rel => {
      const dest = join(dir, rel);
      mkdirSync(dirname(dest), {recursive:true});
      copyFileSync(join(ROOT, rel), dest);
    };
    for (const rel of [
      'tools/wpt-ledger.py', 'tools/wpt-conformance.py', 'tools/wpt-non-automatic.py',
      'tools/wpt-shards.py', 'tools/print-ledger.py', 'tools/manual_wpt.py', 'tools/manual-wpt-batches.json', 'tools/aam_wpt.py',
      'test/scorecard-manifest.json', 'test/wpt-suite.mjs', 'test/wpt-sites.json', 'docs/wpt-conformance/summary.json',
    ]) copy(rel);

    const wptPin = JSON.parse(readFileSync(join(ROOT, 'test/scorecard-manifest.json'), 'utf8')).revisions.wpt;
    const blobFor = s => createHash('sha256').update(s).digest('hex').slice(0, 40);
    const rWin = variant('third_party/test262/test/dda.js', blobFor('dda'),
      ['third_party/test262/test/dda.test262.html', {}], [[], ['IsHTMLDDA'], [], null, ['IsHTMLDDA']], version);
    const rRaw = variant('third_party/test262/test/raw-parse.js', blobFor('raw'),
      ['third_party/test262/test/raw-parse.test262.html', {}], [['raw'], [], [], parse, []], version);
    const rWork = variant('third_party/test262/test/wait.js', blobFor('wait'),
      ['third_party/test262/test/wait.test262.html', {}], [['CanBlockIsTrue'], [], [], null, []], version);
    const rAgent = variant('third_party/test262/test/agent.js', blobFor('agent'),
      ['third_party/test262/test/agent.test262.html', {}], [[], [], ['atomicsHelper.js'], null, ['agent']], version);
    const tRows = [rWin, rRaw, rWork, rAgent];
    const tShards = planShards(tRows, [[rWin.url, rRaw.url], [rWork.url, rAgent.url]], 2);

    const manifestObj = {
      version: 9,
      url_base: '/',
      items: {
        support: {'empty.txt': ['0'.repeat(40), []]},
        testharness: {'dom/ok.html': [blobFor('dom'), [null, {}]]},
        test262: Object.fromEntries(tRows.map(r => [r.path, [r.blob, [r.url.slice(1), {}]]])),
      },
    };
    const manifestBytes = Buffer.from(JSON.stringify(manifestObj));
    const manifestPath = join(dir, 'manifest.json');
    writeFileSync(manifestPath, manifestBytes);
    const manifestSha256 = hashBytes(manifestBytes);

    const runnerUrls = ['/dom/ok.html'];
    const allUrls = [...runnerUrls, ...tRows.map(r => r.url)];
    const areas = {};
    for (const u of allUrls) {
      const area = u.split('/')[1];
      areas[area] = (areas[area] ?? 0) + 1;
    }
    const countsObj = {
      areas: Object.fromEntries(Object.entries(areas).sort()),
      types: {support:[1, 0, 0], test262:[tRows.length, tRows.length, tRows.length], testharness:[1, 1, 1]},
    };
    const baseline = {
      wpt: wptPin,
      sourceFiles: tRows.length + 2,
      allUrls: allUrls.length,
      runnerUrls: runnerUrls.length,
      manifestSha256,
      countsSha256: hashBytes(Buffer.from(JSON.stringify(countsObj, null, 2) + '\n')),
      runnerSha256: hashBytes(Buffer.from(runnerUrls.join('\n') + '\n')),
      missingReceipts: {node:1, native:1, either:1},
    };
    writeFileSync(join(dir, 'tools/wpt-shards-baseline.json'), JSON.stringify(baseline));

    const vendor = 'b'.repeat(40);
    const synthPlan = {
      version, wpt:wptPin, manifestSha256, vendor, cohort:tRows.length,
      shards:tShards, rows:tRows,
    };
    const planBytes = Buffer.from(JSON.stringify(synthPlan) + '\n');
    const planPath = join(dir, 'test262.json');
    writeFileSync(planPath, planBytes);
    const digest = hashBytes(planBytes);

    writeFileSync(join(dir, 'tools/wpt-receipt-pins.json'), JSON.stringify({
      manifestSha256,
      sourcesSha256: '9'.repeat(64),
      vendor,
      planSha256: '0'.repeat(64),
      [`planV${version}Sha256`]: digest,
      fixtures: {},
      shards: [],
      [`shardsV${version}`]: tShards.slice(0, 1).map(s => s.urls.map(u => {
        const row = tRows.find(r => r.url === u);
        return [row.url, row.negative, row.unsupported, row.execution === 'raw' ? [] : row.harness.slice(2), row.execution];
      })),
    }));

    const commit = 'a'.repeat(40), tree = 'd'.repeat(40);
    const snapPath = join(dir, 'snapshot.json');
    writeFileSync(snapPath, JSON.stringify({pin:wptPin, commit, tree, run:'t262-test', runAttempt:1}));

    const tWin = trace(rWin);
    const tRaw = {
      reports:[0], completion:{status:0, tests:[['Test', 0]]},
      child:{started:true, errors:[{setup:false, type:'SyntaxError'}]},
      scripts:['/resources/testharness.js', '/resources/testharnessreport.js'],
      failed:[sourceURL(rRaw)], resources:[], phases:[],
    };
    const tWork = trace(rWork);
    tWork.scripts.push(workerURL(rWork));

    let tAgent = null;
    let expected = {pass:3, unsupported:1};
    if (version === 3) {
      tAgent = trace(rAgent);
      tAgent.scripts.push(workerURL(rAgent), '/resources/surf-agent.js');
      expected = {pass:4};
    }
    const hostBuild = hostMode => ({
      gitCommit:commit, hostMode, ksEngineSha256:'e'.repeat(64),
      hostSha256:(hostMode === 'node' ? '1' : '2').repeat(64), tree,
    });
    const receiptArgs = [];
    for (const host of ['node', 'native']) {
      const build = hostBuild(host);
      const batch = (index, events) => makeReceipt(synthPlan, digest, build, [index], events);
      function encode(data) {
        const bytes = Buffer.from(JSON.stringify(data));
        return {bytes, sha256:hashBytes(bytes), build};
      }
      const rec = mergeReceipts(synthPlan, digest, [
        encode(batch(1, [tWork, tAgent])), encode(batch(0, [tWin, tRaw])),
      ]);
      assert.equal(rec.version, version);
      assert.equal(ledger(synthPlan, digest, [encode(rec)]).hosts[host].pass, expected.pass);
      if (version === 3) {
        const changed = structuredClone(rec);
        changed.rows.at(-1).trace.scripts.pop();
        assert.throws(() => ledger(synthPlan, digest, [encode(changed)]));
      }
      const p = join(dir, `${host}.json`);
      writeFileSync(p, JSON.stringify(rec) + '\n');
      receiptArgs.push('--test262', p);
    }

    const outDir = join(dir, 'ledger');
    execFileSync('python3', ['-B', 'tools/wpt-ledger.py', manifestPath, outDir,
      '--snapshot', snapPath, '--test262-plan', planPath, ...receiptArgs], {cwd:dir});
    const summary = JSON.parse(readFileSync(join(outDir, 'summary.json'), 'utf8'));
    for (const host of ['node', 'native']) {
      assert.deepEqual(summary.types.test262.hosts[host].first, expected);
    }
    const confBytes = execFileSync('python3', ['-B', 'tools/wpt-conformance.py',
      '--manifest', manifestPath, '--current-tree', '--ledger', outDir], {cwd:dir});
    const confPath = join(dir, 'conf.json');
    writeFileSync(confPath, confBytes);
    execFileSync('python3', ['-B', 'tools/wpt-conformance.py',
      '--manifest', manifestPath, '--current-tree', '--ledger', outDir, '--verify', confPath], {cwd:dir});
  } finally {
    rmSync(dir, {recursive:true, force:true});
  }
});
