// Diagnostic only. Surface the pinned executor's existing wall-time laps on
// Surf's disposable copy. WPT_PROFILE would add a CDP request to every file.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { buildIds, loadManifest, sha256File } from './manifest.mjs';

const watch = [
  ...'embedded forms grouping metadata misc obsolete sections tabular text'.split(' ')
    .map(name => '/html/dom/reflection-' + name + '.html'),
  '/html/semantics/scripting-1/the-template-element/reflect-html-for.html',
  '/html/dom/historical.html',
  '/dom/nodes/Element-webkitMatchesSelector.html',
  '/css/cssom-view/idlharness.html',
];
const phases = ['gotoMs','detectMs','scrapeEvalMs','pathCheckMs','drainMs','scrapeSleepMs'];
const selection = '764c58b827a0c2c67c5f1fb8da080be79907994e4788f5c1a0bc66e85a40bcde';

// Copied into the temporary Node executor, never into a document. Each entry
// is the first event of its kind, in delivery order, relative to runOne's t0.
// requestfinished measures delivery of reflection.js, not script execution.
function observeReadiness(page, expected, t0, now = Date.now) {
  const events = [];
  const mark = name => {
    if (!events.some(([key]) => key === name)) events.push([name, now() - t0]);
  };
  const scriptURL = new URL('/html/dom/reflection.js', expected).href;
  let script, committed = false;
  const current = () => page.url() === expected;
  const listeners = {
    framenavigated(frame) {
      if (frame === page.mainFrame() && current()) {
        committed = true;
        mark('commit');
      }
    },
    request(req) {
      if (!script && req.url() === scriptURL && req.frame() === page.mainFrame()) {
        script = req;
        mark('scriptRequest');
      }
    },
    requestfinished(req) { if (req === script) mark('scriptFinished'); },
    requestfailed(req) { if (req === script) mark('scriptFailed'); },
    domcontentloaded() { if (committed && current()) mark('dom'); },
    load() { if (committed && current()) mark('load'); },
  };
  for (const [event, fn] of Object.entries(listeners)) page.on(event, fn);
  mark('goto');
  return {
    settle(ok, error) {
      mark(ok ? 'resolved' : error?.name === 'TimeoutError' ? 'timeout' : 'rejected');
    },
    stop() {
      for (const [event, fn] of Object.entries(listeners)) page.off(event, fn);
      mark('stop');
      return events;
    },
  };
}

export function scopeLaps(source, tests) {
  assert.equal(sha256File(process.env.TESTS),selection,'#255 ordered selection');
  assert.equal(tests.length,824);
  assert(watch.every(id => tests.includes(id)));
  const anchor = 'const prof = PROFILE ? { phases: {}, scrapeIters: 0 } : null;';
  assert.equal(source.split(anchor).length,2,'unexpected pinned executor');
  const scoped = source.replace(anchor,anchor.replace('PROFILE',JSON.stringify(watch)+'.includes(testPath)'));
  // Reconstruct the exact runner from the first pair (51071811039) before
  // adding observers. Keep goto's existing promise, error handling and deadline.
  assert.equal(createHash('sha256').update(scoped).digest('hex'),
    'cac64b49d9d5a22f1be3c0248da7921572d4437f04e83672ec6276f6c23520bf');
  return scoped
    .replace('let lapT = Date.now();', 'let readiness; let lapT = Date.now();')
    .replace('let navigated = true;', () => `let navigated = true;
      if (prof) readiness = (${observeReadiness})(page, expectedUrl.href, t0);`)
    .replace('.catch(() => { navigated = false; });',
      `.catch(error => { navigated = false; readiness?.settle(false, error); });
      if (navigated) readiness?.settle(true);`)
    .replace('page.off("console", onConsole);', `if (readiness) prof.readiness = readiness.stop();
    page.off("console", onConsole);`);
}

export function receipt(rows, results, runner) {
  const metrics = [];
  const number = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  for (const [index,r] of rows.entries()) {
    if (!watch.includes(r.test)) continue;
    const outcome = results[r.test];
    // Null means unobserved. A measured zero or zero scrape attempts is meaningful.
    const laps = Object.fromEntries(phases.map(k => [k,number(r.profile?.phases?.[k])]));
    const readiness = r.profile?.readiness ?? null;
    if (readiness !== null) {
      const allowed = ['goto','commit','scriptRequest','scriptFinished','scriptFailed',
        'dom','load','resolved','rejected','timeout','stop'];
      assert(Array.isArray(readiness) && readiness.length <= allowed.length &&
        readiness.every(e => Array.isArray(e) && e.length === 2 &&
          allowed.includes(e[0]) && number(e[1]) !== null));
    }
    metrics.push({test:r.test,index,actual:outcome.actual,pass:outcome.pass,failed:outcome.failed.length,
      durationMs:number(r.durationMs),scrapeIters:number(r.profile?.scrapeIters),...laps,readiness});
  }
  const timingComplete = new Set(metrics.map(r=>r.test)).size === watch.length &&
    metrics.length === watch.length && metrics.every(r=>r.durationMs !== null && r.scrapeIters !== null);
  const readinessComplete = timingComplete && metrics.every(({readiness}) =>
    readiness?.[0]?.[0] === 'goto' && readiness.at(-1)?.[0] === 'stop' &&
    readiness.some(([event]) => ['resolved','timeout','rejected'].includes(event)));
  const {wpt,upstream} = loadManifest().revisions;
  return {build:buildIds(),node:process.version,wpt,upstream,selection,executor:sha256File(runner),
    workers:Number(process.env.WORKERS),timeoutMs:31000,once:true,total:rows.length,timingComplete,readinessComplete,metrics};
}
