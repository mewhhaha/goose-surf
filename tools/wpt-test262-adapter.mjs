// Observe the official outer Test and the reporter inside its isolated iframe.
// Never concatenate, transform or evaluate the test in the Node process.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {ROOT} from '../test/manifest.mjs';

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
      trace.errors.push({setup:!trace.started, type:value?.constructor?.name ?? null});
    }
    addEventListener('error', event => {
      if (event.target === window) note(event.error);
    }, true);
    addEventListener('unhandledrejection', event => note(event.reason), true);
  }
}

async function capture(browser, origin, row) {
  const page = await browser.newPage();
  const scripts = new Set(), failed = new Set(), resources = new Set(), phases = [];
  try {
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
    const trace = await page.evaluate(() => {
      const frame = document.getElementById('test262-iframe');
      return {...window.__surf262, child:frame?.contentWindow?.__surf262 ?? null};
    });
    return {...trace, scripts:[...scripts].sort(), failed:[...failed].sort(),
      resources:[...resources].sort(), phases};
  } catch (e) {
    console.error(row.url, e.message);
    if (e.name === 'TimeoutError') return {problem:'timeout'};
    return {problem:'transport'};
  } finally { await page.close(); }
}

async function start(children, executable, args) {
  const child = spawn(executable, args, {cwd:ROOT, stdio:['pipe','pipe','inherit']});
  children.push(child);
  const lines = createInterface({input:child.stdout});
  const first = await lines[Symbol.asyncIterator]().next();
  assert(first.value, executable + ' exited before startup');
  return first.value;
}

export async function execute(rows, hostPath) {
  const {chromium} = createRequire(join(process.env.KITESURF_TEST_DEPS, 'package.json'))('playwright-core');
  const children = [], events = [];
  let browser;
  try {
    const port = await start(children, 'python3', ['-I', '-B', 'tools/wpt-test262-server.py']);
    assert.match(port, /^\d+$/);
    let command = [process.execPath, 'host/ks-serve.mjs'];
    if (hostPath) command = [hostPath];
    const endpoint = await start(children, command[0], [...command.slice(1), '--port', '0']);
    browser = await chromium.connectOverCDP(endpoint.match(/ws:\/\/\S+/)[0]);
    for (const row of rows) {
      if (row.unsupported) events.push(null);
      else events.push(await capture(browser, 'http://127.0.0.1:' + port, row));
    }
    return events;
  } finally {
    await browser?.close().catch(() => {});
    for (const child of children) child.kill();
  }
}

// Only the target's compile event establishes a parse/early exception.
// A failed *dependency* is a resolution error for the importing module.
// A dynamic import during evaluation must not change the root's phase.
export function classify(row, trace) {
  if (row.unsupported) {
    assert.equal(trace, null);
    return {status:'unsupported', reason:row.unsupported};
  }
  assert(trace);
  if (trace.problem) {
    assert(['timeout','navigation','transport'].includes(trace.problem));
    if (trace.problem === 'timeout') return {status:'timeout'};
    return {status:'harness_setup', reason:trace.problem};
  }
  const {child, completion, reports, scripts, failed, resources, phases} = trace;
  const setup = reason => ({status:'harness_setup', reason});
  if (!child?.started || resources.length || child.errors.some(e => e.setup)) return setup('load-or-setup');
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
