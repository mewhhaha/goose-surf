// Observe the official outer Test and the reporter inside its isolated iframe.
// Never concatenate, transform or evaluate the test in the Node process.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import {setMaxListeners} from 'node:events';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {ROOT} from '../test/manifest.mjs';

export const MAX_WORKERS = 16;
const TRACE_KEYS = new Set(['reports', 'completion', 'child', 'scripts', 'failed', 'resources', 'phases']);

export const sourceURL = row => {
  if (row.mode === 'strict') return '/' + row.path.slice(0, -3) + '.test262.strict.js';
  return '/' + row.path;
};

// This runs before WPT in each new document. Observe assignment because
// synchronous tests can finish before page.goto returns. Forward both calls.
export function observe() {
  const watch = (key, wrap) => Object.defineProperty(window, key, {
    configurable:true,
    set(fn) {
      Object.defineProperty(window, key, {configurable:true, enumerable:true, writable:true, value:wrap(fn)});
    },
  });
  if (window === parent) {
    const trace = window.__surf262 = {reports:[], completion:null};
    watch('test262HarnessDone', fn => {
      add_completion_callback((tests, harness) => {
        trace.completion = {status:harness.status, tests:tests.map(t => [t.name,t.status])};
      });
      return function(status, message) {
        trace.reports.push(status);
        return fn.call(this, status, message);
      };
    });
  } else if (parent === top) {
    const trace = window.__surf262 = {started:false, errors:[]};
    // Keep references before the test can replace globals or install getters.
    const {getPrototypeOf, getOwnPropertyDescriptor, defineProperty} = Object;
    const types = {SyntaxError, TypeError, EvalError, ReferenceError, RangeError, Test262Error:null};
    watch('test262Setup', fn => function() {
      types.Test262Error = window.Test262Error;
      const result = fn.call(this);
      trace.started = true;
      return result;
    });
    function note(value) {
      if (window.__test262_evalScript_active_) return;
      let type = null;
      try {
        const proto = getPrototypeOf(value);
        const ctor = getOwnPropertyDescriptor(proto, 'constructor')?.value;
        const name = getOwnPropertyDescriptor(ctor, 'name')?.value;
        if (typeof ctor === 'function' && typeof name === 'string') {
          // A lookalike constructor cannot establish a pinned negative.
          const expected = getOwnPropertyDescriptor(types, name);
          if (!expected || expected.value === ctor && ctor.prototype === proto) type = name;
        }
      } catch {}
      defineProperty(trace.errors, trace.errors.length, {
        enumerable:true, value:{setup:!trace.started, type},
      });
    }
    addEventListener('error', event => {
      if (event.target === window) note(event.error);
    }, true);
    addEventListener('unhandledrejection', event => note(event.reason), true);
  }
}

async function bounded(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new DOMException('Timed out', 'TimeoutError')), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function capture(browser, origin, row) {
  let page, trace, recycle = false;
  async function collect() {
    const scripts = new Set(), failed = new Set(), resources = new Set(), phases = [];
    page = await browser.newPage();
    page.setDefaultTimeout(31000);
    const cdp = await page.context().newCDPSession(page);
    for (const [event, paths] of [['scriptParsed',scripts], ['scriptFailedToParse',failed]]) {
      cdp.on('Debugger.' + event, ({url}) => {
        if (url.startsWith(origin + '/')) paths.add(url.slice(origin.length));
      });
    }
    cdp.on('Kitesurf.modulePhase', ({url, phase}) => {
      if (url === origin + sourceURL(row)) phases.push(phase);
    });
    await cdp.send('Debugger.enable');
    await page.addInitScript(observe);
    page.on('response', r => { if (!r.ok()) resources.add(new URL(r.url()).pathname); });
    page.on('requestfailed', r => resources.add(new URL(r.url()).pathname));
    const response = await page.goto(origin + row.url);
    if (!response?.ok() || page.url() !== origin + row.url) return {problem:'navigation'};
    await page.waitForFunction(() => window.__surf262?.completion);
    const raw = await page.evaluate(() => {
      const frame = document.getElementById('test262-iframe');
      return {...window.__surf262, child:frame?.contentWindow?.__surf262 ?? null};
    });
    return {...raw, scripts:[...scripts].sort(), failed:[...failed].sort(),
      resources:[...resources].sort(), phases};
  }
  try {
    // Playwright's page timeout alone doesn't bound newPage, CDP or evaluate.
    trace = await bounded(collect(), 31000);
  } catch (error) {
    trace = {problem:'transport'};
    try {
      if (error instanceof Error && error.name === 'TimeoutError') trace.problem = 'timeout';
      console.error(row.url, error?.message);
    } catch {}
    recycle = true;
  }
  if (page) {
    try {
      await bounded(page.close(), 5000);
    } catch {
      recycle = true;
    }
  }
  return {trace, recycle};
}

// The host can leave an engine behind even after its own exit. Give each
// subprocess a private process group and wait for close before removing TMPDIR.
async function startProcess(executable, args, env, signal) {
  signal.throwIfAborted();
  const child = spawn(executable, args, {cwd:ROOT, env, detached:true, stdio:['pipe','pipe','inherit']});
  const closed = new Promise(resolve => child.once('close', resolve));
  const kill = () => {
    if (!child.pid) return;
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  };
  signal.addEventListener('abort', kill, {once:true});
  async function stop() {
    signal.removeEventListener('abort', kill);
    kill();
    await closed;
  }
  const lines = createInterface({input:child.stdout});
  const spawnError = new Promise((_, reject) => child.once('error', reject));
  try {
    const first = await bounded(Promise.race([lines[Symbol.asyncIterator]().next(), spawnError]), 15000);
    assert(first.value, executable + ' exited before startup');
    return {child, stop, firstLine:first.value};
  } catch (error) {
    await stop();
    throw error;
  } finally {
    lines.close();
    child.stdout.resume();
  }
}

async function stopHost(host) {
  if (!host) return;
  try {
    await bounded(host.browser.close(), 3000);
  } catch {
    // The transport can already be dead.
  } finally {
    await host.stop();
  }
}

// Schedule supported rows across bounded workers while preserving exact row order.
// Unsupported rows receive null without invoking a worker.
export async function runPool(rows, workers, workerRunner) {
  assert(Number.isSafeInteger(workers) && workers >= 1 && workers <= MAX_WORKERS,
    `workers must be an integer between 1 and ${MAX_WORKERS}`);
  const events = new Array(rows.length).fill(null);
  const pending = [];
  for (let i = 0; i < rows.length; i++) {
    if (!rows[i].unsupported) pending.push(i);
  }
  if (!pending.length) return events;
  const count = Math.min(workers, pending.length);
  let cursor = 0;
  const next = () => {
    if (cursor >= pending.length) return null;
    const index = pending[cursor++];
    return {index, row:rows[index]};
  };
  const controller = new AbortController();
  const {signal} = controller;
  setMaxListeners(2 * count + 1, signal);
  const interrupt = name => controller.abort(new Error('Interrupted by ' + name));
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  try {
    await Promise.all(Array.from({length:count}, async (_, workerId) => {
      try {
        await workerRunner(workerId, next, (index, trace) => { events[index] = trace; }, signal);
      } catch (error) {
        controller.abort(error);
      }
    }));
    signal.throwIfAborted();
    return events;
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
}

export async function runWorker(next, record, signal, origin, startHost) {
  let host;
  try {
    for (let item = next(); item; item = next()) {
      signal.throwIfAborted();
      if (!host || !host.browser.isConnected() || host.child.exitCode !== null || host.child.signalCode !== null) {
        await stopHost(host);
        host = undefined;
        host = await startHost();
      }
      const {trace, recycle} = await capture(host.browser, origin, item.row);
      record(item.index, trace);
      if (recycle) {
        await stopHost(host);
        host = undefined;
      }
    }
  } finally {
    await stopHost(host);
  }
}

export async function execute(rows, hostPath, options = {}) {
  const workers = options.workers ?? 1;
  const {chromium} = createRequire(join(process.env.KITESURF_TEST_DEPS, 'package.json'))('playwright-core');
  const command = hostPath ? [hostPath] : [process.execPath, 'host/ks-serve.mjs'];
  return runPool(rows, workers, async (_workerId, next, record, signal) => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'surf-test262-'));
    const env = {...process.env, TMPDIR:tmpDir};
    let wpt;
    async function startHost() {
      const proc = await startProcess(command[0], [...command.slice(1), '--port', '0'], env, signal);
      try {
        const match = proc.firstLine.match(/ws:\/\/\S+/);
        assert(match, 'Host did not advertise a CDP WebSocket endpoint');
        const browser = await chromium.connectOverCDP(match[0], {timeout:15000, artifactsDir:tmpDir});
        return {...proc, browser};
      } catch (error) {
        await proc.stop();
        throw error;
      }
    }
    try {
      wpt = await startProcess('python3', ['-I', '-B', 'tools/wpt-test262-server.py'], env, signal);
      assert.match(wpt.firstLine, /^\d+$/);
      const origin = 'http://127.0.0.1:' + wpt.firstLine;
      const take = () => {
        assert.equal(wpt.child.exitCode ?? wpt.child.signalCode, null, 'WPT server exited');
        return next();
      };
      await runWorker(take, record, signal, origin, startHost);
    } finally {
      try {
        await wpt?.stop();
      } finally {
        rmSync(tmpDir, {recursive:true, force:true});
      }
    }
  });
}

// Only the target's compile event establishes a parse/early exception.
// A failed *dependency* is a resolution error for the importing module.
// A dynamic import during evaluation must not change the root's phase.
export function classify(row, trace) {
  if (row.unsupported) {
    assert.equal(trace, null);
    return {status:'unsupported', reason:row.unsupported};
  }
  assert(trace && typeof trace === 'object' && !Array.isArray(trace));
  const keys = Object.keys(trace);
  if (Object.hasOwn(trace, 'problem')) {
    assert.deepEqual(keys, ['problem']);
    assert(['timeout','navigation','transport'].includes(trace.problem));
    if (trace.problem === 'timeout') return {status:'timeout'};
    return {status:'harness_setup', reason:trace.problem};
  }
  assert(keys.length === TRACE_KEYS.size && keys.every(k => TRACE_KEYS.has(k)), 'Unexpected trace fields');
  const {child, completion, reports, scripts, failed, resources, phases} = trace;
  for (const list of [scripts, failed, resources, phases])
    assert(Array.isArray(list) && list.every(v => typeof v === 'string'));
  assert(Array.isArray(reports) && reports.every(Number.isInteger));
  if (child !== null) {
    assert.deepEqual(Object.keys(child).sort(), ['errors', 'started']);
    assert(typeof child.started === 'boolean' && Array.isArray(child.errors));
    for (const error of child.errors) {
      assert.deepEqual(Object.keys(error).sort(), ['setup', 'type']);
      assert(typeof error.setup === 'boolean' && (error.type === null || typeof error.type === 'string'));
    }
  }
  if (completion !== null) {
    assert.deepEqual(Object.keys(completion).sort(), ['status', 'tests']);
    assert(Number.isInteger(completion.status) && Array.isArray(completion.tests));
    for (const pair of completion.tests)
      assert(Array.isArray(pair) && pair.length === 2 && typeof pair[0] === 'string' && Number.isInteger(pair[1]));
  }
  const setup = reason => ({status:'harness_setup', reason});
  if (!child?.started || resources.length || child.errors.some(e => e.setup))
    return setup('load-or-setup');
  const required = ['resources/testharness.js', 'resources/testharnessreport.js',
    'resources/test262/test262-reporter.js', 'resources/test262/test262-provider.js', ...row.harness];
  if (!required.every(path => scripts.includes('/' + path))) return setup('missing-harness');
  if (completion?.status !== 0 || completion.tests.length !== 1 || completion.tests[0][0] !== 'Test' ||
      reports.length !== 1 || ![0,1,2].includes(reports[0])) return setup('incomplete-reporter');
  const outer = completion.tests[0][1];
  if (![0,1].includes(outer) || (outer === 0) !== (reports[0] === 0)) return setup('reporter-disagreement');
  const url = sourceURL(row);
  const parse = failed.includes(url);
  if (parse === scripts.includes(url)) return setup('ambiguous-target');
  if (row.mode === 'module' && !['resolution','evaluation'].includes(phases[0])) return setup('module-load');
  const error = child.errors[0];
  let observedPhase = null;
  if (parse) observedPhase = 'parse';
  else if (phases[0] === 'resolution') observedPhase = 'resolution';
  else if (error) observedPhase = 'runtime';
  const observedType = error?.type ?? null;
  const outcome = {observedPhase, observedType};
  const fail = reason => ({...outcome, status:'fail', reason});
  if (child.errors.length > 1) return fail('multiple-exceptions');
  if (row.negative) {
    // CDP exposes a single pre-evaluation failure for parse and early errors.
    let phase = row.negative.phase;
    if (phase === 'early') phase = 'parse';
    if (!observedPhase) return fail('missing-throw');
    if (phase !== observedPhase) return fail('wrong-phase');
    if (row.negative.type !== observedType) return fail('wrong-type');
  } else {
    if (observedType === 'Test262Error') return fail('assertion');
    if (observedPhase) return fail('unexpected-throw');
  }
  if (outer !== 0) return fail('wrapper-failure');
  return {...outcome, status:'pass'};
}
