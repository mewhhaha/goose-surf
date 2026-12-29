// What compiled code can't do itself is done with the frames of all calls
// around it written out. The time that takes must not grow with how many there
// are, and what those frames say must stay true: in the stacks of errors, after
// something was caught halfway, and after constructors that ran in between.
// KS_HOST names a native host; without it the Node host runs.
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

// `count` functions that call each other, with the work in the last.
const nested = (count, work) => {
  let source = '';
  for (let i = 0; i < count; i++) source += `const f${i} = (a, n) => { let r = ${i + 1 === count ? 'work(a, n)' : `f${i + 1}(a, n)`}; return r + 1; };\n`;
  return new Function('work', `${source}return f0;`)(work);
};
const time = nested => {
  // A getter that no short way knows.
  const slow = new Proxy({}, {get: () => 1}), best = {};
  const read = (a, n) => { let sum = 0; for (let i = 0; i < n; i++) sum += a.x; return sum; };
  const run = {few: eval(nested)(2, read), many: eval(nested)(30, read)};
  for (let i = 0; i < 12; i++) for (const depth of ['few', 'many']) {
    const from = performance.now();
    for (let k = 0; k < 200; k++) run[depth](slow, 50);
    best[depth] = Math.min(best[depth] ?? Infinity, performance.now() - from);
  }
  return best;
};
const stacks = () => {
  const names = e => e.stack.split('\n').map(l => /at (?:new )?(?:Object\.)?(\w+)/.exec(l)?.[1]).filter(n => /^(top|middle|low|thrower|again)$/.test(n)).join();
  const odd = new Proxy({}, {get: (_, k) => { if (k === 'bad') throw new Error('bad'); return 1; }});
  class Thing { constructor(n) { this.n = odd.x + n; for (let i = 0; i < 3; i++) this.n += odd.y; if (n % 5 === 4) throw new Error('thing'); } }
  const seen = {}, note = (what, value) => { (seen[what] ??= new Set()).add(value); };
  function thrower(n) { return n % 3 ? odd.ok : odd.bad; }
  function low(n) {
    let r = odd.a;
    try { r += new Thing(n).n; } catch (e) { note('thing', e.message); r -= odd.b; }
    note('low', names(new Error()));
    r += thrower(n);
    return r + odd.c;
  }
  function middle(n) {
    let r = 0;
    for (let i = 0; i < 2; i++) {
      try { r += low(n + i); } catch (e) { note('caught', names(e)); r += odd.d; }
      note('middle', names(new Error()));
    }
    return r;
  }
  function again(n, deep) { return deep ? again(n, deep - 1) + odd.e : middle(n); }
  function top(n) { const r = again(n, 2) + middle(n); note('top', names(new Error())); return r; }
  let sum = 0;
  for (let n = 0; n < 3000; n++) sum += top(n) + [3, 1, 2].sort((a, b) => a * odd.x - b).length;
  return {sum, ...Object.fromEntries(Object.entries(seen).map(([k, v]) => [k, [...v].sort()]))};
};

try {
  let output = '';
  const url = await new Promise((done, fail) => {
    host.stdout.setEncoding('utf8').on('data', s => { output += s; const m = /ws:\/\/\S+(?=\s)/.exec(output); if (m) done(m[0]); });
    host.once('exit', code => fail(new Error('the host left with ' + code)));
  });
  const browser = await chromium.connectOverCDP(url), page = await browser.newPage();
  const around = 'middle,again,again,again,top', near = 'middle,top';
  assert.deepEqual(await page.evaluate(stacks), {sum: 9664600, thing: ['thing'], top: ['top'], middle: [around, near],
    low: ['low,' + around, 'low,' + near], caught: ['thrower,low,' + around, 'thrower,low,' + near]});
  const {few, many} = await page.evaluate(time, `(${nested})`), times = `${few.toFixed(1)} ms with few calls around, ${many.toFixed(1)} with many`;
  console.log(times);
  assert.ok(many < 1.6 * few, times);
  await browser.close();
} finally {
  if (host.exitCode === null) { host.kill(); await exited; }
}
