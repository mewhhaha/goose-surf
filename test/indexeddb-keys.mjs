// Keys and ranges of IndexedDB: get and getKey find the first record of a
// range that leaves out its lower end, and dates, arrays, buffers and views
// made by another window are keys like any other.
// KS_HOST names a native host; without it the Node host runs. --chromium compares.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const server = createServer((request, response) => {
  response.setHeader('content-type', 'text/html');
  response.end(request.url === '/' ? '<!doctype html><iframe src=/frame></iframe>' : '<!doctype html>');
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');

let host, exited, browser;
if (process.argv.includes('--chromium')) browser = await chromium.launch({executablePath: process.env.CHROMIUM});
else {
  const native = process.env.KS_HOST;
  host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
    {stdio: ['ignore', 'pipe', 'inherit']});
  exited = once(host, 'exit');
}

try {
  if (host) {
    const [line] = await once(host.stdout, 'data');
    browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  }
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.evaluate(() => {
    globalThis.done = request => new Promise((ok, no) => {
      request.onsuccess = () => ok(request.result);
      request.onerror = () => no(request.error);
    });
    globalThis.create = async (w, name) => {
      const request = w.indexedDB.open(name);
      request.onupgradeneeded = () => request.result.createObjectStore('s').createIndex('i', 'k');
      return done(request);
    };
  });

  // Every kind of range over records and index entries, some with equal keys.
  const ranges = await page.evaluate(async () => {
    let seed = 7;
    const random = n => (seed = seed * 48271 % 2147483647) % n;
    const kinds = [n => n, n => new Date(n), n => 'k' + n, n => new Uint8Array([n]), n => [n % 3, new Date(n)]];
    const any = () => kinds[random(kinds.length)](random(9));
    const db = await create(window, 'ranges'), cmp = (a, b) => indexedDB.cmp(a, b), wrong = [];
    for (let round = 0; round < 12; round++) {
      const store = db.transaction('s', 'readwrite').objectStore('s'), index = store.index('i');
      store.clear();
      for (let i = 0; i < 4 * round; i++) store.put({k: any(), n: i}, any());
      const keys = await done(store.getAllKeys()), values = await done(store.getAll());
      const records = keys.map((key, i) => ({key, pk: key, n: values[i].n}));
      const entries = values.map((v, i) => ({key: v.k, pk: keys[i], n: v.n})).sort((a, b) => cmp(a.key, b.key) || cmp(a.pk, b.pk));
      for (let i = 0; i < 60; i++) {
        const [a, b] = [any(), any()].sort(cmp), open = [!!random(2), !!random(2)];
        let range;
        try {
          range = [() => IDBKeyRange.lowerBound(a, open[0]), () => IDBKeyRange.upperBound(b, open[1]),
            () => IDBKeyRange.bound(a, b, ...open), () => IDBKeyRange.only(a)][i % 4]();
        } catch { continue; } // an open range from a key to itself
        const inside = key => (range.lower === undefined || cmp(key, range.lower) > (range.lowerOpen ? 0 : -1))
          && (range.upper === undefined || cmp(key, range.upper) < (range.upperOpen ? 0 : 1));
        for (const [name, source, list] of [['store', store, records], ['index', index, entries]]) {
          const first = list.find(r => inside(r.key));
          const [value, key] = await Promise.all([done(source.get(range)), done(source.getKey(range))]);
          if (value?.n !== first?.n || (key === undefined) !== !first || first && cmp(key, first.pk) !== 0)
            wrong.push([name, range.lower, range.lowerOpen, range.upper, range.upperOpen, value?.n, first?.n]);
        }
      }
    }
    db.close();
    return wrong;
  });
  assert.deepEqual(ranges, []);
  console.log('ok the first record in a range');

  const windows = await page.evaluate(async () => {
    const make = {
      date: w => new w.Date(7), array: w => new w.Array('a', 2), nested: w => w.eval('[new Date(3), [new Date(4)]]'),
      buffer: w => new w.Uint8Array([1, 2]).buffer, view: w => new w.Uint16Array(new w.Uint8Array([1, 2, 3, 4]).buffer, 2),
      dataView: w => new w.DataView(new w.Uint8Array([1, 2, 3]).buffer, 1),
      // What it is decides, not what a script made of it.
      changed: w => { const d = new w.Date(9); d.getTime = () => 1; return w.Object.setPrototypeOf(d, null); },
    };
    const never = {
      'invalid date': w => new w.Date(NaN), 'a date only by prototype': w => w.Object.create(w.Date.prototype),
      'proxy of a date': w => new w.Proxy(new w.Date(1), {}), 'proxy of an array': w => new w.Proxy(new w.Array(1, 2), {}),
      'array with a hole': w => new w.Array(3), 'array with an object': w => w.eval('[{}]'),
      'detached buffer': w => { const b = new w.ArrayBuffer(2); w.structuredClone(b, {transfer: [b]}); return b; },
      'detached view': w => { const v = new w.Uint8Array(2); w.structuredClone(v.buffer, {transfer: [v.buffer]}); return v; },
      'detached DataView': w => { const v = new w.DataView(new w.ArrayBuffer(2)); w.structuredClone(v.buffer, {transfer: [v.buffer]}); return v; },
    };
    // Keys given out belong to the window that they were asked from.
    const local = (w, k) => typeof k !== 'object' || k instanceof w.Object && (!(k instanceof w.Array) || k.every(x => local(w, x)));
    const frame = frames[0], wrong = [];
    for (const [where, w] of [['page', window], ['frame', frame]]) {
      const db = await create(w, where);
      for (const [from, v] of [['page', window], ['frame', frame]]) {
        const store = () => db.transaction('s', 'readwrite').objectStore('s');
        for (const [name, key] of Object.entries(make)) {
          const check = (what, ok) => { if (!ok) wrong.push([where, from, name, what]); };
          try {
            const k = () => key(v), other = key(v === window ? frame : window), cmp = (a, b) => w.indexedDB.cmp(a, b);
            await done(store().clear());
            const put = await done(store().put({k: 1}, k()));
            check('put', local(w, put) && cmp(put, other) === 0 && cmp(k(), 0) === 1);
            check('get', (await done(store().get(k())))?.k === 1);
            check('getKey', cmp(await done(store().getKey(k())), other) === 0);
            check('getAll', (await done(store().getAll(k()))).length === 1);
            check('getAllKeys', local(w, await done(store().getAllKeys(k()))));
            for (const r of [window, frame]) {
              const range = r.IDBKeyRange.bound(k(), other);
              check('range', local(r, range.lower) && range.includes(k()) && await done(store().count(range)) === 1);
            }
            check('delete', await done(store().delete(k())) === undefined && await done(store().count()) === 0);
            if (name === 'changed') continue; // copies of values lose this
            await done(store().put({k: k()}, 1));
            check('index', await done(store().index('i').getKey(k())) === 1);
          } catch (e) { check(String(e), false); }
        }
        for (const [name, key] of Object.entries(never)) {
          let said = 'no error';
          try { store().put(1, key(v)); } catch (e) { said = e.name; }
          if (said !== 'DataError') wrong.push([where, from, name, said]);
        }
      }
      db.close();
    }
    return wrong;
  });
  assert.deepEqual(windows, []);
  console.log('ok keys from another window');
} finally {
  if (host) {
    host.kill();
    await Promise.race([exited, delay(2000)]);
    if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
  } else await browser?.close();
}
process.exit();
