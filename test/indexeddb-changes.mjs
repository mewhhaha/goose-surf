// What IndexedDB transactions change, undo and tell the host, against a plain
// model of the same data, and that work on a few records does not grow with
// the store. KS_HOST names a native host; without it the Node host runs.
// --chromium checks the expectations in the browser CHROMIUM names.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const reference = process.argv.includes('--chromium');
const native = process.env.KS_HOST;
const from = Number(process.env.SEED || 1), programs = Number(process.env.PROGRAMS || 4);
let host, browser;

// One random program. The model holds the records of each store in order and
// works out everything else from them.
async function program(first) {
  let seed = first, step = 0, serial = 0, problem = null;
  const random = n => { seed = Math.imul(seed ^ seed >>> 15, 0x2c1b3c6d) + 0x9e3779b9 | 0; return (seed >>> 8) % n; };
  const pick = list => list[random(list.length)];
  const cmp = (a, b) => indexedDB.cmp(a, b);
  const show = v => JSON.stringify(v, (k, x) => x === undefined ? 'nothing' : x);
  const seen = {commits: 0, aborts: 0, errors: 0, upgrades: 0, undone: 0};
  const same = (got, want, what) => { if (!problem && show(got) !== show(want)) problem = `program ${first}, step ${step}, ${what}: ${show(got).slice(0, 400)} for ${show(want).slice(0, 400)}`; };

  const frame = document.body.appendChild(document.createElement('iframe'));
  frame.src = '/frame'; await new Promise(ok => { frame.onload = ok; });

  // -- model
  const at = (v, path) => Array.isArray(path) ? path.map(p => v[p]) : v[path];
  const valid = k => typeof k === 'number' || typeof k === 'string' || k instanceof Date || Array.isArray(k) && k.every(valid);
  const keysOf = (ix, value) => {
    const v = at(value, ix.keyPath);
    if (ix.multiEntry && Array.isArray(v)) return v.filter(valid).filter((k, i, all) => all.findIndex(o => cmp(o, k) === 0) === i);
    return valid(v) ? [v] : [];
  };
  const entries = (store, ix) => !ix ? store.records.map(r => ({key: r.key, pk: r.key, value: r.value})) :
    store.records.flatMap(r => keysOf(ix, r.value).map(key => ({key, pk: r.key, value: r.value}))).sort((a, b) => cmp(a.key, b.key) || cmp(a.pk, b.pk));
  const inside = (r, k) => !r || !(r.lower !== undefined && (cmp(k, r.lower) < 0 || r.lowerOpen && cmp(k, r.lower) === 0)) &&
    !(r.upper !== undefined && (cmp(k, r.upper) > 0 || r.upperOpen && cmp(k, r.upper) === 0));
  const ordered = (list, dir) => {
    if (dir.endsWith('unique')) list = list.filter((e, i) => !i || cmp(list[i - 1].key, e.key) !== 0);
    return dir.startsWith('prev') ? list.slice().reverse() : list;
  };
  const modelPut = (store, value, key, add) => {
    value = structuredClone(value);
    if (store.keyPath) key = value[store.keyPath];
    if (key === undefined) { key = store.next; if (store.keyPath) value[store.keyPath] = key; }
    const place = store.records.findIndex(r => cmp(r.key, key) >= 0), where = place < 0 ? store.records.length : place;
    const there = where < store.records.length && cmp(store.records[where].key, key) === 0;
    if (there && add) return {error: 'ConstraintError'};
    for (const ix of store.indexes.values()) if (ix.unique) for (const k of keysOf(ix, value))
      if (entries(store, ix).some(e => cmp(e.key, k) === 0 && cmp(e.pk, key) !== 0)) return {error: 'ConstraintError'};
    if (store.auto && typeof key === 'number' && key >= store.next) store.next = Math.floor(key) + 1;
    store.records.splice(where, there ? 1 : 0, {key, value});
    return {result: key};
  };
  const copy = s => ({...s, records: s.records.slice(), indexes: new Map([...s.indexes].map(([n, ix]) => [n, {...ix}]))});
  let model = new Map();

  // -- random things
  const key = () => { const n = random(90); return n < 60 ? n : n < 75 ? 'k' + n : n < 82 ? new Date(n * 1e9) : [n, 'x']; };
  const keyFor = store => store.auto ? random(120) : random(4) && store.records.length ? pick(store.records).key : key();
  const value = store => {
    const v = {n: ++serial, a: pick([random(8), random(8), 'a' + random(4), new Date(random(4)), undefined, true]), b: random(3)};
    if (random(3)) v.tags = Array.from({length: random(5)}, () => pick([random(6), 't' + random(4), null]));
    if (random(2)) v.u = random(8) ? 'u' + serial : 'u' + random(serial);
    if (random(30) === 0) v.long = 'long '.repeat(5000);
    if (store.keyPath && !(store.auto && random(2))) v[store.keyPath] = store.auto ? random(6) ? random(120) : random(400) : key();
    return v;
  };
  const range = keys => {
    const some = () => keys.length && random(4) ? pick(keys) : random(90);
    let a = some(), b = some();
    if (cmp(a, b) > 0) [a, b] = [b, a];
    switch (random(6)) {
      case 0: return null;
      case 1: return IDBKeyRange.only(a);
      case 2: return IDBKeyRange.lowerBound(a, !!random(2));
      case 3: return IDBKeyRange.upperBound(a, !!random(2));
      default: { const open = cmp(a, b) !== 0; return IDBKeyRange.bound(a, b, open && !!random(2), open && !!random(2)); }
    }
  };

  // Keys and ranges are made in the window whose database they are for.
  const own = (to, k) => {
    const w = to instanceof IDBObjectStore || to instanceof IDBIndex || to instanceof IDBCursor ? window : frame.contentWindow;
    if (k instanceof Date) return new w.Date(k.getTime());
    if (Array.isArray(k)) return k.map(x => own(to, x));
    if (!(k instanceof IDBKeyRange)) return k;
    const lower = own(to, k.lower), upper = own(to, k.upper);
    return lower === undefined ? w.IDBKeyRange.upperBound(upper, k.upperOpen) : upper === undefined ? w.IDBKeyRange.lowerBound(lower, k.lowerOpen) : w.IDBKeyRange.bound(lower, upper, k.lowerOpen, k.upperOpen);
  };

  // -- requests, whose answers the model knows when they are made
  const expect = (request, want, what, unhandled, then) => {
    request.onsuccess = () => { same({result: request.result}, want, what); then?.(); };
    request.onerror = e => { if (request.error.name === 'AbortError') return; same({error: request.error.name}, want, what); if (unhandled) return; seen.errors++; e.preventDefault(); e.stopPropagation(); then?.(); };
  };
  const write = (os, store, then) => {
    const add = !random(4), v = value(store), k = store.keyPath || store.auto && random(2) ? undefined : keyFor(store);
    const want = modelPut(store, v, k, add), unhandled = want.error && !random(6);
    expect(k === undefined ? os[add ? 'add' : 'put'](v) : os[add ? 'add' : 'put'](v, own(os, k)), want, add ? 'add' : 'put', unhandled, then);
    return unhandled;
  };
  const drop = (store, r) => { store.records = store.records.filter(rec => !inside(r, rec.key)); };
  const change = (os, store, then) => {
    const kind = random(40);
    if (kind < 26) return write(os, store, then);
    if (kind < 36) { const k = keyFor(store); drop(store, {lower: k, upper: k}); expect(os.delete(own(os, k)), {result: undefined}, 'delete', false, then); }
    else if (kind < 39) { const r = range(store.records.map(x => x.key)); if (!r) return change(os, store, then); drop(store, r); expect(os.delete(own(os, r)), {result: undefined}, 'delete a range', false, then); }
    else { store.records = []; expect(os.clear(), {result: undefined}, 'clear', false, then); }
    return false;
  };
  const read = (os, store, then) => {
    const ix = random(3) ? pick([...store.indexes.values()]) : undefined, src = ix ? os.index(ix.name) : os, list = entries(store, ix);
    const r = range(list.map(e => e.key)), found = list.filter(e => inside(r, e.key)), dir = pick(['next', 'nextunique', 'prev', 'prevunique']), count = random(3) ? undefined : random(5);
    const few = l => count ? l.slice(0, count) : l;
    switch (random(6)) {
      case 0: expect(src.count(own(src, r)), {result: found.length}, 'count', false, then); break;
      case 1: expect(src.getAll(own(src, r), count), {result: few(found).map(e => e.value)}, 'getAll', false, then); break;
      case 2: expect(src.getAllKeys(own(src, r), count), {result: few(found).map(e => e.pk)}, 'getAllKeys', false, then); break;
      case 3: {
        if (!src.getAllRecords) return read(os, store, then);
        const request = src.getAllRecords({query: own(src, r), direction: dir, ...count && {count}});
        request.onsuccess = () => { same(request.result.map(x => [x.key, x.primaryKey, x.value]), few(ordered(found, dir)).map(e => [e.key, e.pk, e.value]), 'getAllRecords ' + dir); then?.(); };
        break;
      }
      case 4: { const e = list.length ? pick(list) : {key: 1}, hit = list.find(x => cmp(x.key, e.key) === 0); expect(src.get(own(src, e.key)), {result: hit?.value}, 'get', false, then); break; }
      default: { const e = list.length ? pick(list) : {key: 1}, hit = list.find(x => cmp(x.key, e.key) === 0); expect(src.getKey(own(src, e.key)), {result: hit?.pk}, 'getKey', false, then); }
    }
  };
  // A cursor that changes what it walks over, and the store beside it.
  const walk = (os, store, writes, then) => {
    const ix = random(3) ? pick([...store.indexes.values()]) : undefined, dir = pick(['next', 'nextunique', 'prev', 'prevunique']);
    const r = random(2) ? null : range(entries(store, ix).map(e => e.key)), sign = dir.startsWith('prev') ? -1 : 1, unique = dir.endsWith('unique');
    let here = null, left = 12;
    const next = (key, pk, n = 1) => {
      const past = e => !here || (sign * cmp(e.key, here.key) || (unique ? 0 : sign * cmp(e.pk, here.pk))) > 0;
      const reached = e => key === undefined || (sign * cmp(e.key, key) || (pk === undefined ? 0 : sign * cmp(e.pk, pk))) >= 0;
      return ordered(entries(store, ix), dir).filter(e => inside(r, e.key) && past(e) && reached(e))[n - 1];
    };
    const src = ix ? os.index(ix.name) : os, request = src.openCursor(own(src, r), dir);
    here = next();
    request.onsuccess = () => {
      const c = request.result;
      same(c && [c.key, c.primaryKey, c.value], here ? [here.key, here.pk, here.value] : null, 'cursor ' + dir);
      if (!c || problem || !left--) { then(); return; }
      const others = entries(store, ix).filter(e => sign * cmp(e.key, here.key) > 0);
      if (writes) {
        const now = store.records.some(x => cmp(x.key, here.pk) === 0);
        switch (random(6)) {
          case 0: case 1: drop(store, {lower: here.pk, upper: here.pk}); expect(c.delete(), {result: undefined}, 'cursor.delete'); break;
          case 2: if (now) { const v = value(store); if (store.keyPath) v[store.keyPath] = here.pk; expect(c.update(v), modelPut(store, v, here.pk, false), 'cursor.update'); } break;
          case 3: { const v = value(store), k = store.keyPath || store.auto ? undefined : keyFor(store); expect(k === undefined ? os.put(v) : os.put(v, own(os, k)), modelPut(store, v, k, false), 'put beside a cursor'); break; }
        }
      }
      const kind = random(8), target = others.length && pick(others);
      if (kind === 0) { const n = 1 + random(4); here = next(undefined, undefined, n); c.advance(n); }
      else if (kind === 1 && target) { here = next(target.key); c.continue(own(c, target.key)); }
      else if (kind === 2 && target && ix && !unique) { here = next(target.key, target.pk); c.continuePrimaryKey(own(c, target.key), own(c, target.pk)); }
      else { here = next(); c.continue(); }
    };
  };

  // -- transactions
  const name = 'changes ' + first;
  const open = (factory, version, up) => new Promise((ok, no) => {
    const q = factory.open(name, version);
    q.onupgradeneeded = () => up(q);
    q.onsuccess = () => ok(q.result);
    q.onerror = e => { e.preventDefault(); up ? ok(null) : no(q.error); };
  });
  const over = tx => new Promise(ok => { tx.oncomplete = () => ok(true); tx.onabort = () => ok(false); });
  const finish = (committed, before, names) => {
    if (committed) seen.commits++;
    else { seen.aborts++; for (const n of names) { if (model.get(n).records.length !== before.get(n).records.length) seen.undone++; model.set(n, before.get(n)); } }
  };
  // Works in the stores for a while and then commits or, one way or another, aborts.
  const work = (tx, names, length, readonly) => {
    let failing = false, later = false;
    const go = () => {
      if (failing || problem) return;
      if (!length--) {
        const end = readonly ? 9 : random(12);
        if (end === 0) tx.abort();
        else if (end === 1) { const n = pick(names); change(tx.objectStore(n), model.get(n)); change(tx.objectStore(n), model.get(n)); tx.abort(); }
        else if (end === 2 && later) throw Error('on purpose');
        else if (end === 3) tx.commit();
        return;
      }
      const n = pick(names), os = tx.objectStore(n), store = model.get(n);
      if (!random(5)) { walk(os, store, !readonly, go); return; }
      for (let i = random(4); i-- && !failing;) { const m = pick(names); if (readonly || !random(3)) read(tx.objectStore(m), model.get(m)); else failing = change(tx.objectStore(m), model.get(m)); }
      if (failing) return;
      if (readonly || !random(3)) read(os, store, go); else failing = change(os, store, go);
    };
    go();
    later = true;
  };
  const transact = async (db, names, readonly) => {
    const before = new Map(names.map(n => [n, copy(model.get(n))]));
    const tx = db.transaction(names, readonly ? 'readonly' : 'readwrite'), done = over(tx);
    work(tx, names, random(10), readonly);
    finish(await done, before, names);
  };
  const upgrade = async (factory, version) => {
    const before = new Map([...model].map(([n, s]) => [n, copy(s)]));
    let done, fails = false;
    const db = await open(factory, version, q => {
      const db = q.result, tx = q.transaction;
      done = over(tx);
      if (!model.size) {
        for (const [n, keyPath, auto] of [['inline', 'id', false], ['outside', null, false], ['counted', 'id', true]]) {
          const os = db.createObjectStore(n, {keyPath, autoIncrement: auto}), store = {keyPath, auto, next: 1, records: [], indexes: new Map()};
          model.set(n, store);
          for (const [i, path, options] of [['a', 'a', {}], ['u', 'u', {unique: true}], ['tags', 'tags', {multiEntry: true}], ['both', ['b', 'a'], {}]]) {
            os.createIndex(i, path, options); store.indexes.set(i, {name: i, keyPath: path, unique: false, multiEntry: false, ...options});
          }
          for (let i = 0; i < 70; i++) { const v = value(store); v.u = 'u' + serial; modelPut(store, v, store.keyPath ? undefined : i, false); if (store.keyPath) os.put(v); else os.put(v, i); }
        }
        return;
      }
      seen.upgrades++;
      for (let i = 1 + random(6); i-- && !fails;) {
        const n = pick([...model.keys()]), store = model.get(n), os = tx.objectStore(n);
        switch (random(8)) {
          case 0: { const m = 's' + ++serial; db.createObjectStore(m, {autoIncrement: true}); model.set(m, {keyPath: null, auto: true, next: 1, records: [], indexes: new Map()}); break; }
          case 1: if (model.size > 2) { db.deleteObjectStore(n); model.delete(n); } break;
          case 2: { const m = 'r' + ++serial; os.name = m; model.delete(n); model.set(m, store); break; }
          case 3: { const ix = pick([...store.indexes.values()]); if (ix) { os.deleteIndex(ix.name); store.indexes.delete(ix.name); } break; }
          case 4: { const ix = pick([...store.indexes.values()]); if (ix) { store.indexes.delete(ix.name); os.index(ix.name).name = ix.name = 'i' + ++serial; store.indexes.set(ix.name, ix); } break; }
          case 5: {
            const ix = {name: 'i' + ++serial, keyPath: pick(['a', 'tags', 'b', 'n']), unique: !random(3), multiEntry: !!random(2)};
            os.createIndex(ix.name, ix.keyPath, ix); store.indexes.set(ix.name, ix);
            const all = entries(store, ix);
            fails = ix.unique && all.some((e, i) => i && cmp(all[i - 1].key, e.key) === 0); // the transaction aborts when it gets there
            break;
          }
          default: fails = change(os, store);
        }
      }
      if (!fails) { if (!random(3)) tx.abort(); else work(tx, [...model.keys()], random(6), false); }
    });
    const committed = await done;
    if (committed) seen.commits++;
    else { seen.aborts++; model = before; }
    return committed ? db : null;
  };
  // Everything there is, read through a connection of its own.
  const check = async (factory, version, who) => {
    const db = await open(factory);
    same([db.version, ...db.objectStoreNames], [version, ...[...model.keys()].sort()], who + ' names');
    const tx = db.transaction([...db.objectStoreNames]), done = over(tx);
    for (const [n, store] of model) {
      const os = tx.objectStore(n);
      same([...os.indexNames], [...store.indexes.keys()].sort(), `${who} indexes of ${n}`);
      expect(os.getAllKeys(), {result: store.records.map(r => r.key)}, `${who} keys of ${n}`);
      expect(os.getAll(), {result: store.records.map(r => r.value)}, `${who} values of ${n}`);
      for (const ix of store.indexes.values()) {
        const got = [], request = os.index(ix.name).openKeyCursor();
        request.onsuccess = () => { const c = request.result; if (c) { got.push([c.key, c.primaryKey]); c.continue(); } else same(got, entries(store, ix).map(e => [e.key, e.pk]), `${who} entries of ${ix.name} of ${n}`); };
      }
    }
    await done;
    db.close();
  };

  onerror = () => true;
  const other = frame.contentWindow.indexedDB;
  let version = 1, conns = [];
  (await upgrade(indexedDB, 1)).close();
  for (; step < 40 && !problem; step++) {
    if (!conns.length) conns = [await open(indexedDB), await open(indexedDB), await open(other)];
    if (step % 9 === 8) {
      for (const db of conns) db.close();
      conns = [];
      const db = await upgrade(random(2) ? indexedDB : other, version + 1);
      if (db) { version++; db.close(); }
    } else if (random(4)) {
      const names = [...model.keys()].filter(() => random(2));
      await transact(pick(conns), names.length ? names : [pick([...model.keys()])], !random(5));
    } else { // two at once in stores of their own
      const names = [...model.keys()], [a, b] = random(2) ? conns : [conns[2], conns[0]];
      await Promise.all([transact(a, [names[0]]), transact(b, [names[1]])]);
    }
    if (step % 3 === 0) await check(indexedDB, version, 'page');
    if (step % 5 === 0) await check(other, version, 'frame');
  }
  for (const db of conns) db.close();
  await check(other, version, 'frame');
  frame.remove();
  return {problem, seen};
}

// Work on a few records must take about as long in a large store as in a small
// one. The rounds take turns, so that a busy machine slows down both.
async function grow() {
  const got = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
  const make = async size => {
    const q = indexedDB.open('grow ' + size);
    q.onupgradeneeded = () => {
      const s = q.result.createObjectStore('s', {keyPath: 'id'});
      s.createIndex('kind', 'kind');
      for (let id = 0; id < size; id++) s.put({id, kind: id % 4});
    };
    return {size, db: await got(q), added: 0};
  };
  const write = work => async (store, i) => { const t = store.db.transaction('s', 'readwrite'); work(t.objectStore('s'), i, store); await new Promise((ok, no) => { t.oncomplete = ok; t.onabort = () => no(t.error); }); };
  const read = work => ({db, size}, i) => got(work(db.transaction('s').objectStore('s'), i, size));
  const over = dir => ({db}) => new Promise(ok => { const r = db.transaction('s').objectStore('s').index('kind').openCursor(null, dir); r.onsuccess = () => { if (r.result) r.result.continue(); else ok(); }; });
  const work = {
    add: write((s, i, store) => s.add({id: store.size + store.added++, kind: 1})),
    overwrite: write((s, i) => s.put({id: i, kind: 2})),
    'delete and add': write((s, i) => { s.delete(i * 3); s.add({id: i * 3, kind: 3}); }),
    count: read((s, i) => s.count(IDBKeyRange.lowerBound(i, true))),
    'last page': read((s, i, size) => s.getAll(IDBKeyRange.lowerBound(size - 5), 3)),
    'page of an index': read(s => s.index('kind').getAll(3, 3)),
    'cursor over kinds': over('prevunique'),
  };
  const small = await make(200), large = await make(8000), times = {};
  for (const [name, run] of Object.entries(work)) {
    const best = [Infinity, Infinity];
    for (let round = 0; round < 5; round++) for (const [k, store] of [small, large].entries()) {
      const start = performance.now();
      for (let i = 0; i < 20; i++) await run(store, i);
      best[k] = Math.min(best[k], performance.now() - start);
    }
    times[name] = best;
  }
  small.db.close(); large.db.close();
  return times;
}

const server = createServer((request, response) => { response.setHeader('content-type', 'text/html'); response.end('<!doctype html><body>'); }).listen(0, '127.0.0.1');
await once(server, 'listening');
try {
  if (reference) browser = await chromium.launch({executablePath: process.env.CHROMIUM});
  else {
    host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
    const [line] = await once(host.stdout, 'data');
    browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  }
  const page = await browser.newPage(), total = {};
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  for (let seed = from; seed < from + programs; seed++) {
    const {problem, seen} = await page.evaluate(program, seed);
    assert.equal(problem, null);
    for (const [k, n] of Object.entries(seen)) total[k] = (total[k] ?? 0) + n;
  }
  console.log('ok random programs', JSON.stringify(total));
  for (const n of Object.values(total)) assert.ok(n > 0, 'the programs try everything');

  const times = await page.evaluate(grow);
  console.log('ms in 200 and 8000 records', JSON.stringify(times, (k, v) => typeof v === 'number' ? Number(v.toFixed(1)) : v));
  if (!reference) for (const [name, [few, many]] of Object.entries(times)) assert.ok(many < few * 2.5 + 8, `${name}: ${many} ms in the large store and ${few} ms in the small one`);
  if (!reference) console.log('ok growth');
} finally {
  if (reference) await browser?.close();
  host?.kill();
}
process.exit();
