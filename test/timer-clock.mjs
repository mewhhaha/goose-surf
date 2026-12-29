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

// These also run in a worker.
const lateness = async ms => {
  const late = [];
  for (let i = 0; i < 40; i++) {
    const from = performance.now(), date = Date.now();
    await new Promise(done => setTimeout(done, ms));
    late.push(performance.now() - from - ms);
    if (Date.now() - date < ms) throw Error(`setTimeout ${ms} is early by Date`);
  }
  return late.sort((a, b) => a - b);
};
const beat = () => new Promise(done => {
  const from = performance.now(), late = [];
  const id = setInterval(() => {
    late.push(performance.now() - from - 40 * (late.length + 1));
    if (late.length === 30) { clearInterval(id); done(late); }
  }, 40);
});
const checkLate = (where, ms, late) => {
  assert.ok(late[0] >= 0, `${where}: setTimeout ${ms} came ${-late[0]} ms early`);
  assert.ok(late[10] < 1, `${where}: setTimeout ${ms} is late by ${late[10]} ms and more in most turns`);
};
const checkBeat = (where, late) => {
  assert.ok(Math.min(...late) >= 0, `${where}: setInterval came early: ${late}`);
  assert.ok(Math.min(...late.slice(-5)) < 5, `${where}: setInterval drifts: ${late}`);
};
try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  await page.setContent('<!doctype html><p>timers');
  for (const ms of [5, 16]) checkLate('page', ms, await page.evaluate(lateness, ms));
  checkBeat('page', await page.evaluate(beat));
  const worker = await page.evaluate(source => new Promise((done, fail) => {
    const worker = new Worker(URL.createObjectURL(new Blob([source])));
    worker.onmessage = event => done(event.data);
    worker.onerror = event => fail(Error(event.message));
  }), `(async () => postMessage([await (${lateness})(5), await (${beat})()]))()`);
  checkLate('worker', 5, worker[0]);
  checkBeat('worker', worker[1]);

  // A page that was busy goes on with the beat, not with a turn for each it missed.
  const after = await page.evaluate(() => new Promise(done => {
    const from = performance.now(), times = [];
    const id = setInterval(() => {
      times.push(performance.now() - from);
      if (times.length === 1) while (performance.now() - from < 150);
      if (times.length === 5) { clearInterval(id); done(times); }
    }, 40);
  }));
  // The turn missed at 80 comes when the page is free, and those at 160, 200 and 240 follow.
  assert.ok(after[1] >= 150 && after[2] - after[1] < 40 && after[2] >= 160 && after[4] >= 240, `busy page: ${after}`);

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
