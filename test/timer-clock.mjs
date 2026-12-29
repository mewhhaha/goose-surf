// Timers come soon after their time and never before it, and an interval
// keeps its beat. KS_HOST names a native host; without it the Node host runs.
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

// How late a quarter of the timers are at most. These also run in a worker.
const lateness = async ms => {
  const late = [];
  for (let i = 0; i < 24; i++) {
    const from = performance.now(), date = Date.now();
    await new Promise(done => setTimeout(done, ms));
    late.push(performance.now() - from - ms);
    if (late[i] < 0) throw Error(`setTimeout ${ms} came ${-late[i]} ms early`);
    if (Date.now() - date < ms) throw Error(`setTimeout ${ms} is early by Date`);
  }
  return late.sort((a, b) => a - b)[6];
};
// How much later the last turns of an interval are than its first ones.
const drift = () => new Promise((done, fail) => {
  const from = performance.now(), late = [];
  const id = setInterval(() => {
    late.push(performance.now() - from - 40 * (late.length + 1));
    if (late.at(-1) < 0) { clearInterval(id); fail(Error(`setInterval came early: ${late}`)); }
    if (late.length === 30) { clearInterval(id); done(Math.min(...late.slice(-5)) - Math.min(...late.slice(0, 5))); }
  }, 40);
});
// A busy machine makes some rounds late, but not all of them.
const best = async (limit, measure, what) => {
  let least = Infinity, most;
  for (let i = 0; i < 6; i++) {
    least = Math.min(least, await measure());
    most = await limit();
    if (least < most) return;
  }
  assert.fail(`${what}: ${least} ms at best, not below ${most}`);
};
// How late a timer of this process is, which is what the machine allows.
const plain = async ms => {
  const late = [];
  for (let i = 0; i < 24; i++) {
    const from = performance.now();
    await new Promise(done => setTimeout(done, ms));
    late.push(Math.max(0, performance.now() - from - ms));
  }
  return late.sort((a, b) => a - b)[6];
};
const check = async (where, run) => {
  for (const ms of [5, 16]) await best(async () => await plain(ms) + 1.5, () => run(lateness, ms), `${where}: setTimeout ${ms} is late`);
  await best(() => 5, () => run(drift), `${where}: setInterval drifts`);
};
try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  await page.setContent('<!doctype html><p>timers');
  await check('page', (measure, ms) => page.evaluate(measure, ms));
  await check('worker', (measure, ms) => page.evaluate(source => new Promise((done, fail) => {
    const worker = new Worker(URL.createObjectURL(new Blob([source])));
    worker.onmessage = event => { worker.terminate(); event.data.error ? fail(Error(event.data.error)) : done(event.data.value); };
    worker.onerror = event => fail(Error(event.message));
  }), `(${measure})(${ms}).then(value => postMessage({value}), error => postMessage({error: error.message}))`));

  // A page that was busy goes on with the beat, not with a turn for each it missed.
  // The turn missed at 80 comes when the page is free, and those at 160, 200 and 240 follow.
  await best(() => 30, () => page.evaluate(() => new Promise((done, fail) => {
    const from = performance.now(), times = [];
    const id = setInterval(() => {
      times.push(performance.now() - from);
      if (times.length === 1) while (performance.now() - from < 150);
      if (times.length < 5) return;
      clearInterval(id);
      if (times[1] < 150 || times[2] < 160 || times[4] < 240) fail(Error(`busy page: ${times}`));
      done(times[2] - times[1]);
    }, 40);
  })), 'the turn after a missed one');

  const wrong = await page.evaluate(async () => {
    let seed = 11;
    const random = n => (seed = seed * 48271 % 2147483647) % n;
    const wrong = [], order = [], all = [];
    for (let i = 0; i < 400; i++) {
      const ms = random(12), wait = random(150) / 100, from = performance.now();
      all.push(new Promise(done => {
        const id = setTimeout(() => {
          const now = performance.now();
          if (now < from + ms) wrong.push(`${i} came ${from + ms - now} ms early`);
          order.push([i, ms]);
          done();
        }, ms);
        if (!random(5)) { clearTimeout(id); done(); }
      }));
      // The clock moves on, in part, between some of them.
      if (random(3)) while (performance.now() < from + wait);
      if (!random(6)) await new Promise(done => { onmessage = done; postMessage(0, '*'); });
    }
    await Promise.all(all);
    for (let k = 1; k < order.length; k++) {
      const [i, ms] = order[k];
      const sooner = order.slice(0, k).find(other => other[1] === ms && other[0] > i);
      if (sooner) wrong.push(`${sooner[0]} before ${i}, both ${ms}`);
    }
    return wrong;
  });
  assert.deepEqual(wrong, []);

  // Idle time ends before the next timer. Of many tries, some take no time at all.
  const room = await page.evaluate(() => new Promise(done => requestIdleCallback(deadline => {
    let most = 0;
    for (const until = performance.now() + 30; performance.now() < until;) {
      const id = setTimeout(() => {}, 10);
      most = Math.max(most, deadline.timeRemaining());
      clearTimeout(id);
    }
    done(most);
  })));
  assert.ok(room > 5 && room <= 10, `idle for ${room} ms before a timer in 10`);

  // Set in one go, those with the same delay take turns as they were set.
  const turns = await page.evaluate(() => new Promise(done => {
    const seen = [];
    const id = setInterval(() => { seen.push('interval'); clearInterval(id); }, 20);
    setTimeout(() => seen.push('timeout'), 20);
    setTimeout(() => { seen.push('later'); done(seen); }, 25);
    setTimeout(() => seen.push('zero'), 0);
    setTimeout(() => seen.push('sooner'), 10);
    Promise.resolve().then(() => seen.push('microtask'));
  }));
  assert.deepEqual(turns, ['microtask', 'zero', 'sooner', 'interval', 'timeout', 'later']);
  await browser.close();
} finally {
  host.kill();
  await exited;
}
