// What a script still holds stays as it was while the collector clears up around it,
// between tasks and in the middle of a script.
// KS_HOST names a native host, without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
let failed = 0;
try {
  let said = '';
  while (!/ws:\S+/.test(said)) said += String((await once(host.stdout, 'data'))[0]);
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(said)[0]);
  const check = async (name, run) => {
    const page = await browser.contexts()[0].newPage();
    try {
      await page.setContent('<!doctype html><title>objects</title><body>');
      const cdp = await page.context().newCDPSession(page);
      await run(page, () => cdp.send('HeapProfiler.collectGarbage'));
      console.log('ok   ' + name);
    } catch (e) {
      failed++;
      console.log(`FAIL ${name}: ${e.message}`);
    }
    await page.close();
  };

  // Each kind makes something from a number and tells what is wrong with it later.
  const setup = page => page.evaluate(() => {
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const kinds = [
      i => { const o = {i, name: 'n' + i, list: [i, {i}]}; return () => same(o, {i, name: 'n' + i, list: [i, {i}]}); },
      // With a gap between its properties
      i => { const o = {a: i, b: i + 1}; const other = {c: 1}; o.c = 'c' + i; delete o.b; other.d = 2; o.d = [i]; return () => same(o, {a: i, c: 'c' + i, d: [i]}) && other.d === 2; },
      i => { let v = i; const o = {before: i, get x() { return v; }, set x(w) { v = w + 1; }}; Object.defineProperty(o, 'y', {get: () => 'y' + i, enumerable: true}); return () => { o.x = i; const ok = o.x === i + 1 && o.y === 'y' + i && o.before === i; v = i; return ok; }; },
      // With an index of its names
      i => { const o = {}; for (let k = 0; k < 40; k++) o['k' + k] = i + k; for (let k = 0; k < 40; k += 3) delete o['k' + k]; return () => { for (let k = 0; k < 40; k++) if (o['k' + k] !== (k % 3 ? i + k : undefined)) return false; return Object.keys(o).length === 26; }; },
      i => { const a = []; for (let k = 0; k < i % 90; k++) a.push(k * i); a.length = Math.min(a.length, 70); return () => { a.push('end'); const ok = a.length === Math.min(i % 90, 70) + 1; a.pop(); return ok && a.every((v, k) => v === k * i); }; },
      i => { let n = i; const deep = {n}; const up = () => { let m = n; return () => m + deep.n; }; const f = up(); n = 0; return () => f() === 2 * i && n === 0; },
      i => { const key = {i}; const m = new Map([[1, 'one'], [key, i], ['s' + i, [i]], [2, 'two']]); m.delete(1); const it = m.keys(); it.next(); const w = new WeakMap([[key, {i}]]); return () => { const rest = [...m.values()]; return m.get(key) === i && same(rest, [i, [i], 'two']) && w.get(key).i === i && it[Symbol.toStringTag] === 'Map Iterator' && m.size === 3; }; },
      // An iterator that waits in the middle
      i => { const s = new Set([5, 6, i + 10, 'last' + i]); const it = s.values(); it.next(); it.next(); s.delete(5); let left; return () => { left ??= [...it]; return same(left, [i + 10, 'last' + i]); }; },
      i => { const u = new Uint16Array(i % 700 + 1); u.fill(i); const part = new Uint8Array(u.buffer, 0, 2); return () => u.every(v => v === (i & 65535)) && part[0] === (i & 255); },
      i => { const target = {i}; const f = function (a) { return this.i + a; }.bind(target); const p = new Proxy(target, {get: (t, k) => k === 'z' ? i : t[k]}); const r = new WeakRef(target); return () => f(1) === i + 1 && p.z === i && p.i === i && r.deref() === target; },
      i => { const g = (function* () { let a = [i]; for (;;) { const b = {a}; a = [yield b.a[0]]; } })(); g.next(); return () => g.next(i).value === i; },
      i => { class A { #p = [i]; get p() { return this.#p[0]; } } const o = new (class extends A { q = 'q' + i; }); return () => o.p === i && o.q === 'q' + i; },
    ];
    window.kept = new Map;
    window.make = (from, to) => { for (let i = from; i < to; i++) kept.set(i, kinds[i % kinds.length](i)); };
    // Leaves gaps of many lengths
    window.drop = n => { for (const i of [...kept.keys()]) if ((i * 2654435761 >>> 8) % 7 < n) kept.delete(i); };
    window.wrong = () => [...kept].filter(([, ok]) => !ok()).map(([i]) => i + ' of kind ' + i % kinds.length).slice(0, 5);
    // Enough for the collector to come while this runs
    window.churn = () => { let n = 0; for (let i = 0; i < 2600; i++) n += new Array(4000).fill({i}).length; for (let i = 0; i < 90000; i++) n += Object.keys({i, a: [i]}).length; return n; };
  });
  await check('objects between tasks', async (page, collect) => {
    await setup(page);
    for (let round = 0; round < 5; round++) {
      await page.evaluate(round => { make(round * 4000, round * 4000 + 4000); drop(round % 3 + 1); }, round);
      await collect();
      assert.deepEqual(await page.evaluate(() => wrong()), []);
    }
    await page.evaluate(() => kept.clear());
    await collect();
    await page.evaluate(() => make(1, 3000));
    assert.deepEqual(await page.evaluate(() => wrong()), []);
  });
  await check('objects in the middle of a script', async (page, collect) => {
    await setup(page);
    await page.evaluate(() => { make(0, 3000); drop(2); });
    await collect();
    const wrong = await page.evaluate(() => {
      const out = [];
      for (let round = 1; round < 4; round++) { make(round * 3000, round * 3000 + 3000); drop(round); churn(); out.push(...window.wrong()); }
      return out;
    });
    assert.deepEqual(wrong, []);
    await collect();
    assert.deepEqual(await page.evaluate(() => window.wrong()), []);
  });
  // Without a gap before it, the first part of the object stays where it is.
  await check('an old object that loses a property', async (page, collect) => {
    await page.evaluate(() => { window.old = Array.from({length: 300}, (_, i) => ({a: i, b: 1, c: 'c' + i, d: [i]})); });
    await collect();
    for (const i of [250, 120, 7]) {
      await page.evaluate(i => { delete old[i].b; }, i);
      await collect();
      const got = await page.evaluate(i => [JSON.stringify(old[i]), old.filter((o, k) => o.a !== k || o.c !== 'c' + k || o.d[0] !== k).length], i);
      assert.deepEqual(got, [`{"a":${i},"c":"c${i}","d":[${i}]}`, 0]);
    }
  });
  // The scope of a block has ended when the function goes on after it.
  await check('a function that went on after waiting in a block', async page => {
    const got = await page.evaluate(async () => {
      const wait = async () => {
        var n = 0; const g = () => n;
        for (let j = 0; j < 3; j++) { const w = {a: 1}; if (w) await null; n += w.a; }
        while (n < 24000000) n += new Array(4000).fill(1).length;
        return g();
      };
      function* give() {
        var n = 0; const g = () => n;
        for (let j = 0; j < 3; j++) { const w = {a: 1}; if (w) yield j; n += w.a; }
        while (n < 24000000) n += new Array(4000).fill(1).length;
        yield g();
      }
      return [await wait(), [...give()].join()];
    });
    assert.deepEqual(got, [24000003, '0,1,2,24000003']);
  });
  await browser.close();
} finally { host.kill(); }
process.exit(failed ? 1 : 0);
