// Offline only. Simulate the three public callbacks and Puppeteer notifications.
// No WPT script, socket, browser or engine runs here.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { runInNewContext } from 'node:vm';
import { observe } from './reflection-milestones.mjs';

const base = 'http://127.0.0.1:8000';
const scenarios = ['complete', 'inactive', 'no-registration', 'no-results', 'failure',
  'short', 'extra', 'wrong-total', 'bad-status', 'no-dom', 'no-load', 'page-error'];
for (const mode of ['control', 'template']) {
  const count = mode === 'template' ? 403 : 13;
  for (const scenario of scenarios) {
    const page = new EventEmitter();
    let init;
    page.evaluateOnNewDocument = (fn, ...args) => {
      init = context => runInNewContext('(' + fn.toString() + ')(...args)', { ...context, args });
    };
    page.goto = async (href, options) => {
      assert.deepEqual(options, { timeout:31000 });
      page.url = () => href;
      const document = new EventEmitter();
      document.addEventListener = document.on;
      document.removeEventListener = document.off;
      let state, result, complete;
      init({
        document, location:new URL(href),
        console:{ log:text => page.emit('console', {type:()=>'log', text:()=>text}) },
        add_test_state_callback:fn => { state = fn; },
        add_result_callback:fn => { result = fn; },
        add_completion_callback:fn => { complete = fn; },
      });
      const load = file => document.emit('load', {target:{localName:'script', src:base+file}});
      load('/resources/testharnessreport.js');
      assert(!state && !result && !complete);
      if (scenario !== 'inactive') {
        load('/resources/testharness.js');
        assert(state && result && complete);
        const total = count + (scenario === 'short' ? -1 : scenario === 'extra' ? 1 : 0);
        const tests = Array.from({length:total}, (_, i) => ({status:Number(i === 0 && scenario === 'failure')}));
        for (const test of tests) {
          if (scenario !== 'no-registration') { state(test); state(test); }
          if (scenario !== 'no-results') result(test);
        }
        if (scenario !== 'no-dom') page.emit('domcontentloaded');
        if (scenario !== 'no-load') page.emit('load');
        if (scenario === 'page-error') page.emit('pageerror');
        complete(scenario === 'wrong-total' ? tests.slice(1) : tests, {status:Number(scenario === 'bad-status')});
      } else {
        page.emit('domcontentloaded');
        page.emit('load');
      }
      return {status:()=>200};
    };
    const {ok, events} = await observe(page, base, mode);
    assert.equal(ok, scenario === 'complete', scenario);
    assert.equal(page.eventNames().length, 0);
    if (ok) assert.deepEqual(events, ['active','registered','result-1',
      ...(count === 403 ? ['result-38','result-76','result-365','result-403'] : ['result-13']),
      'dom','load','complete','resolved']);
    if (scenario === 'inactive') assert(events.includes('inactive'));
    if (scenario === 'failure') assert(events.includes('failed'));
    if (['short','extra','wrong-total','bad-status'].includes(scenario)) assert(events.includes('invalid'));
  }
  console.log(mode, 'synthetic checks', scenarios.length);
}
