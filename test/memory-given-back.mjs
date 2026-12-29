// A page gives memory back once it no longer uses it, and what it keeps stays as it was.
// A busy page keeps the memory that it needs again and again. Linux only: reads /proc.
// KS_HOST names a native host, without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFileSync, readdirSync} from 'node:fs';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const read = file => { try { return readFileSync(file, 'utf8'); } catch { return ''; } };
const tasks = pid => { try { return readdirSync(`/proc/${pid}/task`); } catch { return []; } };
const below = pid => tasks(pid).flatMap(t => read(`/proc/${pid}/task/${t}/children`).trim().split(/\s+/).filter(Boolean).flatMap(p => [p, ...below(p)]));
const own = pid => +(/^Private_Dirty:\s+(\d+)/m.exec(read(`/proc/${pid}/smaps_rollup`))?.[1] ?? 0) / 1024;

const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
let failed = 0;
try {
  let said = '';
  while (!/ws:\S+/.test(said)) said += String((await once(host.stdout, 'data'))[0]);
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(said)[0]);

  // Runs a check in a page of its own and tells it which process that page is.
  const check = async (name, run) => {
    const page = await browser.contexts()[0].newPage();
    try {
      await page.setContent('<!doctype html><title>memory</title><body>');
      await page.evaluate(() => { let s = 0; for (let i = 0; i < 3e5; i++) s += [i].length; return s; });
      const pid = below(host.pid).map(p => [own(p), p]).sort((a, b) => b[0] - a[0])[0][1];
      const cdp = await page.context().newCDPSession(page);
      await run(page, pid, () => cdp.send('HeapProfiler.collectGarbage'));
      console.log('ok   ' + name);
    } catch (e) {
      failed++;
      console.log(`FAIL ${name}: ${e.message}`);
    }
    await page.close();
  };

  const table = rows => {
    let html = '';
    for (let i = 0; i < rows; i++) html += `<tr><td>${i}<td>customer ${i}</tr>`;
    document.body.innerHTML = `<table>${html}</table>`;
    return document.body.offsetHeight;
  };
  await check('a cleared table', async (page, pid, collect) => {
    await page.evaluate(table, 40000);
    const full = own(pid);
    await page.evaluate(() => { document.body.innerHTML = ''; return document.body.offsetHeight; });
    await collect();
    await delay(200);
    assert(own(pid) < full * 0.4, `${own(pid).toFixed()} of ${full.toFixed()} MiB are left`);
    // What takes the place of the table is laid out as in a new page.
    const again = await page.evaluate(table, 3000);
    const rows = await page.evaluate(() => [...document.querySelectorAll('tr')].map(r => r.textContent).join());
    assert.equal(rows, Array.from({length: 3000}, (_, i) => `${i}customer ${i}`).join());
    const other = await browser.contexts()[0].newPage();
    await other.setContent('<!doctype html><body>');
    assert.equal(again, await other.evaluate(table, 3000));
    await other.close();
  });

  // The page adds entries about a long task to a list that it keeps. These
  // must not hold the room of what the task left. No collection is asked for.
  await check('objects of a long task', async (page, pid) => {
    const before = own(pid);
    await page.evaluate(() => { const all = []; for (let i = 0; i < 6e5; i++) all.push({i, k: 'k' + i % 9, v: i * 2}); return all.length; });
    await page.evaluate(() => 0);
    await delay(200);
    assert(own(pid) < before + 40, `${own(pid).toFixed()} MiB after ${before.toFixed()}`);
  });

  await check('collector lists beside kept objects', async (page, pid, collect) => {
    // What the page used before the first of them is not theirs.
    const add = () => page.evaluate(() => {
      window.kept ??= [];
      for (let n = 0; n < 2e5; n++) { const i = kept.length; kept.push({a: i, b: i, c: i, d: i, e: i, f: i, g: i, h: i, i, j: i, k: i, l: i}); }
    });
    await add(); await collect(); await delay(200);
    const before = own(pid);
    await add(); await collect(); await delay(200);
    // Without the lists about 300 bytes each, with them 400.
    const each = (own(pid) - before) * 1048576 / 2e5;
    assert(each < 330, `${each.toFixed()} bytes for each object`);
    assert.equal(await page.evaluate(() => kept.every((o, i) => Object.values(o).every(v => v === i))), true);
  });

  await check('values that stay while others go', async (page, pid, collect) => {
    await page.evaluate(() => {
      window.model = new Map();
      window.round = seed => {
        let x = seed * 2654435761 >>> 0;
        const next = n => (x = Math.imul(x, 1103515245) + 12345 >>> 0, (x >>> 8) % n);
        const junk = [];
        for (let i = 0; i < 40000; i++) junk.push([{i}, 'junk ' + i, () => i, new Map([[i, {i}]])]);
        for (let i = 0; i < 300; i++) {
          const n = next(1000);
          const list = Array.from({length: next(40)}, (_, k) => n + k);
          const node = document.createElement('p'); node.textContent = 'node ' + n; node.title = 'title ' + n;
          model.set(n, {n, text: 'text ' + n, list, sum: list.reduce((a, b) => a + b, 0), get: () => n, inner: new Map([[n, 'v' + n]]), bytes: new Uint8Array(100).fill(n), node});
          if (next(3) === 0) model.delete(next(1000));
        }
        document.body.replaceChildren(...[...model.values()].slice(0, 50).map(o => o.node));
        const bad = [...model].filter(([n, o]) => o.n !== n || o.text !== 'text ' + n || o.get() !== n || o.inner.get(n) !== 'v' + n || o.list.reduce((a, b) => a + b, 0) !== o.sum
          || o.bytes.some(b => b !== (n & 255)) || o.node.textContent !== 'node ' + n || o.node.title !== 'title ' + n);
        return [bad.length, document.body.children.length, document.body.offsetHeight > 0];
      };
    });
    for (let i = 1; i <= 12; i++) {
      assert.deepEqual(await page.evaluate(n => round(n), i), [0, 50, true], 'round ' + i);
      await collect();
    }
  });

  // Each page of memory that comes back is a fault that the system counts.
  await check('a busy page', async (page, pid) => {
    const faults = () => +read(`/proc/${pid}/stat`).split(') ')[1].split(' ')[7];
    const work = () => page.evaluate(() => { const all = []; for (let i = 0; i < 2e5; i++) all.push({i, k: i, v: i}); return all.length; });
    let at = faults();
    const taken = [];
    for (let i = 0; i < 40; i++) { await work(); taken.push(faults() - at); at = faults(); }
    const most = Math.max(...taken), often = taken.filter(n => n > most / 2).length;
    assert(often <= 12, `took its memory again in ${often} of 40 rounds`);
  });
  await browser.close();
} finally { host.kill(); }
process.exit(failed ? 1 : 0);
