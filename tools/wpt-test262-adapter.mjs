// Observe the official outer Test and the reporter inside its isolated iframe.
// Never concatenate, transform or evaluate the test in the Node process.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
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
function observe() {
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
    watch('test262Setup', fn => function() {
      const result = fn.call(this);
      trace.started = true;
      return result;
    });
    function note(value) {
      if (window.__test262_evalScript_active_) return;
      let type = null;
      try {
        const name = value?.constructor?.name;
        if (typeof name === 'string') type = name;
      } catch {}
      trace.errors[trace.errors.length] = {setup:!trace.started, type};
    }
    addEventListener('error', event => {
      if (event.target === window) note(event.error);
    }, true);
    addEventListener('unhandledrejection', event => note(event.reason), true);
  }
}

async function capture(browser, origin, row) {
  let page = null, trace = null, recycle = false;
  const scripts = new Set(), failed = new Set(), resources = new Set(), phases = [];
  try {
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
    if (!response?.ok() || page.url() !== origin + row.url) trace = {problem:'navigation'};
    else {
      await page.waitForFunction(() => window.__surf262?.completion);
      const raw = await page.evaluate(() => {
        const frame = document.getElementById('test262-iframe');
        return {...window.__surf262, child:frame?.contentWindow?.__surf262 ?? null};
      });
      trace = {...raw, scripts:[...scripts].sort(), failed:[...failed].sort(),
        resources:[...resources].sort(), phases};
    }
  } catch (e) {
    console.error(row.url, e.message);
    if (e.name === 'TimeoutError') trace = {problem:'timeout'};
    else trace = {problem:'transport'};
  } finally {
    if (page) {
      let timer;
      const closed = await Promise.race([
        page.close().then(() => true, () => false),
        new Promise(resolve => { timer = setTimeout(() => resolve(false), 5000); }),
      ]);
      clearTimeout(timer);
      if (!closed) recycle = true;
    }
  }
  return {trace, recycle};
}

async function startProcess(executable, args, env) {
  const child = spawn(executable, args, {cwd:ROOT, env, stdio:['pipe','pipe','inherit']});
  const lines = createInterface({input:child.stdout});
  const spawnError = new Promise((_, reject) => child.once('error', reject));
  try {
    const first = await Promise.race([lines[Symbol.asyncIterator]().next(), spawnError]);
    assert(first.value, executable + ' exited before startup');
    return {child, firstLine:first.value};
  } catch (error) {
    child.kill();
    throw error;
  } finally {
    lines.close();
  }
}

async function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  try { child.stdin?.end(); } catch {}
  child.kill();
  let timer;
  await Promise.race([
    new Promise(resolve => child.once('exit', resolve)),
    new Promise(resolve => { timer = setTimeout(resolve, 2000); }),
  ]);
  clearTimeout(timer);
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
}

async function stopHost(state) {
  if (!state) return;
  let timer;
  await Promise.race([
    state.browser?.close().catch(() => {}),
    new Promise(resolve => { timer = setTimeout(resolve, 3000); }),
  ]);
  clearTimeout(timer);
  await stopChild(state.child);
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
  await Promise.all(Array.from({length:count}, (_, workerId) =>
    workerRunner(workerId, next, (index, trace) => { events[index] = trace; })));
  return events;
}

export async function execute(rows, hostPath, options = {}) {
  const workers = options.workers ?? 1;
  assert(Number.isSafeInteger(workers) && workers >= 1 && workers <= MAX_WORKERS,
    `workers must be an integer between 1 and ${MAX_WORKERS}`);
  const {chromium} = createRequire(join(process.env.KITESURF_TEST_DEPS, 'package.json'))('playwright-core');
  const command = hostPath ? [hostPath] : [process.execPath, 'host/ks-serve.mjs'];
  return runPool(rows, workers, async (_workerId, next, record) => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'surf-test262-'));
    const env = {...process.env, TMPDIR:tmpDir};
    let wpt = null, host = null;
    const startHost = async () => {
      const proc = await startProcess(command[0], [...command.slice(1), '--port', '0'], env);
      const match = proc.firstLine.match(/ws:\/\/\S+/);
      assert(match, 'Host did not advertise a CDP WebSocket endpoint');
      const browser = await chromium.connectOverCDP(match[0]);
      return {child:proc.child, browser};
    };
    try {
      wpt = await startProcess('python3', ['-I', '-B', 'tools/wpt-test262-server.py'], env);
      assert.match(wpt.firstLine, /^\d+$/);
      const origin = 'http://127.0.0.1:' + wpt.firstLine;
      host = await startHost();
      for (let item = next(); item; item = next()) {
        if (!host || !host.browser.isConnected() || host.child.exitCode !== null) {
          await stopHost(host);
          host = await startHost();
        }
        const {trace, recycle} = await capture(host.browser, origin, item.row);
        record(item.index, trace);
        if (recycle || (trace.problem === 'transport' && (!host.browser.isConnected() || host.child.exitCode !== null))) {
          await stopHost(host);
          host = null;
        }
      }
    } finally {
      await stopHost(host);
      await stopChild(wpt?.child);
      rmSync(tmpDir, {recursive:true, force:true});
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
  for (const list of [reports, scripts, failed, resources, phases]) assert(Array.isArray(list));
  const setup = reason => ({status:'harness_setup', reason});
  if (!child?.started || resources.length || !Array.isArray(child.errors) || child.errors.some(e => e.setup))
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
