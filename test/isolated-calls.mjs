// Tools run their scripts in isolated worlds. Compiled code there calls the
// members of nodes that the host answers itself as directly as code of the page
// does, unless a script has put something else in their place. KS_HOST names a
// native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');

const time = () => {
  const e = document.querySelector('main'), given = new String('class');
  const ask = {
    direct: n => { let r = 0; for (let i = 0; i < n; i++) if (e.getAttribute('class') && e.hasAttribute('class') && e.hasChildNodes()) r++; return r; },
    // A name that isn't a string yet gets the JavaScript's answer.
    script: n => { let r = 0; for (let i = 0; i < n; i++) if (e.getAttribute(given) && e.hasAttribute(given) && e.hasChildNodes()) r++; return r; },
  };
  const best = {};
  for (let i = 0; i < 12; i++) for (const way in ask) {
    const from = performance.now();
    if (ask[way](2000) !== 2000) throw new Error(way);
    best[way] = Math.min(best[way] ?? Infinity, performance.now() - from);
  }
  return best;
};
// Everything a loop gets from these members, before and after one is replaced.
const answers = mine => {
  const main = document.querySelector('main'), seen = {}, note = (k, v) => { (seen[k] ??= new Set()).add(String(v?.nodeName ?? v)); };
  const look = at => {
    for (let i = 0; i < 3000; i++) {
      note(at + 'get', main.getAttribute('class')); note(at + 'none', main.getAttribute('CLASSES')); note(at + 'has', main.hasAttribute('CLASS'));
      note(at + 'kids', main.hasChildNodes()); note(at + 'made', document.createElement('B')); note(at + 'text', document.createElement('i').getAttribute('x'));
      try { main.getAttribute.call(i % 2 ? {} : main, 'class'); note(at + 'other', 'fine'); } catch (e) { note(at + 'other', e.name); }
    }
  };
  look('');
  Element.prototype.getAttribute = () => mine;
  look('own ');
  return Object.fromEntries(Object.entries(seen).map(([k, v]) => [k, [...v].sort().join()]));
};
const want = mine => ({
  get: 'x', none: 'null', has: 'true', kids: 'true', made: 'B', text: 'null', other: 'TypeError,fine',
  'own get': mine, 'own none': mine, 'own has': 'true', 'own kids': 'true', 'own made': 'B', 'own text': mine, 'own other': 'fine',
});

try {
  let output = '';
  const url = await new Promise((done, fail) => {
    host.stdout.setEncoding('utf8').on('data', s => { output += s; const m = /ws:\/\/\S+(?=\s)/.exec(output); if (m) done(m[0]); });
    host.once('exit', code => fail(new Error('the host left with ' + code)));
  });
  const browser = await chromium.connectOverCDP(url), page = await browser.newPage(), cdp = await page.context().newCDPSession(page);
  await page.setContent('<!doctype html><main class=x>y</main>');
  const frameId = (await cdp.send('Page.getFrameTree')).frameTree.frame.id;
  const {executionContextId} = await cdp.send('Page.createIsolatedWorld', {frameId, worldName: 'tool'});
  const run = async (f, contextId, ...args) => {
    const {result, exceptionDetails} = await cdp.send('Runtime.evaluate', {expression: `(${f})(...${JSON.stringify(args)})`, contextId, returnByValue: true});
    assert.equal(exceptionDetails, undefined, JSON.stringify(exceptionDetails));
    return result.value;
  };
  const {direct, script} = await run(time, executionContextId), times = `${direct.toFixed(1)} ms, ${script.toFixed(1)} from the JavaScript`;
  console.log(times);
  assert.ok(direct < 0.3 * script, times);
  assert.deepEqual(await run(answers, executionContextId, 'mine'), want('mine'));
  await browser.close();
} finally {
  if (host.exitCode === null) { host.kill(); await exited; }
}
