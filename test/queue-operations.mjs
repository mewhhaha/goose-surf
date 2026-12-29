// Dropping the oldest entry of a Map, shift() and splice() must not cost more
// with every entry dropped or element held, and must leave what the slow way
// leaves. KS_HOST names a native host; without it the Node host runs.
// --chromium checks the expectations in the browser CHROMIUM names.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const reference = process.argv.includes('--chromium');
const native = process.env.KS_HOST;
let host, browser;

// Random programs against a model that never calls the methods under test.
function compare() {
  let seed = 12345;
  const random = n => { seed = Math.imul(seed ^ seed >>> 15, 0x2c1b3c6d) + 0x9e3779b9 | 0; return (seed >>> 8) % n; };
  const rubble = () => { for (let i = 0; i < 300; i++) if ([i, {i}, i].length !== 3) throw Error(); };
  const show = a => JSON.stringify(Array.from({length: a.length}, (_, i) => i in a ? [a[i]?.v ?? a[i]] : 0));
  for (let round = 0; round < 1500; round++) {
    let real = [], model = [];
    for (let i = random(4) ? random(12) : random(150); i--;) { const v = random(3) ? i : {v: 'o' + i}; real.push(v); model[model.length] = v; }
    for (let i = random(3); i--;) { const at = random(real.length + 1); delete real[at]; delete model[at]; }
    for (let step = 0; step < 12; step++) {
      const n = model.length, front = random(3) === 0;
      const start = front ? 0 : random(n + 1), count = front ? Math.min(n, 1) : random(3) ? Math.min(n - start, random(3)) : random(n - start + 1);
      const items = front ? [] : Array.from({length: random(4) ? random(3) : random(40)}, (_, i) => 'n' + i);
      const next = [], gone = [];
      next.length = n - count + items.length;
      gone.length = count;
      for (let i = 0; i < n; i++) if (i in model) {
        if (i < start) next[i] = model[i];
        else if (i < start + count) gone[i - start] = model[i];
        else next[i - count + items.length] = model[i];
      }
      items.forEach((v, i) => { next[start + i] = v; });
      if (front && random(2)) {
        const got = real.shift();
        if (got !== gone[0]) return `round ${round}: shift`;
      } else if (show(real.splice(start, count, ...items)) !== show(gone)) return `round ${round}: removed`;
      model = next;
      if (random(2)) { real.push(step); model[model.length] = step; }
      if (!random(4)) rubble();
      if (show(real) !== show(model)) return `round ${round}: ${show(real)} for ${show(model)}`;
    }
  }
  for (let round = 0; round < 1500; round++) {
    const map = new Map, set = new Set;
    let log = [], cursors = []; // the log keeps dropped entries, a cursor is a place in it
    for (let step = 0; step < 60; step++) {
      const live = log.filter(e => e.live), key = random(12), found = live.find(e => e.key === key);
      switch (random(7)) {
        case 0: case 1: map.set(key, step); set.add(key); if (found) found.value = step; else log.push({key, value: step, live: true}); break;
        case 2: if (map.delete(key) !== !!found || set.delete(key) !== !!found) return `round ${round}: delete`; if (found) found.live = false; break;
        case 3: { const first = map.keys().next().value;
          if (first !== live[0]?.key || first !== set.values().next().value) return `round ${round}: first`;
          map.delete(first); set.delete(first); if (live[0]) live[0].live = false; break; }
        case 4: if (!random(5)) { map.clear(); set.clear(); live.forEach(e => { e.live = false; }); } break;
        case 5: cursors.push({map: map.entries(), set: set.values(), at: 0}); break;
        case 6: for (const c of cursors) {
          while (!c.done && c.at < log.length && !log[c.at].live) c.at++;
          const e = c.done ? undefined : log[c.at++], a = c.map.next(), b = c.set.next();
          if (!e) c.done = true;
          if (a.done !== !e || b.done !== !e || e && (a.value[0] !== e.key || a.value[1] !== e.value || b.value !== e.key)) return `round ${round}: cursor`;
        }
      }
      if (!random(10)) rubble();
      const now = log.filter(e => e.live).map(e => e.key).join();
      if ([...map.keys()].join() !== now || [...set].join() !== now) return `round ${round}: order`;
    }
  }
  return 'ok';
}

// Each took ten seconds or more when its cost grew with the length.
function grow() {
  const slow = [], limit = 5000;
  const time = (name, n, step) => {
    const start = performance.now();
    for (let i = 0; i < n; i++) if (step(i), !(i & 255) && performance.now() - start > limit) return slow.push(`${name}: ${i} of ${n}`);
  };
  const list = n => Array.from({length: n}, (_, i) => i);
  const map = new Map, set = new Set, queue = list(200000), rows = list(40000);
  time('Map', 100000, i => { map.set(i, i); if (map.size > 100) map.delete(map.keys().next().value); });
  time('Set', 100000, i => { set.add(i); if (set.size > 100) { const [first] = set; set.delete(first); } });
  time('shift', 200000, () => queue.shift());
  time('splice', 40000, i => { rows.splice(20000, 1); rows.splice(39000, 0, i); });
  return slow.join() || 'ok';
}

try {
  if (reference) browser = await chromium.launch({executablePath: process.env.CHROMIUM});
  else {
    host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
    const [line] = await once(host.stdout, 'data');
    browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  }
  const page = await browser.newPage();
  await page.setContent('<!doctype html><body>');
  assert.equal(await page.evaluate(compare), 'ok');
  assert.equal(await page.evaluate(grow), 'ok');

  // The places an array has moved away from are free again.
  const cdp = await page.context().newCDPSession(page);
  const used = async () => { await cdp.send('HeapProfiler.collectGarbage'); return (await cdp.send('Runtime.getHeapUsage')).usedSize; };
  await page.evaluate(() => { globalThis.kept = Array.from({length: 1000}, (_, i) => i); });
  const before = await used();
  await page.evaluate(() => {
    for (let i = 0; i < 500000; i++) { kept.push(i); kept.shift(); }
    for (let i = 0; i < 500000; i++) kept.push(i);
    while (kept.length > 1000) kept.shift();
  });
  const grown = await used() - before;
  assert.ok(grown < 1 << 20, `${grown} bytes more for as many elements`);
  assert.deepEqual(await page.evaluate(() => [kept.length, kept[0], kept[999]]), [1000, 499000, 499999]);
  console.log('ok queue operations');
} finally {
  if (reference) await browser?.close();
  host?.kill();
}
process.exit();
