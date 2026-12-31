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

export const workerURL = row => '/' + row.path.slice(0, -3) + '.test262-worker.js';

// This runs before WPT in each new document. Observe assignment because
// synchronous tests can finish before page.goto returns. Forward both calls.
export function observe(needDDA) {
  const {getPrototypeOf, getOwnPropertyDescriptor, defineProperty} = Object;
  const watch = (key, wrap) => defineProperty(window, key, {
    configurable:true,
    set(fn) {
      defineProperty(window, key, {configurable:true, enumerable:true, writable:true, value:wrap(fn)});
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
    const gcHook = typeof window.__surf262Gc === 'function' ? window.__surf262Gc : null;
    if ('__surf262Gc' in window) delete window.__surf262Gc;
    const trace = window.__surf262 = {started:false, errors:[]};
    // Keep references before the test can replace globals or install getters.
    const types = {SyntaxError, TypeError, EvalError, ReferenceError, RangeError, Test262Error:null};
    function wireHost(g) {
      const h = g && g.$262;
      if (!h || typeof h !== 'object') return h;
      if (gcHook) h.gc = gcHook;
      if (needDDA && g.document && 'all' in g.document) h.IsHTMLDDA = g.document.all;
      if (g.WebAssembly && typeof g.WebAssembly.Module === 'function') {
        h.AbstractModuleSource = getPrototypeOf(g.WebAssembly.Module);
      }
      if (typeof h.createRealm === 'function' && !h.__surf262RealmWrapped) {
        const origCreate = h.createRealm;
        defineProperty(h, '__surf262RealmWrapped', {value:true});
        h.createRealm = function() {
          const realm = origCreate.call(this);
          if (realm && realm.global) wireHost(realm.global);
          return realm;
        };
      }
      return h;
    }
    watch('$262', value => {
      defineProperty(window, '$262', {configurable:true, enumerable:true, writable:true, value});
      wireHost(window);
      return value;
    });
    watch('test262Setup', fn => function() {
      wireHost(window);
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
  const cleanup = [];
  const execution = row.execution ?? 'window';
  const isRaw = execution === 'raw';
  const isWorker = execution === 'worker' || execution === 'agent';
  async function collect() {
    const scripts = new Set(), failed = new Set(), resources = new Set(), phases = [];
    page = await browser.newPage();
    page.setDefaultTimeout(31000);
    const cdp = await page.context().newCDPSession(page);
    for (const [event, paths] of [['scriptParsed',scripts], ['scriptFailedToParse',failed]]) {
      cdp.on('Debugger.' + event, ({url}) => {
        if (!url.startsWith(origin + '/')) return;
        const path = url.slice(origin.length);
        // Only worker debugger events can establish execution of its scripts.
        if (isWorker && (path === sourceURL(row) || path === workerURL(row) ||
            path === '/resources/surf-agent.js' || path.startsWith('/third_party/test262/harness/'))) return;
        paths.add(path);
      });
    }
    cdp.on('Kitesurf.modulePhase', ({url, phase}) => {
      if (url === origin + sourceURL(row)) phases.push(phase);
    });
    await cdp.send('Debugger.enable');
    const rawErrors = [];
    if (isRaw) {
      // Observe from outside the frame. Even an init script changes the
      // global environment that a raw test is intended to see.
      cdp.on('Runtime.exceptionThrown', ({exceptionDetails: d}) => {
        const setup = !!d.url && d.url !== origin + sourceURL(row);
        let type = null;
        if (d.exception?.subtype === 'error') type = d.exception.className ?? null;
        rawErrors.push({setup, type});
      });
      await cdp.send('Runtime.enable');
    } else {
      if (row.apis.includes('gc') || row.features.includes('host-gc-required')) {
        const url = origin + row.url.replace('.test262', '.test262-test');
        await cdp.send('Kitesurf.setGcBinding', {name:'__surf262Gc', url});
      }
      const needDDA = row.apis.includes('IsHTMLDDA') || row.features.includes('IsHTMLDDA');
      await page.addInitScript(observe, needDDA);
    }
    const workerTasks = [];
    if (isWorker) {
      let nextWorkerMsgId = 1;
      const pendingWorker = new Map();
      const listen = (method, fn) => {
        cdp.on(method, fn);
        cleanup.push(() => cdp.off(method, fn));
      };
      const cancel = session => {
        for (const [id, request] of pendingWorker) {
          if (session && session !== request.sessionId) continue;
          pendingWorker.delete(id);
          request.reject(new Error('Worker detached'));
        }
      };
      listen('Target.detachedFromTarget', ({sessionId}) => cancel(sessionId));
      cleanup.push(() => cancel());
      const sendToWorker = (sessionId, method, params = {}) => new Promise((resolve, reject) => {
        const id = nextWorkerMsgId++;
        pendingWorker.set(id, {sessionId, resolve, reject});
        cdp.send('Target.sendMessageToTarget', {
          sessionId,
          message: JSON.stringify({id, method, params}),
        }).catch(err => {
          pendingWorker.delete(id);
          reject(err);
        });
      });
      listen('Target.receivedMessageFromTarget', ({sessionId, message}) => {
        let msg;
        try { msg = JSON.parse(message); } catch { return; }
        if (msg.id && pendingWorker.get(msg.id)?.sessionId === sessionId) {
          const {resolve, reject} = pendingWorker.get(msg.id);
          pendingWorker.delete(msg.id);
          if (msg.error) reject(new Error(msg.error.message || 'Worker CDP error'));
          else resolve(msg.result);
          return;
        }
        if (msg.method === 'Debugger.scriptParsed' && typeof msg.params?.url === 'string') {
          if (msg.params.url.startsWith(origin + '/')) scripts.add(msg.params.url.slice(origin.length));
        } else if (msg.method === 'Debugger.scriptFailedToParse' && typeof msg.params?.url === 'string') {
          if (msg.params.url.startsWith(origin + '/')) failed.add(msg.params.url.slice(origin.length));
        }
      });
      listen('Target.attachedToTarget', ({sessionId, targetInfo}) => {
        if (targetInfo?.type !== 'worker') return;
        workerTasks.push(
          sendToWorker(sessionId, 'Debugger.enable')
            .then(() => sendToWorker(sessionId, 'Runtime.runIfWaitingForDebugger'))
            .catch(() => {})
        );
      });
      await cdp.send('Target.setAutoAttach', {
        autoAttach: true, waitForDebuggerOnStart: true, flatten: false, filter: [{type: 'worker'}],
      });
    }
    page.on('response', r => { if (!r.ok()) resources.add(new URL(r.url()).pathname); });
    page.on('requestfailed', r => resources.add(new URL(r.url()).pathname));
    const response = await page.goto(origin + row.url);
    if (!response?.ok() || page.url() !== origin + row.url) return {problem:'navigation'};
    if (isRaw) {
      // goto has waited for the child load and its synchronous exceptions.
      await page.evaluate(errors => window.__surf262RawDone(errors), rawErrors);
    }
    await page.waitForFunction(() => window.__surf262?.completion);
    if (workerTasks.length) await Promise.allSettled(workerTasks);
    const raw = await page.evaluate(() => {
      const frame = document.getElementById('test262-iframe');
      return {...window.__surf262, child:frame?.contentWindow?.__surf262 ?? null};
    });
    if (isRaw) raw.child = {started:true, errors:rawErrors};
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
  for (const dispose of cleanup) dispose();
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
  const execution = row.execution ?? 'window';
  if (execution === 'raw') {
    assert.equal(row.harness.length, 0, 'Raw Test262 row must not list harness files');
    if (!['/resources/testharness.js', '/resources/testharnessreport.js'].every(p => scripts.includes(p)))
      return setup('missing-harness');
    if ([...scripts, ...failed].some(p => p.startsWith('/resources/test262/') ||
        p.startsWith('/third_party/test262/harness/')))
      return setup('unexpected-raw-harness');
  } else {
    const required = ['resources/testharness.js', 'resources/testharnessreport.js',
      'resources/test262/test262-reporter.js', 'resources/test262/test262-provider.js', ...row.harness];
    if (execution === 'agent') required.push('resources/surf-agent.js');
    if (!required.every(path => scripts.includes('/' + path))) return setup('missing-harness');
    if ((execution === 'worker' || execution === 'agent') && !scripts.includes(workerURL(row))) return setup('missing-worker-bootstrap');
  }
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
