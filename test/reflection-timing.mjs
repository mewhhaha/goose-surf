// Diagnostic only. Surface the pinned executor's existing wall-time laps on
// Surf's disposable copy. WPT_PROFILE would add a CDP request to every file.
import assert from 'node:assert/strict';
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

export function scopeLaps(source, tests) {
  assert.equal(sha256File(process.env.TESTS),selection,'#255 ordered selection');
  assert.equal(tests.length,824);
  assert(watch.every(id => tests.includes(id)));
  const anchor = 'const prof = PROFILE ? { phases: {}, scrapeIters: 0 } : null;';
  assert.equal(source.split(anchor).length,2,'unexpected pinned executor');
  return source.replace(anchor,anchor.replace('PROFILE',JSON.stringify(watch)+'.includes(testPath)'));
}

export function receipt(rows, results, runner) {
  const metrics = [];
  const number = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  for (const [index,r] of rows.entries()) {
    if (!watch.includes(r.test)) continue;
    const outcome = results[r.test];
    // Null means unobserved. A measured zero or zero scrape attempts is meaningful.
    const laps = Object.fromEntries(phases.map(k => [k,number(r.profile?.phases?.[k])]));
    metrics.push({test:r.test,index,actual:outcome.actual,pass:outcome.pass,failed:outcome.failed.length,
      durationMs:number(r.durationMs),scrapeIters:number(r.profile?.scrapeIters),...laps});
  }
  const timingComplete = new Set(metrics.map(r=>r.test)).size === watch.length &&
    metrics.length === watch.length && metrics.every(r=>r.durationMs !== null && r.scrapeIters !== null);
  const {wpt,upstream} = loadManifest().revisions;
  return {build:buildIds(),node:process.version,wpt,upstream,selection,executor:sha256File(runner),
    workers:5,timeoutMs:31000,once:true,total:rows.length,timingComplete,metrics};
}
