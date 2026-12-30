// Browser contexts keep committed IndexedDB data per origin. Standalone
// documents without a host use the same local transaction implementation.
// The windows of one page use each other's objects, so they share what they know.
const IDB = K.IDB = embedder?.IDB || new WeakMap();
const idbOwn = (o, C) => { const s = IDB.get(o); if (!s || s.is !== C.name && s.base !== C.name) throw new TypeError('Illegal invocation'); return s; };
const idbIs = (o, C) => IDB.get(o)?.is === C.name;
const idbKeep = (o, C, state) => { state.is = C.name; state.base = Object.getPrototypeOf(C).name; IDB.set(o, state); return o; };
const idbMake = (C, state, base) => idbKeep(base || Object.create(C.prototype), C, state);
const idbTarget = C => Object.setPrototypeOf(new EventTarget(), C.prototype);
const idbErr = (name, msg) => new DOMException(msg, name);
const idbDatabases = new Map();   // name -> { name, version, stores: Map, conns: Set }

// Pages can put setters on the prototypes of arrays and objects.
const idbSet = (o, k, v) => Object.defineProperty(o, k, { value: v, writable: true, enumerable: true, configurable: true });

// -- keys
// By what an object is, not by its prototype: it can come from another window.
const idbKeyType = k => {
  if (typeof k === 'number') return 1;
  if (typeof k === 'string') return 3;
  const cls = $.classOf(k); // -1 for what is no object
  return cls === CLS.date ? 2 : cls === CLS.buffer ? 4 : cls === CLS.array ? 5 : 0;
};
const [viewBuffer, viewOffset, viewBytes] = ['buffer', 'byteOffset', 'byteLength'].map(k =>
  Function.prototype.call.bind(Object.getOwnPropertyDescriptor(DataView.prototype, k).get));
// The bytes of a buffer or a view in a new buffer, or undefined when they were
// given away.
const idbBytes = v => {
  const kind = $.typedInfo(v, 0);
  let from = v, at = 0, n;
  if (kind >= 0) {
    if ($.typedInfo(v, 5)) return undefined;
    from = $.typedInfo(v, 1); at = $.typedInfo(v, 2); n = $.typedInfo(v, 3) * KINDS[kind][1];
  } else if (isDataView(v)) {
    // These throw when the bytes are gone.
    try { from = viewBuffer(v); at = viewOffset(v); n = viewBytes(v); } catch { return undefined; }
  } else {
    if ($.bufferInfo(v, 0)) return undefined;
    n = $.bufferLength(v);
  }
  const copy = $.buffer(n, ArrayBuffer.prototype);
  $.bytesCopy(from, at, copy, 0, n);
  return copy;
};
// The key a value is, or undefined when it is none.
const idbToKey = (v, seen) => {
  const type = idbKeyType(v);
  if (type === 1) return Number.isNaN(v) ? undefined : v;
  if (type === 3) return v;
  if (type === 2) { const t = Date.prototype.getTime.call(v); return Number.isNaN(t) ? undefined : new Date(t); }
  if (type === 4 || ArrayBuffer.isView(v)) return idbBytes(v);
  if (type === 5) {
    seen = seen || new Set();
    if (seen.has(v)) return undefined;
    seen.add(v);
    const out = [];
    for (let i = 0; i < v.length; i++) {
      if (!Object.prototype.hasOwnProperty.call(v, i)) return undefined;
      const k = idbToKey(v[i], seen);
      if (k === undefined) return undefined;
      idbSet(out, i, k);
    }
    seen.delete(v);
    return out;
  }
  return undefined;
};
const idbKey = (v, what) => { const k = idbToKey(v); if (k === undefined) throw idbErr('DataError', `Failed to execute '${what}': The parameter is not a valid key.`); return k; };
const idbCmp = (a, b) => {
  const ta = idbKeyType(a), tb = idbKeyType(b);
  if (ta !== tb) return ta < tb ? -1 : 1;
  if (ta === 1) return a < b ? -1 : a > b ? 1 : 0;
  if (ta === 2) { const x = a.getTime(), y = b.getTime(); return x < y ? -1 : x > y ? 1 : 0; }
  if (ta === 3) return a < b ? -1 : a > b ? 1 : 0;
  if (ta === 4) {
    const x = new Uint8Array(a), y = new Uint8Array(b);
    for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
    return x.length === y.length ? 0 : x.length < y.length ? -1 : 1;
  }
  for (let i = 0; i < Math.min(a.length, b.length); i++) { const c = idbCmp(a[i], b[i]); if (c) return c; }
  return a.length === b.length ? 0 : a.length < b.length ? -1 : 1;
};
// A copy of a key for the page to have.
const idbOut = k => {
  const type = idbKeyType(k);
  return type === 2 ? new Date(k.getTime()) : type === 4 ? idbBytes(k) : type === 5 ? k.map(idbOut) : k;
};

// -- key paths
const IDB_IDENT = /^[$A-Z_a-zª-￿][$\wª-￿]*$/;
const idbValidPath = p => (typeof p === 'string' ? p === '' || p.split('.').every(s => IDB_IDENT.test(s)) : Array.isArray(p) ? p.length > 0 && p.every(x => typeof x === 'string' && idbValidPath(x)) : false);
const idbPathOf = p => (p === null || p === undefined ? null : Array.isArray(p) ? p.map(str) : typeof p === 'object' && typeof p[Symbol.iterator] === 'function' ? [...p].map(str) : str(p));
const idbStep = (v, name) => {
  if (typeof v === 'string' && name === 'length') return { ok: true, v: v.length };
  if (Array.isArray(v) && name === 'length') return { ok: true, v: v.length };
  if (isWebBlob(v) && (name === 'size' || name === 'type')) return { ok: true, v: v[name] };
  if (isWebFile(v) && (name === 'name' || name === 'lastModified')) return { ok: true, v: v[name] };
  if (v === null || typeof v !== 'object' || !Object.prototype.hasOwnProperty.call(v, name)) return { ok: false };
  return { ok: true, v: v[name] };
};
// The value at a key path (undefined when it has none).
const idbAtPath = (v, path) => {
  if (Array.isArray(path)) { const out = []; for (const p of path) { const x = idbAtPath(v, p); if (x === undefined) return undefined; idbSet(out, out.length, x); } return out; }
  if (path === '') return v;
  let cur = v;
  for (const name of path.split('.')) { const s = idbStep(cur, name); if (!s.ok) return undefined; cur = s.v; }
  return cur;
};
const idbKeyAtPath = (v, path) => { const x = idbAtPath(v, path); return x === undefined ? undefined : idbToKey(x); };
// Can a key generated for a store be put at its key path in v?
const idbCanInject = (v, path) => {
  const parts = path.split('.');
  let cur = v;
  for (let i = 0; i < parts.length - 1; i++) {
    if (cur === null || typeof cur !== 'object') return false;
    if (!Object.prototype.hasOwnProperty.call(cur, parts[i])) return true;
    cur = cur[parts[i]];
  }
  return cur !== null && typeof cur === 'object';
};
const idbInject = (v, path, key) => {
  const parts = path.split('.');
  let cur = v;
  for (let i = 0; i < parts.length - 1; i++) { if (!Object.prototype.hasOwnProperty.call(cur, parts[i])) idbSet(cur, parts[i], {}); cur = cur[parts[i]]; }
  idbSet(cur, parts[parts.length - 1], idbOut(key));
};

// -- sorted lists of { key, pk?, value? }
const idbFind = (list, key, pk) => {
  let lo = 0, hi = list.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    let c = idbCmp(list[m].key, key);
    if (c === 0 && pk !== undefined) c = idbCmp(list[m].pk, pk);
    if (c < 0) lo = m + 1; else hi = m;
  }
  return lo;
};
// The first entry after all with this key (and primary key).
const idbPast = (list, key, pk) => {
  let lo = 0, hi = list.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    let c = idbCmp(list[m].key, key);
    if (c === 0 && pk !== undefined) c = idbCmp(list[m].pk, pk);
    if (c <= 0) lo = m + 1; else hi = m;
  }
  return lo;
};
const idbClone = v => serialize(v, [], "'put' on 'IDBObjectStore'", true);
const idbValue = rec => deserialize(rec).value;

// Wire each key and value separately. Transfers and JSON substitution of
// the application objects would lose binary keys, dates and cycles.
const idbRecordKey = rec => rec.wireKey ??= wire(idbClone(rec.key));
const idbUpdate = t => {
  const schema = t.mode === 'versionchange';
  if (!schema && !t.undo.size) return undefined;
  const stores = [];
  for (const store of t.db.stores.values()) {
    const saved = t.undo.get(store);
    if (!schema && !saved) continue;
    const {name, keyPath, autoIncrement, next} = store;
    const indexes = [...store.indexes.values()].map(({name,keyPath,multiEntry,unique}) =>
      ({name,keyPath,multiEntry,unique}));
    const metadata = {name,keyPath,autoIncrement,next,indexes};
    const put = [], remove = [];
    for (const rec of schema ? store.records : saved.put) put.push([idbRecordKey(rec),wire(rec.value)]);
    if (!schema) for (const rec of saved.removed) remove.push(idbRecordKey(rec));
    stores.push({key:name,metadata,put,remove});
  }
  return {version:t.db.version,schema,stores};
};

// Object stores and indexes may already have handles when the transaction
// gets its turn. Refresh them in place before performing any requests.
const idbRestore = (db, snapshot) => {
  if (snapshot.stores) {
    const stores = new Map();
    for (const [meta, records] of snapshot.stores) {
      const {name,keyPath,autoIncrement,next} = meta;
      const store = db.stores.get(name) || idbStore(name,keyPath,autoIncrement);
      Object.assign(store,{name,keyPath,autoIncrement,next});
      store.records = records.map(([wireKey,v]) =>
        ({key:idbValue(unwire(wireKey)),wireKey,value:unwire(v)}));
      store.records.sort((a,b) => idbCmp(a.key,b.key));
      const indexes = new Map();
      for (const info of meta.indexes) {
        const ix = Object.assign(store.indexes.get(info.name) || {},info);
        idbBuildIndex(store,ix);
        indexes.set(ix.name,ix);
      }
      store.indexes = indexes;
      store.built = new Set(indexes.values());
      stores.set(name,store);
    }
    db.stores = stores;
  }
  db.version = snapshot.version;
  db.revision = snapshot.revision;
};
// A page holds the lease of a database while any of its transactions runs.
// They share it, so that those which don't touch the same stores can run side
// by side. After many turns the others get theirs.
// An answer is taken in a task of its own, after which microtasks can run.
const idbAsk = (what, cb) => K.hostAsk('indexedDB', what).then(r => queueTask(() => cb(r)));
const idbLeases = new Map();   // name -> { token, users, turns, ready, later, error }
const idbHold = (name, cb) => {
  if (!K.hostIDB) { queueTask(() => cb(null)); return; }
  const old = idbLeases.get(name);
  if (old && old.users > 0 && old.turns < 64) {
    old.users++; old.turns++;
    if (old.ready) old.ready.push(cb); else queueTask(() => cb(null));
    return;
  }
  if (old) { old.later.push(cb); return; }
  const lease = { token: null, users: 1, turns: 1, ready: [cb], later: [] };
  idbLeases.set(name, lease);
  let db = idbDatabases.get(name);
  idbAsk({ op: 'begin', name, revision: db?.revision }, r => {
    const all = lease.ready;
    lease.ready = null;
    if (r.error) { idbLeases.delete(name); for (const f of [...all, ...lease.later]) f(r.error); return; }
    lease.token = r.token;
    db = idbDatabases.get(name);
    if (!r.version) { if (db && !db.conns.size) idbDatabases.delete(name); }
    else {
      if (!db) db = { name, stores: new Map(), conns: new Set(), live: [] };
      idbRestore(db, r);
      idbDatabases.set(name, db);
    }
    for (const f of all) f(null);
  });
};
// Gives up a share of the lease, after an update of what the host has.
const idbDrop = (name, update, cb = () => {}) => {
  const lease = idbLeases.get(name);
  if (!K.hostIDB || !lease) { cb({}); return; }
  const last = --lease.users === 0;
  if (last) idbLeases.delete(name);
  if (last || update) idbAsk({ op: 'end', name, token: lease.token, update, keep: !last }, cb); else queueTask(() => cb({}));
  if (last) for (const f of lease.later) idbHold(name, f);
};
// Opening and deleting a database wait for those asked for before.
const idbLines = new Map();
const idbLine = (name, job) => {
  const line = idbLines.get(name);
  if (line) { line.push(job); return; }
  const jobs = [job];
  idbLines.set(name, jobs);
  const next = () => {
    if (!jobs.length) { idbLines.delete(name); return; }
    jobs.shift()(next);
  };
  next();
};

// -- key ranges
class IDBKeyRange {
  constructor() { illegal(); }
  get lower() { return idbOut(idbOwn(this, IDBKeyRange).lower); }
  get upper() { return idbOut(idbOwn(this, IDBKeyRange).upper); }
  get lowerOpen() { return idbOwn(this, IDBKeyRange).lowerOpen; }
  get upperOpen() { return idbOwn(this, IDBKeyRange).upperOpen; }
  includes(key) { const r = idbOwn(this, IDBKeyRange); need(1, arguments, "'includes' on 'IDBKeyRange'"); return idbInRange(r, idbKey(key, "includes' on 'IDBKeyRange")); }
  static only(v) { need(1, arguments, "'only' on 'IDBKeyRange'"); const k = idbKey(v, "only' on 'IDBKeyRange"); return idbRange(k, k, false, false); }
  static lowerBound(v, open = false) { need(1, arguments, "'lowerBound' on 'IDBKeyRange'"); return idbRange(idbKey(v, "lowerBound' on 'IDBKeyRange"), undefined, !!open, true); }
  static upperBound(v, open = false) { need(1, arguments, "'upperBound' on 'IDBKeyRange'"); return idbRange(undefined, idbKey(v, "upperBound' on 'IDBKeyRange"), true, !!open); }
  static bound(l, u, lo = false, uo = false) {
    need(2, arguments, "'bound' on 'IDBKeyRange'");
    const a = idbKey(l, "bound' on 'IDBKeyRange"), b = idbKey(u, "bound' on 'IDBKeyRange");
    const c = idbCmp(a, b);
    if (c > 0 || (c === 0 && (lo || uo))) throw idbErr('DataError', "Failed to execute 'bound' on 'IDBKeyRange': The lower key is greater than the upper key.");
    return idbRange(a, b, !!lo, !!uo);
  }
}
for (const k of ['only', 'lowerBound', 'upperBound', 'bound']) Object.defineProperty(IDBKeyRange, k, { enumerable: true });
tag(IDBKeyRange, 'IDBKeyRange');
const idbRange = (lower, upper, lowerOpen, upperOpen) => idbMake(IDBKeyRange, { lower, upper, lowerOpen: lower === undefined ? true : lowerOpen, upperOpen: upper === undefined ? true : upperOpen });
const idbInRange = (r, k) => {
  if (!r) return true;
  if (r.lower !== undefined) { const c = idbCmp(k, r.lower); if (c < 0 || (c === 0 && r.lowerOpen)) return false; }
  if (r.upper !== undefined) { const c = idbCmp(k, r.upper); if (c > 0 || (c === 0 && r.upperOpen)) return false; }
  return true;
};
// A range from what a method was given: a range, a key, or nothing.
const idbQuery = (q, what, needed) => {
  if (idbIs(q, IDBKeyRange)) return IDB.get(q);
  if (q === undefined || q === null) { if (needed) throw idbErr('DataError', `Failed to execute '${what}': No key or key range specified.`); return null; }
  const k = idbKey(q, what);
  return { lower: k, upper: k, lowerOpen: false, upperOpen: false };
};
// Where the entries in a range start and end.
const idbFrom = (list, r) => (!r || r.lower === undefined ? 0 : r.lowerOpen ? idbPast(list, r.lower) : idbFind(list, r.lower));
const idbTo = (list, r) => (!r || r.upper === undefined ? list.length : r.upperOpen ? idbFind(list, r.upper) : idbPast(list, r.upper));

// -- requests
class IDBRequest extends EventTarget {
  constructor() { illegal(); }
  get result() { const s = idbOwn(this, IDBRequest); if (s.state !== 'done') throw idbErr('InvalidStateError', "Failed to read the 'result' property from 'IDBRequest': The request has not finished."); return s.result; }
  get error() { const s = idbOwn(this, IDBRequest); if (s.state !== 'done') throw idbErr('InvalidStateError', "Failed to read the 'error' property from 'IDBRequest': The request has not finished."); return s.error; }
  get source() { return idbOwn(this, IDBRequest).source; }
  get transaction() { return idbOwn(this, IDBRequest).tx; }
  get readyState() { return idbOwn(this, IDBRequest).state; }
}
tag(IDBRequest, 'IDBRequest');
onHandlers(IDBRequest.prototype, ['success', 'error']);
class IDBOpenDBRequest extends IDBRequest { constructor() { illegal(); } }
tag(IDBOpenDBRequest, 'IDBOpenDBRequest');
onHandlers(IDBOpenDBRequest.prototype, ['blocked', 'upgradeneeded']);
class IDBVersionChangeEvent extends Event {
  constructor(type, init = {}) {
    if (arguments.length < 1) throw new TypeError("Failed to construct 'IDBVersionChangeEvent': 1 argument required, but only 0 present.");
    super(type, init);
    idbKeep(this, IDBVersionChangeEvent, { oldVersion: init && init.oldVersion !== undefined ? Number(init.oldVersion) : 0, newVersion: init && init.newVersion != null ? Number(init.newVersion) : null });
  }
  get oldVersion() { return idbOwn(this, IDBVersionChangeEvent).oldVersion; }
  get newVersion() { return idbOwn(this, IDBVersionChangeEvent).newVersion; }
}
tag(IDBVersionChangeEvent, 'IDBVersionChangeEvent');
const idbRequest = (source, tx, C = IDBRequest) => { const r = idbMake(C, { state: 'pending', result: undefined, error: null, source, tx }, idbTarget(C)); if (tx) r[K.PARENT] = tx; return r; };

// -- transactions: requests run one after another, a task apart
class IDBTransaction extends EventTarget {
  constructor() { illegal(); }
  get objectStoreNames() { const t = idbOwn(this, IDBTransaction); return idbNames(t.names || (t.mode === 'versionchange' ? [...t.db.stores.keys()] : t.scope)); }
  get mode() { return idbOwn(this, IDBTransaction).mode; }
  get durability() { return idbOwn(this, IDBTransaction).durability; }
  get db() { return idbOwn(this, IDBTransaction).conn; }
  get error() { return idbOwn(this, IDBTransaction).error; }
  objectStore(name) {
    const t = idbOwn(this, IDBTransaction);
    if (t.state === 'finished') throw idbErr('InvalidStateError', "Failed to execute 'objectStore' on 'IDBTransaction': The transaction has finished.");
    name = str(name);
    if (!t.db.stores.has(name) || (t.mode !== 'versionchange' && !t.scope.includes(name))) throw idbErr('NotFoundError', "Failed to execute 'objectStore' on 'IDBTransaction': The specified object store was not found.");
    const store = t.db.stores.get(name);
    if (!t.handles.has(store)) t.handles.set(store, idbMake(IDBObjectStore, { tx: this, store, indexes: new Map() }));
    return t.handles.get(store);
  }
  abort() {
    const t = idbOwn(this, IDBTransaction);
    if (t.state === 'finished' || t.state === 'committing') throw idbErr('InvalidStateError', "Failed to execute 'abort' on 'IDBTransaction': The transaction has finished.");
    idbAbort(this, null);
  }
  commit() {
    const t = idbOwn(this, IDBTransaction);
    if (t.state !== 'active') throw idbErr('InvalidStateError', "Failed to execute 'commit' on 'IDBTransaction': The transaction is not active.");
    t.state = 'committing';
    idbSoon(this);
  }
}
tag(IDBTransaction, 'IDBTransaction');
onHandlers(IDBTransaction.prototype, ['abort', 'complete', 'error']);
const domStrings = l => { const o = Object.create(DOMStringList.prototype); treeState.liveBrands.set(o, 'DOMStringList'); hide(o, '_l', l); for (let i = 0; i < l.length; i++) Object.defineProperty(o, i, { value: l[i], enumerable: true, configurable: true }); return o; };
const idbNames = list => domStrings([...new Set(list)].sort());
const stringListOf = t => { if (treeState.liveBrands.get(t) !== 'DOMStringList' || !Array.isArray(t._l)) throw new TypeError('Illegal invocation'); return t._l; };
class DOMStringList {
  constructor() { illegal(); }
  get length() { return stringListOf(this).length; }
  item(i) { const l = stringListOf(this); need(1, arguments, "'item' on 'DOMStringList'"); return l[toULong(i)] ?? null; }
  contains(s) { const l = stringListOf(this); need(1, arguments, "'contains' on 'DOMStringList'"); return l.includes(str(s)); }
  [Symbol.iterator]() { return stringListOf(this)[Symbol.iterator](); }
}
tag(DOMStringList, 'DOMStringList');

// A transaction that writes has its stores for itself. One that reads shares
// them with others that read. The one that was made first goes first.
const idbTx = (conn, scope, mode, durability) => {
  const c = IDB.get(conn);
  const tx = idbTarget(IDBTransaction);
  const t = { conn, db: c.db, scope, mode, durability: durability || 'default', state: 'active', queue: [], handles: new Map(), error: null, undo: new Map(), held: false, started: false, running: false, names: null, cursors: [IDBCursor, IDBCursorWithValue] };
  idbKeep(tx, IDBTransaction, t);
  tx[K.PARENT] = conn;
  c.txs.add(tx);
  if (mode === 'versionchange') { t.held = t.started = true; return tx; }
  t.db.live.push(tx);
  $.lastJob(() => { if (t.state === 'active') t.state = 'inactive'; });
  idbHold(t.db.name, error => {
    if (t.state === 'finished') { if (!error) idbDrop(t.db.name); return; }
    t.held = !error;
    if (error) idbAbort(tx, idbErr(error, 'The database could not be read.'));
    else idbTurns(t.db);
  });
  return tx;
};
const idbTurns = db => {
  const reads = new Set(), writes = new Set();
  for (const tx of [...db.live]) {
    const t = IDB.get(tx), mine = t.mode === 'readonly' ? reads : writes;
    if (!t.started && t.held && !t.scope.some(n => writes.has(n) || mine === writes && reads.has(n))) { t.started = true; idbSoon(tx); }
    for (const n of t.scope) mine.add(n);
  }
};
const idbSoon = tx => { const t = IDB.get(tx); if (t.running || !t.started) return; t.running = true; queueTask(() => { t.running = false; idbStep_(tx); }); };
const idbActive = (tx, what) => {
  const t = IDB.get(tx);
  if (t.state !== 'active') throw idbErr('TransactionInactiveError', `Failed to execute '${what}': The transaction is not active.`);
  return t;
};
// Copies a value of the page, whose getters can't use the transaction meanwhile.
const idbCopy = (tx, value, what) => {
  const t = idbActive(tx, what);
  t.state = 'inactive';
  let rec;
  try { rec = idbClone(value); } finally { if (t.state === 'inactive') t.state = 'active'; }
  idbActive(tx, what);
  return idbValue(rec);
};
// Queue a request whose work is `op` (returning its result, or throwing).
const idbQueue = (tx, source, op, C) => {
  const t = IDB.get(tx);
  const r = idbRequest(source, tx, C);
  t.queue.push({ r, op });
  if (t.started) idbSoon(tx);
  return r;
};
// Tells a request's listeners, who can use the transaction while they run.
// Says whether one of them threw.
const idbTell = (t, target, ev) => {
  const was = t.state;
  if (was === 'inactive') t.state = 'active';
  try { fire(target, ev); } finally { if (t.state === 'active') t.state = 'inactive'; }
  return !!ev[EV].threw;
};
const idbThrew = () => idbErr('AbortError', 'Uncaught exception in event handler.');
const idbStep_ = tx => {
  const t = IDB.get(tx);
  if (t.state === 'finished' || t.ending) return;
  if (t.state === 'active') t.state = 'inactive';
  if (t.queue.length) {
    const { r, op } = t.queue.shift();
    let ok = true, value;
    try { value = op(); } catch (e) { ok = false; value = e; }
    if (!r) { if (!ok) { idbAbort(tx, value); return; } }
    else {
      const s = IDB.get(r);
      s.state = 'done';
      s.result = ok ? value : undefined;
      s.error = ok ? null : value;
      const ev = ok ? new Event('success') : new Event('error', { bubbles: true, cancelable: true });
      const threw = idbTell(t, r, ev);
      if (t.state === 'finished') return;
      if (threw && t.state !== 'committing') { idbAbort(tx, idbThrew()); return; }
      if (!ok && !ev.defaultPrevented) { idbAbort(tx, value); return; }
    }
    if (t.queue.length) { idbSoon(tx); return; }
  }
  // nothing left to do: done
  t.state = 'committing';
  t.ending = true;
  if (K.hostIDB && t.held) {
    let update;
    try { update = idbUpdate(t); }
    catch (e) { idbAbort(tx,e); return; }
    t.held = false;
    idbDrop(t.db.name, update, r => {
      if (r.error) { idbAbort(tx,idbErr(r.error,'Database commit failed.')); return; }
      if (r.revision !== undefined) t.db.revision = r.revision;
      idbComplete(tx,t);
    });
  } else idbComplete(tx,t);
};
const idbComplete = (tx,t) => {
  t.undo.clear();
  idbEnd(tx);
  if (t.mode === 'versionchange') IDB.get(t.conn).upgrading = null;
  fire(tx, new Event('complete'));
  if (t.after) t.after(true);
};
const idbEnd = tx => {
  const t = IDB.get(tx), c = IDB.get(t.conn);
  if (t.mode === 'versionchange') t.names = [...t.db.stores.keys()];
  // What a later transaction changes doesn't show in the objects of this one.
  for (const h of t.handles.values()) {
    const s = IDB.get(h);
    s.name = s.store.name; s.names = [...s.store.indexes.keys()];
    for (const i of s.indexes.values()) { const x = IDB.get(i); x.name = x.ix.name; }
  }
  t.state = 'finished';
  c.txs.delete(tx);
  if (c.closed && !c.txs.size) t.db.conns.delete(t.conn);
  const i = t.db.live.indexOf(tx);
  if (i >= 0) t.db.live.splice(i, 1);
  idbTurns(t.db);
  idbRunWaiting();
};
const idbAbort = (tx, error) => {
  const t = IDB.get(tx);
  if (t.state === 'finished') return;
  // put back what it changed
  const made = new Set(t.mode === 'versionchange' ? t.db.stores.values() : []);
  for (const store of t.dropped || []) made.add(store);
  for (const [store, saved] of t.undo) {
    const { steps } = saved;
    for (let i = steps.length - 4; i >= 0; i -= 4) {
      const list = steps[i], at = steps[i + 1], old = steps[i + 2], added = steps[i + 3];
      if (old) list.splice(at, added ? 1 : 0, old); else list.splice(at, 1);
    }
    for (const ix of [...store.indexes.values(), ...(store.dropped || [])]) ix.gone = true;
    store.dropped = null;
    store.records = saved.records; store.next = saved.next; store.indexes = saved.ixmap; store.built = saved.built;
    for (const [ix, entries] of saved.indexes) { ix.entries = entries; ix.gone = false; }
  }
  t.undo.clear();
  if (t.mode === 'versionchange') {
    const db = t.db, c = IDB.get(t.conn);
    // What the transaction made keeps its last name.
    const old = new Set(t.oldStores.values());
    for (const [s, name] of (t.renamed || []).reverse()) if (old.has(s)) s.name = name;
    for (const [ix, name] of (t.renamedIx || []).reverse()) if (!ix.gone) ix.name = name;
    db.stores = t.oldStores; db.version = t.oldVersion; c.version = t.oldVersion;
    // What the transaction made is gone, and what it deleted is back.
    for (const s of made) s.gone = true;
    for (const s of db.stores.values()) s.gone = false;
    for (const s of made) if (s.gone) { for (const ix of s.indexes.values()) ix.gone = true; s.indexes = new Map(); }
    if (t.oldVersion === 0 && !t.existed) idbDatabases.delete(db.name);
  }
  t.error = error;
  if (t.held) { t.held = false; idbDrop(t.db.name); }
  const left = t.queue.splice(0);
  idbEnd(tx);
  queueTask(() => {
    for (const { r } of left) {
      if (!r) continue;
      const s = IDB.get(r);
      s.state = 'done'; s.result = undefined; s.error = idbErr('AbortError', 'The transaction was aborted, so the request cannot be fulfilled.');
      fire(r, new Event('error', { bubbles: true, cancelable: true }));
    }
    if (t.mode === 'versionchange') IDB.get(t.conn).upgrading = null;
    fire(tx, new Event('abort', { bubbles: true }));
    if (t.after) t.after(false);
  });
};
const idbWriting = (tx, store, what) => {
  idbThere(store, null, what);
  const t = idbActive(tx, what);
  if (t.mode === 'readonly') throw idbErr('ReadOnlyError', `Failed to execute '${what}': The transaction is read-only.`);
  return t;
};
// A store or an index that was deleted can't be used.
const idbThere = (store, ix, what) => {
  if (store.gone || ix && ix.gone) throw idbErr('InvalidStateError', `Failed to execute '${what}': The ${store.gone ? 'object store' : 'index'} has been deleted.`);
};
const idbReads = (s, what) => { idbThere(s.store, s.ix, what); return idbActive(s.tx, what); };
// Notes what a store holds before a transaction first changes it: the lists
// themselves. Changes to one entry are made in place, each with a step to undo
// it (list, place, old entry, new entry). Larger changes make a new list.
const idbSave = (tx, store) => {
  const t = IDB.get(tx);
  let saved = t.undo.get(store);
  if (!saved) t.undo.set(store, saved = { records: store.records, next: store.next, ixmap: new Map(store.indexes), built: new Set(store.built), indexes: new Map([...store.built].map(ix => [ix, ix.entries])), steps: [], put: new Set(), removed: new Set() });
  return saved;
};
const idbChange = (saved, list, at, old, added) => {
  if (added) list.splice(at, old ? 1 : 0, added); else list.splice(at, 1);
  saved.steps.push(list, at, old, added);
};
// The host only hears of records that were there before or are there after.
const idbRemoved = (saved, rec) => { if (!saved.put.delete(rec)) saved.removed.add(rec); };

// -- stores and indexes
const idbStore = (name, keyPath, autoIncrement) => ({ name, keyPath, autoIncrement, records: [], next: 1, indexes: new Map(), built: new Set() });
const idbIndexKeys = (ix, value) => {
  const v = idbAtPath(value, ix.keyPath);
  if (v === undefined) return [];
  if (ix.multiEntry && Array.isArray(v)) {
    const out = [];
    for (const x of v) { const k = idbToKey(x); if (k !== undefined && !out.some(o => idbCmp(o, k) === 0)) idbSet(out, out.length, k); }
    return out;
  }
  const k = idbToKey(v);
  return k === undefined ? [] : [k];
};
// Takes the records of a range out of the indexes. A few are found by the keys
// in their values; for many it is faster to go through the index once.
const idbUnindex = (saved, store, gone, r) => {
  for (const ix of store.built) {
    const list = ix.entries;
    if (gone.length * 16 >= list.length) { ix.entries = list.filter(e => !idbInRange(r, e.pk)); continue; }
    for (const rec of gone) for (const k of idbIndexKeys(ix, idbValue(rec.value))) {
      const at = idbFind(list, k, rec.key);
      idbChange(saved, list, at, list[at]);
    }
  }
};
const idbDeleteRange = (saved, store, r) => {
  const list = store.records, from = idbFrom(list, r), gone = list.slice(from, idbTo(list, r));
  if (!gone.length) return;
  idbUnindex(saved, store, gone, r);
  if (gone.length === 1) idbChange(saved, list, from, gone[0]);
  else { store.records = list.slice(); store.records.splice(from, gone.length); }
  for (const rec of gone) idbRemoved(saved, rec);
};
// Store a value (add: not over another).
const idbPut = (saved, store, value, key, add) => {
  const clone = idbValue(idbClone(value)), next = store.next;
  if (key === undefined && store.keyPath !== null) key = idbKeyAtPath(clone, store.keyPath);
  if (key === undefined) {
    if (store.next > 9007199254740992) throw idbErr('ConstraintError', 'The key generator has reached its maximum value.');
    key = store.next++;
    if (store.keyPath !== null) idbInject(clone, store.keyPath, key);
  } else if (store.autoIncrement && typeof key === 'number' && key >= store.next) store.next = key >= 9007199254740992 ? 9007199254740994 : Math.floor(key) + 1;
  const at = idbFind(store.records, key);
  const there = at < store.records.length && idbCmp(store.records[at].key, key) === 0;
  if (there && add) throw idbErr('ConstraintError', 'Key already exists in the object store.');
  // what the indexes would say
  const keys = new Map();
  for (const ix of store.built) {
    const ks = idbIndexKeys(ix, clone);
    if (ix.unique) for (const k of ks) { const i = idbFind(ix.entries, k); if (i < ix.entries.length && idbCmp(ix.entries[i].key, k) === 0 && idbCmp(ix.entries[i].pk, key) !== 0) { store.next = next; throw idbErr('ConstraintError', 'Unable to add key to index \'' + ix.name + '\': at least one key does not satisfy the uniqueness requirements.'); } }
    keys.set(ix, ks);
  }
  const old = there ? store.records[at] : undefined, rec = { key, value: idbClone(clone) };
  if (old) { idbUnindex(saved, store, [old], { lower: key, upper: key }); idbRemoved(saved, old); }
  idbChange(saved, store.records, at, old, rec);
  saved.put.add(rec);
  for (const [ix, ks] of keys) for (const k of ks) idbChange(saved, ix.entries, idbFind(ix.entries, k, key), undefined, { key: k, pk: key });
  return idbOut(key);
};
const idbBuildIndex = (store, ix) => {
  ix.entries = [];
  for (const rec of store.records) {
    const ks = idbIndexKeys(ix, idbValue(rec.value));
    for (const k of ks) {
      const i = idbFind(ix.entries, k);
      if (ix.unique && i < ix.entries.length && idbCmp(ix.entries[i].key, k) === 0) return false;
      ix.entries.splice(idbFind(ix.entries, k, rec.key), 0, { key: k, pk: rec.key });
    }
  }
  return true;
};

class IDBRecord {
  constructor() { illegal(); }
  get key() { return idbOut(idbOwn(this, IDBRecord).key); }
  get primaryKey() { return idbOut(idbOwn(this, IDBRecord).primaryKey); }
  get value() { return idbOwn(this, IDBRecord).value; }
}
tag(IDBRecord, 'IDBRecord');

class IDBObjectStore {
  constructor() { illegal(); }
  get name() { const s = idbOwn(this, IDBObjectStore); return s.name ?? s.store.name; }
  set name(v) {
    const s = idbOwn(this, IDBObjectStore), t = IDB.get(s.tx);
    v = str(v);
    idbThere(s.store, null, "name' on 'IDBObjectStore");
    if (t.mode !== 'versionchange') throw idbErr('InvalidStateError', "Failed to set the 'name' property on 'IDBObjectStore': The object store is not in a version change transaction.");
    idbActive(s.tx, "name' on 'IDBObjectStore");
    if (v === s.store.name) return;
    if (t.db.stores.has(v)) throw idbErr('ConstraintError', "Failed to set the 'name' property on 'IDBObjectStore': An object store with the specified name already exists.");
    (t.renamed ||= []).push([s.store, s.store.name]);
    t.db.stores.delete(s.store.name); s.store.name = v; t.db.stores.set(v, s.store);
  }
  get keyPath() { const s = idbOwn(this, IDBObjectStore), p = s.store.keyPath; return Array.isArray(p) ? s.path ??= [...p] : p; }
  get indexNames() { const s = idbOwn(this, IDBObjectStore); return idbNames(s.names || [...s.store.indexes.keys()]); }
  get transaction() { return idbOwn(this, IDBObjectStore).tx; }
  get autoIncrement() { return idbOwn(this, IDBObjectStore).store.autoIncrement; }
  put(value, key = undefined) { need(1, arguments, "'put' on 'IDBObjectStore'"); return idbWrite(this, value, key, false, 'put'); }
  add(value, key = undefined) { need(1, arguments, "'add' on 'IDBObjectStore'"); return idbWrite(this, value, key, true, 'add'); }
  delete(q) {
    const s = idbOwn(this, IDBObjectStore);
    need(1, arguments, "'delete' on 'IDBObjectStore'");
    idbWriting(s.tx, s.store, "delete' on 'IDBObjectStore");
    const r = idbQuery(q, "delete' on 'IDBObjectStore", true);
    return idbQueue(s.tx, this, () => { idbDeleteRange(idbSave(s.tx, s.store), s.store, r); return undefined; });
  }
  clear() {
    const s = idbOwn(this, IDBObjectStore);
    idbWriting(s.tx, s.store, "clear' on 'IDBObjectStore");
    return idbQueue(s.tx, this, () => { idbDeleteRange(idbSave(s.tx, s.store), s.store, null); return undefined; });
  }
  get(q) { const s = idbOwn(this, IDBObjectStore); need(1, arguments, "'get' on 'IDBObjectStore'"); idbReads(s, "get' on 'IDBObjectStore"); const r = idbQuery(q, "get' on 'IDBObjectStore", true); return idbQueue(s.tx, this, () => { const rec = s.store.records[idbFrom(s.store.records, r)]; return rec && idbInRange(r, rec.key) ? idbValue(rec.value) : undefined; }); }
  getKey(q) { const s = idbOwn(this, IDBObjectStore); need(1, arguments, "'getKey' on 'IDBObjectStore'"); idbReads(s, "getKey' on 'IDBObjectStore"); const r = idbQuery(q, "getKey' on 'IDBObjectStore", true); return idbQueue(s.tx, this, () => { const rec = s.store.records[idbFrom(s.store.records, r)]; return rec && idbInRange(r, rec.key) ? idbOut(rec.key) : undefined; }); }
  getAll(q = undefined, count = undefined) { return idbGetAll(this, q, count, false, 'getAll'); }
  getAllKeys(q = undefined, count = undefined) { return idbGetAll(this, q, count, true, 'getAllKeys'); }
  getAllRecords(options = {}) { return idbGetAllRecords(this, options); }
  count(q = undefined) { const s = idbOwn(this, IDBObjectStore); idbReads(s, "count' on 'IDBObjectStore"); const r = idbQuery(q, "count' on 'IDBObjectStore", false); return idbQueue(s.tx, this, () => idbTo(s.store.records, r) - idbFrom(s.store.records, r)); }
  openCursor(q = undefined, dir = 'next') { return idbOpenCursor(this, q, dir, false); }
  openKeyCursor(q = undefined, dir = 'next') { return idbOpenCursor(this, q, dir, true); }
  index(name) {
    const s = idbOwn(this, IDBObjectStore);
    need(1, arguments, "'index' on 'IDBObjectStore'");
    idbThere(s.store, null, "index' on 'IDBObjectStore");
    if (IDB.get(s.tx).state === 'finished') throw idbErr('InvalidStateError', "Failed to execute 'index' on 'IDBObjectStore': The transaction has finished.");
    const ix = s.store.indexes.get(str(name));
    if (!ix) throw idbErr('NotFoundError', "Failed to execute 'index' on 'IDBObjectStore': The specified index was not found.");
    if (!s.indexes.has(ix)) s.indexes.set(ix, idbMake(IDBIndex, { os: this, tx: s.tx, store: s.store, ix }));
    return s.indexes.get(ix);
  }
  createIndex(name, keyPath, options = {}) {
    const s = idbOwn(this, IDBObjectStore), t = IDB.get(s.tx);
    need(2, arguments, "'createIndex' on 'IDBObjectStore'");
    if (t.mode !== 'versionchange') throw idbErr('InvalidStateError', "Failed to execute 'createIndex' on 'IDBObjectStore': The database is not running a version change transaction.");
    idbReads(s, "createIndex' on 'IDBObjectStore");
    name = str(name);
    if (s.store.indexes.has(name)) throw idbErr('ConstraintError', `Failed to execute 'createIndex' on 'IDBObjectStore': An index with the specified name already exists.`);
    const path = idbPathOf(keyPath);
    if (!idbValidPath(path)) throw idbErr('SyntaxError', "Failed to execute 'createIndex' on 'IDBObjectStore': The keyPath argument contains an invalid key path.");
    const multiEntry = !!(options && options.multiEntry);
    if (multiEntry && Array.isArray(path)) throw idbErr('InvalidAccessError', "Failed to execute 'createIndex' on 'IDBObjectStore': The keyPath argument was an array and the multiEntry option is true.");
    idbSave(s.tx, s.store);
    const ix = { name, keyPath: path, unique: !!(options && options.unique), multiEntry, entries: [] };
    s.store.indexes.set(name, ix);
    const h = this.index(name);
    // It is filled after the requests made before. If that can't be done the
    // transaction is aborted.
    t.queue.push({ r: null, op: () => {
      s.store.built.add(ix);
      if (!idbBuildIndex(s.store, ix)) throw idbErr('ConstraintError', 'Unable to add key to index \'' + name + '\': at least one key does not satisfy the uniqueness requirements.');
    } });
    return h;
  }
  deleteIndex(name) {
    const s = idbOwn(this, IDBObjectStore), t = IDB.get(s.tx);
    if (t.mode !== 'versionchange') throw idbErr('InvalidStateError', "Failed to execute 'deleteIndex' on 'IDBObjectStore': The database is not running a version change transaction.");
    idbReads(s, "deleteIndex' on 'IDBObjectStore");
    name = str(name);
    if (!s.store.indexes.has(name)) throw idbErr('NotFoundError', "Failed to execute 'deleteIndex' on 'IDBObjectStore': The specified index was not found.");
    idbSave(s.tx, s.store);
    const ix = s.store.indexes.get(name);
    ix.gone = true;
    (s.store.dropped ||= []).push(ix);
    s.store.indexes.delete(name);
    t.queue.push({ r: null, op: () => { s.store.built.delete(ix); } });
  }
}
tag(IDBObjectStore, 'IDBObjectStore');
const idbWrite = (os, value, key, add, what) => {
  const s = idbOwn(os, IDBObjectStore);
  const where = `${what}' on 'IDBObjectStore`;
  idbWriting(s.tx, s.store, where);
  const st = s.store;
  if (key !== undefined) {
    if (st.keyPath !== null) throw idbErr('DataError', `Failed to execute '${where}': The object store uses in-line keys and the key parameter was provided.`);
    key = idbKey(key, where);
  } else if (st.keyPath === null && !st.autoIncrement) throw idbErr('DataError', `Failed to execute '${where}': The object store uses out-of-line keys and has no key generator and the key parameter was not provided.`);
  const clone = idbCopy(s.tx, value, where);
  if (key === undefined && st.keyPath !== null) {
    const k = idbAtPath(clone, st.keyPath);
    if (k !== undefined) { if (idbToKey(k) === undefined) throw idbErr('DataError', `Failed to execute '${where}': Evaluating the object store's key path yielded a value that is not a valid key.`); }
    else if (!st.autoIncrement) throw idbErr('DataError', `Failed to execute '${where}': Evaluating the object store's key path did not yield a value.`);
    else if (Array.isArray(st.keyPath) || !idbCanInject(clone, st.keyPath)) throw idbErr('DataError', `Failed to execute '${where}': A generated key could not be inserted into the value.`);
  }
  return idbQueue(s.tx, os, () => idbPut(idbSave(s.tx, st), st, clone, key, add));
};
// Index entries are sorted by key, then primary key. Both unique
// directions choose the first primary key in each group.
const idbCount = (v, where) => {
  if (v === undefined) return Infinity;
  const n = Math.trunc(Number(v));
  if (!(n >= 0 && n <= 4294967295)) throw new TypeError(`Failed to execute '${where}': Value is outside the 'unsigned long' value range.`);
  return n || Infinity;
};
const idbRead = (list, r, dir, n, ix) => {
  const from = idbFrom(list, r), to = idbTo(list, r), back = dir.startsWith('prev');
  if (!ix || !dir.endsWith('unique')) return back ? list.slice(Math.max(from, to - n), to).reverse() : list.slice(from, Math.min(to, from + n));
  const out = [], step = back ? -1 : 1;
  for (let i = back ? to - 1 : from; i >= from && i < to && out.length < n; i += step) {
    if (i === from || idbCmp(list[i - 1].key, list[i].key) !== 0) idbSet(out, out.length, list[i]);
  }
  return out;
};
const idbGetAll = (src, q, count, keys, what) => {
  const ix = idbIs(src, IDBIndex);
  const s = idbOwn(src, ix ? IDBIndex : IDBObjectStore);
  const where = `${what}' on '${ix ? 'IDBIndex' : 'IDBObjectStore'}`;
  idbReads(s, where);
  let dir = 'next';
  if (q !== null && typeof q === 'object' && !idbIs(q, IDBKeyRange) && !Array.isArray(q) && !idbKeyType(q) && !ArrayBuffer.isView(q)) { count = q.count; dir = q.direction === undefined ? 'next' : str(q.direction); if (!['next','nextunique','prev','prevunique'].includes(dir)) throw new TypeError('Invalid cursor direction'); q = q.query; }
  const n = idbCount(count, where);
  const r = idbQuery(q, where, false);
  return idbQueue(s.tx, src, () => {
    const out = [];
    const list = ix ? s.ix.entries : s.store.records;
    for (const e of idbRead(list, r, dir, n, ix)) {
      if (ix) { const rec = s.store.records[idbFind(s.store.records, e.pk)]; idbSet(out, out.length, keys ? idbOut(e.pk) : idbValue(rec.value)); }
      else idbSet(out, out.length, keys ? idbOut(e.key) : idbValue(e.value));
    }
    return out;
  });
};

const idbGetAllRecords = (src, options = {}) => {
  const ix = idbIs(src, IDBIndex);
  const s = idbOwn(src, ix ? IDBIndex : IDBObjectStore);
  const where = `getAllRecords' on '${ix ? 'IDBIndex' : 'IDBObjectStore'}`;
  idbReads(s, where);
  if (options !== null && options !== undefined && typeof options !== 'object') throw new TypeError(`Failed to execute '${where}': The provided value is not of type 'IDBGetAllOptions'.`);
  const opt = options || {};
  const dir = opt.direction === undefined ? 'next' : str(opt.direction);
  if (!['next', 'nextunique', 'prev', 'prevunique'].includes(dir)) throw new TypeError(`Failed to execute '${where}': The provided value '${dir}' is not a valid enum value of type IDBCursorDirection.`);
  const n = idbCount(opt.count, where);
  const r = idbQuery(opt.query, where, false);
  return idbQueue(s.tx, src, () => {
    const out = [];
    const list = ix ? s.ix.entries : s.store.records;
    for (const e of idbRead(list, r, dir, n, ix)) {
      if (ix) {
        const rec = s.store.records[idbFind(s.store.records, e.pk)];
        idbSet(out, out.length, idbMake(IDBRecord, { key: e.key, primaryKey: e.pk, value: idbValue(rec.value) }));
      } else {
        idbSet(out, out.length, idbMake(IDBRecord, { key: e.key, primaryKey: e.key, value: idbValue(e.value) }));
      }
    }
    return out;
  });
};

class IDBIndex {
  constructor() { illegal(); }
  get name() { const s = idbOwn(this, IDBIndex); return s.name ?? s.ix.name; }
  set name(v) {
    const s = idbOwn(this, IDBIndex), t = IDB.get(s.tx);
    v = str(v);
    idbThere(s.store, s.ix, "name' on 'IDBIndex");
    if (t.mode !== 'versionchange') throw idbErr('InvalidStateError', "Failed to set the 'name' property on 'IDBIndex': The index is not in a version change transaction.");
    idbActive(s.tx, "name' on 'IDBIndex");
    if (v === s.ix.name) return;
    if (s.store.indexes.has(v)) throw idbErr('ConstraintError', "Failed to set the 'name' property on 'IDBIndex': An index with the specified name already exists.");
    (t.renamedIx ||= []).push([s.ix, s.ix.name]);
    s.store.indexes.delete(s.ix.name); s.ix.name = v; s.store.indexes.set(v, s.ix);
  }
  get objectStore() { return idbOwn(this, IDBIndex).os; }
  get keyPath() { const s = idbOwn(this, IDBIndex), p = s.ix.keyPath; return Array.isArray(p) ? s.path ??= [...p] : p; }
  get multiEntry() { return idbOwn(this, IDBIndex).ix.multiEntry; }
  get unique() { return idbOwn(this, IDBIndex).ix.unique; }
  get(q) { const s = idbOwn(this, IDBIndex); need(1, arguments, "'get' on 'IDBIndex'"); idbReads(s, "get' on 'IDBIndex"); const r = idbQuery(q, "get' on 'IDBIndex", true); return idbQueue(s.tx, this, () => { const e = s.ix.entries[idbFrom(s.ix.entries, r)]; if (!e || !idbInRange(r, e.key)) return undefined; return idbValue(s.store.records[idbFind(s.store.records, e.pk)].value); }); }
  getKey(q) { const s = idbOwn(this, IDBIndex); need(1, arguments, "'getKey' on 'IDBIndex'"); idbReads(s, "getKey' on 'IDBIndex"); const r = idbQuery(q, "getKey' on 'IDBIndex", true); return idbQueue(s.tx, this, () => { const e = s.ix.entries[idbFrom(s.ix.entries, r)]; return e && idbInRange(r, e.key) ? idbOut(e.pk) : undefined; }); }
  getAll(q = undefined, count = undefined) { return idbGetAll(this, q, count, false, 'getAll'); }
  getAllKeys(q = undefined, count = undefined) { return idbGetAll(this, q, count, true, 'getAllKeys'); }
  getAllRecords(options = {}) { return idbGetAllRecords(this, options); }
  count(q = undefined) { const s = idbOwn(this, IDBIndex); idbReads(s, "count' on 'IDBIndex"); const r = idbQuery(q, "count' on 'IDBIndex", false); return idbQueue(s.tx, this, () => idbTo(s.ix.entries, r) - idbFrom(s.ix.entries, r)); }
  openCursor(q = undefined, dir = 'next') { return idbOpenCursor(this, q, dir, false); }
  openKeyCursor(q = undefined, dir = 'next') { return idbOpenCursor(this, q, dir, true); }
}
tag(IDBIndex, 'IDBIndex');

// -- cursors
class IDBCursor {
  constructor() { illegal(); }
  get source() { return idbOwn(this, IDBCursor).src; }
  get direction() { return idbOwn(this, IDBCursor).dir; }
  get key() { const c = idbOwn(this, IDBCursor); return c.outKey ??= idbOut(c.key); }
  get primaryKey() { const c = idbOwn(this, IDBCursor); return c.outPk ??= idbOut(c.ix ? c.pk : c.key); }
  get request() { return idbOwn(this, IDBCursor).req; }
  advance(n) {
    const c = idbOwn(this, IDBCursor);
    n = Number(n);
    if (!(n >= 1) || n > 4294967295 || !Number.isFinite(n)) throw new TypeError("Failed to execute 'advance' on 'IDBCursor': A count argument with value 0 (zero) was supplied, must be greater than 0.");
    idbCursorGo(this, c, "advance' on 'IDBCursor", () => idbCursorMove(c, null, null, Math.floor(n)));
  }
  continue(key = undefined) {
    const c = idbOwn(this, IDBCursor), what = "continue' on 'IDBCursor";
    idbCursorReady(c, what);
    let k = null;
    if (key !== undefined) {
      k = idbKey(key, what);
      const cmp = idbCmp(k, c.key);
      if (/^next/.test(c.dir) ? cmp <= 0 : cmp >= 0) throw idbErr('DataError', "Failed to execute 'continue' on 'IDBCursor': The parameter is less than or equal to this cursor's position.");
    }
    idbCursorGo(this, c, what, () => idbCursorMove(c, k, null, 1));
  }
  continuePrimaryKey(key, pk) {
    const c = idbOwn(this, IDBCursor), what = "continuePrimaryKey' on 'IDBCursor";
    idbCursorUsable(c, what);
    if (!c.ix || /unique/.test(c.dir)) throw idbErr('InvalidAccessError', "Failed to execute 'continuePrimaryKey' on 'IDBCursor': The cursor's source is not an index or its direction is not 'next' or 'prev'.");
    idbCursorReady(c, what);
    const k = idbKey(key, what), p = idbKey(pk, what);
    const cmp = (idbCmp(k, c.key) || idbCmp(p, c.pk)) * (c.dir === 'next' ? 1 : -1);
    if (cmp <= 0) throw idbErr('DataError', "Failed to execute 'continuePrimaryKey' on 'IDBCursor': The parameters are less than or equal to this cursor's position.");
    idbCursorGo(this, c, what, () => idbCursorMove(c, k, p, 1));
  }
  update(value) {
    const c = idbOwn(this, IDBCursor), what = "update' on 'IDBCursor";
    need(1, arguments, "'update' on 'IDBCursor'");
    idbCursorUsable(c, what, true);
    if (c.keyOnly || !c.got) throw idbErr('InvalidStateError', "Failed to execute 'update' on 'IDBCursor': The cursor is being iterated or has iterated past its end.");
    const pk = c.ix ? c.pk : c.key;
    const clone = idbCopy(c.tx, value, what);
    if (c.store.keyPath !== null) { const k = idbKeyAtPath(clone, c.store.keyPath); if (k === undefined || idbCmp(k, pk) !== 0) throw idbErr('DataError', "Failed to execute 'update' on 'IDBCursor': The effective object store of this cursor uses in-line keys and evaluating the key path of the value parameter results in a different value than the cursor's effective key."); }
    return idbQueue(c.tx, this, () => idbPut(idbSave(c.tx, c.store), c.store, clone, c.store.keyPath !== null ? undefined : pk, false));
  }
  delete() {
    const c = idbOwn(this, IDBCursor);
    idbCursorUsable(c, "delete' on 'IDBCursor", true);
    if (c.keyOnly || !c.got) throw idbErr('InvalidStateError', "Failed to execute 'delete' on 'IDBCursor': The cursor is being iterated or has iterated past its end.");
    const pk = c.ix ? c.pk : c.key;
    return idbQueue(c.tx, this, () => { idbDeleteRange(idbSave(c.tx, c.store), c.store, { lower: pk, upper: pk, lowerOpen: false, upperOpen: false }); return undefined; });
  }
}
tag(IDBCursor, 'IDBCursor');
class IDBCursorWithValue extends IDBCursor {
  constructor() { illegal(); }
  get value() { return idbOwn(this, IDBCursor).value; }
}
tag(IDBCursorWithValue, 'IDBCursorWithValue');
const idbOpenCursor = (src, q, dir, keyOnly) => {
  const ix = idbIs(src, IDBIndex);
  const s = idbOwn(src, ix ? IDBIndex : IDBObjectStore);
  const where = `${keyOnly ? 'openKeyCursor' : 'openCursor'}' on '${ix ? 'IDBIndex' : 'IDBObjectStore'}`;
  idbReads(s, where);
  dir = dir === undefined ? 'next' : str(dir);
  if (!['next', 'nextunique', 'prev', 'prevunique'].includes(dir)) throw new TypeError(`Failed to execute '${where}': The provided value '${dir}' is not a valid enum value of type IDBCursorDirection.`);
  const r = idbQuery(q, where, false);
  const C = IDB.get(s.tx).cursors[keyOnly ? 0 : 1];
  const cur = Object.create(C.prototype);
  const c = { src, dir, range: r, keyOnly, ix: ix ? s.ix : null, store: s.store, tx: s.tx, key: undefined, pk: undefined, value: undefined, got: false, req: null, outKey: undefined, outPk: undefined };
  idbKeep(cur, C, c);
  const req = idbQueue(s.tx, src, () => (idbCursorMove(c, null, null, 1) ? cur : null));
  c.req = req;
  return req;
};
const idbCursorUsable = (c, what, writes) => {
  const t = idbActive(c.tx, what);
  if (writes && t.mode === 'readonly') throw idbErr('ReadOnlyError', `Failed to execute '${what}': The transaction is read-only.`);
  idbThere(c.store, c.ix, what);
};
const idbCursorReady = (c, what) => {
  idbCursorUsable(c, what);
  if (!c.got) throw idbErr('InvalidStateError', `Failed to execute '${what}': The cursor is being iterated or has iterated past its end.`);
};
// Move the cursor `n` steps on, past key (and primary key) when given; false at the end.
const idbCursorMove = (c, toKey, toPk, n) => {
  const list = c.ix ? c.ix.entries : c.store.records;
  const fwd = /^next/.test(c.dir), unique = /unique/.test(c.dir);
  // The entries that can follow are those in the range, past the last one and
  // from the one asked for.
  let from = idbFrom(list, c.range), to = idbTo(list, c.range), found = null, steps = n;
  const pk = c.ix && !unique ? c.pk : undefined, askedPk = toPk === null ? undefined : toPk;
  c.outKey = c.outPk = undefined;
  if (fwd) {
    if (c.key !== undefined) from = Math.max(from, idbPast(list, c.key, pk));
    if (toKey !== null) from = Math.max(from, idbFind(list, toKey, askedPk));
  } else {
    if (c.key !== undefined) to = Math.min(to, idbFind(list, c.key, pk));
    if (toKey !== null) to = Math.min(to, idbPast(list, toKey, askedPk));
  }
  for (; steps > 0 && from < to; steps--) {
    if (fwd) { found = list[from]; from = unique ? idbPast(list, found.key) : from + 1; }
    // Backwards, too, it is the first of those with the same key.
    else { to = unique ? idbFind(list, list[to - 1].key) : to - 1; found = list[to]; }
  }
  if (!found || steps > 0) { c.key = undefined; c.got = false; c.value = undefined; return false; }
  c.key = found.key; c.pk = c.ix ? found.pk : undefined;
  c.got = true;
  if (!c.keyOnly) { const rec = c.ix ? c.store.records[idbFind(c.store.records, found.pk)] : found; c.value = idbValue(rec.value); }
  return true;
};
const idbCursorGo = (cur, c, what, move) => {
  idbCursorReady(c, what);
  c.got = false;
  const t = IDB.get(c.tx);
  const s = IDB.get(c.req);
  s.state = 'pending';
  t.queue.push({ r: c.req, op: () => (move() ? cur : null) });
};

// -- databases
class IDBDatabase extends EventTarget {
  constructor() { illegal(); }
  get name() { return idbOwn(this, IDBDatabase).db.name; }
  get version() { return idbOwn(this, IDBDatabase).version; }
  get objectStoreNames() { const c = idbOwn(this, IDBDatabase); return idbNames(c.names || [...c.db.stores.keys()]); }
  createObjectStore(name, options = {}) {
    const c = idbOwn(this, IDBDatabase);
    const tx = c.upgrading;
    if (!tx) throw idbErr('InvalidStateError', "Failed to execute 'createObjectStore' on 'IDBDatabase': The database is not running a version change transaction.");
    idbActive(tx, "createObjectStore' on 'IDBDatabase");
    name = str(name);
    const keyPath = options && options.keyPath !== undefined ? idbPathOf(options.keyPath) : null;
    const auto = !!(options && options.autoIncrement);
    if (keyPath !== null && !idbValidPath(keyPath)) throw idbErr('SyntaxError', "Failed to execute 'createObjectStore' on 'IDBDatabase': The keyPath option is not a valid key path.");
    if (c.db.stores.has(name)) throw idbErr('ConstraintError', `Failed to execute 'createObjectStore' on 'IDBDatabase': An object store with the specified name already exists.`);
    if (auto && (keyPath === '' || Array.isArray(keyPath))) throw idbErr('InvalidAccessError', "Failed to execute 'createObjectStore' on 'IDBDatabase': The autoIncrement option was set but the keyPath option was empty or an array.");
    c.db.stores.set(name, idbStore(name, keyPath, auto));
    return tx.objectStore(name);
  }
  deleteObjectStore(name) {
    const c = idbOwn(this, IDBDatabase);
    const tx = c.upgrading;
    if (!tx) throw idbErr('InvalidStateError', "Failed to execute 'deleteObjectStore' on 'IDBDatabase': The database is not running a version change transaction.");
    idbActive(tx, "deleteObjectStore' on 'IDBDatabase");
    name = str(name);
    if (!c.db.stores.has(name)) throw idbErr('NotFoundError', "Failed to execute 'deleteObjectStore' on 'IDBDatabase': The specified object store was not found.");
    const store = c.db.stores.get(name), t = IDB.get(tx);
    idbSave(tx, store);
    c.db.stores.delete(name);
    store.gone = true;
    (t.dropped ||= []).push(store);
    for (const ix of store.indexes.values()) { ix.gone = true; (store.dropped ||= []).push(ix); }
    store.indexes = new Map();
  }
  transaction(names, mode = 'readonly', options = {}) {
    const c = idbOwn(this, IDBDatabase);
    mode = mode === undefined ? 'readonly' : str(mode);
    const wrong = () => { throw new TypeError(`Failed to execute 'transaction' on 'IDBDatabase': The provided value '${mode}' is not a valid enum value of type IDBTransactionMode.`); };
    if (!['readonly', 'readwrite', 'versionchange'].includes(mode)) wrong();
    const durability = options && options.durability !== undefined ? str(options.durability) : 'default';
    if (!['default', 'strict', 'relaxed'].includes(durability)) throw new TypeError(`Failed to execute 'transaction' on 'IDBDatabase': The provided value '${durability}' is not a valid enum value of type IDBTransactionDurability.`);
    if (c.upgrading) throw idbErr('InvalidStateError', "Failed to execute 'transaction' on 'IDBDatabase': A version change transaction is running.");
    if (c.closed) throw idbErr('InvalidStateError', "Failed to execute 'transaction' on 'IDBDatabase': The database connection is closing.");
    const list = names !== null && typeof names === 'object' && typeof names[Symbol.iterator] === 'function' ? [...names].map(str) : [str(names)];
    if (!list.length) throw idbErr('InvalidAccessError', "Failed to execute 'transaction' on 'IDBDatabase': The tranaction scope may not be empty.");
    for (const n of list) if (!c.db.stores.has(n)) throw idbErr('NotFoundError', "Failed to execute 'transaction' on 'IDBDatabase': One of the specified object stores was not found.");
    if (mode === 'versionchange') wrong();
    return idbTx(this, [...new Set(list)], mode, durability);
  }
  close() {
    const c = idbOwn(this, IDBDatabase);
    if (c.closed) return;
    c.closed = true;
    if (!c.upgrading) c.names = [...c.db.stores.keys()];
    if (!c.txs.size) c.db.conns.delete(this);
    idbRunWaiting();
  }
}
tag(IDBDatabase, 'IDBDatabase');
onHandlers(IDBDatabase.prototype, ['abort', 'close', 'error', 'versionchange']);

// Opens and deletions wait for the connections in their way to close.
const idbWaiting = [];
const idbRunWaiting = () => { const list = idbWaiting.splice(0); for (const w of list) w(); };
const idbFail = (req, error) => {
  const s = IDB.get(req);
  s.state = 'done'; s.result = undefined; s.error = error;
  fire(req, new Event('error', { bubbles: true, cancelable: true }));
};
// Asks the connections to a database to make way. Goes on when all have closed
// and their transactions are over.
const idbAlone = (req, db, version, go) => {
  const open = () => [...db.conns].filter(x => !IDB.get(x).closed);
  for (const o of open()) if (!IDB.get(o).closed) fire(o, idbVersionEvent('versionchange', db.version, version));
  const wait = () => { if (db.conns.size) idbWaiting.push(wait); else go(); };
  if (!open().length) { wait(); return; }
  queueTask(() => { if (open().length) fire(req, idbVersionEvent('blocked', db.version, version)); wait(); });
};

const idbOpen = (req, name, version, done) => idbHold(name, error => {
  if (error) { idbFail(req, idbErr(error, 'Could not open database.')); done(); return; }
  const rs = IDB.get(req);
  let db = idbDatabases.get(name);
  const existed = !!db;
  if (!db) { db = { name, version: 0, stores: new Map(), conns: new Set(), live: [] }; idbDatabases.set(name, db); }
  const want = version === undefined ? db.version || 1 : version;
  if (want < db.version) {
    idbDrop(name);
    idbFail(req, idbErr('VersionError', `The requested version (${want}) is less than the existing version (${db.version}).`));
    done();
    return;
  }
  const conn = idbMake(IDBDatabase, { db, version: db.version, closed: false, upgrading: null, txs: new Set(), names: null }, idbTarget(IDBDatabase));
  const c = IDB.get(conn);
  if (want === db.version) {
    idbDrop(name);
    db.conns.add(conn); rs.state = 'done'; rs.result = conn;
    fire(req, new Event('success'));
    done();
    return;
  }
  // The transactions in the way need the lease to end.
  idbDrop(name);
  idbAlone(req, db, want, () => idbHold(name, error => {
    if (error) { idbFail(req, idbErr(error, 'Could not open database.')); done(); return; }
    db = idbDatabases.get(name) || db;
    idbDatabases.set(name, db);
    c.db = db;
    db.conns.add(conn);
    const old = db.version;
    if (want < old) {
      idbDrop(name); db.conns.delete(conn);
      idbFail(req, idbErr('VersionError', `The requested version (${want}) is less than the existing version (${old}).`));
      done();
      return;
    }
    const tx = idbTx(conn, [], 'versionchange');
    const t = IDB.get(tx);
    t.oldVersion = old; t.existed = existed && old > 0; t.oldStores = new Map(db.stores);
    for (const s of db.stores.values()) idbSave(tx, s);
    db.version = want; c.version = want; c.upgrading = tx;
    rs.state = 'done'; rs.result = conn; rs.tx = tx;
    t.after = ok => {
      rs.tx = null;
      if (c.closed && !c.names) c.names = [...db.stores.keys()];
      if (ok && !c.closed) fire(req, new Event('success'));
      else {
        if (!ok) c.names = [...db.stores.keys()];
        c.closed = true;
        db.conns.delete(conn);
        idbFail(req, idbErr('AbortError', ok ? 'The connection was closed.' : 'Version change transaction was aborted in upgradeneeded event handler.'));
        idbRunWaiting();
      }
      done();
    };
    if (idbTell(t, req, idbVersionEvent('upgradeneeded', old, want))) idbAbort(tx, idbThrew());
    else idbSoon(tx);
  }));
});
const idbVersionEvent = (type, oldVersion, newVersion) => new IDBVersionChangeEvent(type, { oldVersion, newVersion });

class IDBFactory {
  constructor() { illegal(); }
  open(name, version = undefined) {
    idbOwn(this, IDBFactory);
    if (arguments.length < 1) throw new TypeError("Failed to execute 'open' on 'IDBFactory': 1 argument required, but only 0 present.");
    name = str(name);
    if (version !== undefined) {
      version = Number(version);
      if (!Number.isFinite(version) || version < 1 || version > 9007199254740991) throw new TypeError("Failed to execute 'open' on 'IDBFactory': Value is outside the 'unsigned long long' value range.");
      version = Math.floor(version);
    }
    idbAllowed('open');
    const req = idbRequest(null, null, IDBOpenDBRequest);
    idbLine(name, done => idbOpen(req, name, version, done));
    return req;
  }
  deleteDatabase(name) {
    idbOwn(this, IDBFactory);
    if (arguments.length < 1) throw new TypeError("Failed to execute 'deleteDatabase' on 'IDBFactory': 1 argument required, but only 0 present.");
    name = str(name);
    idbAllowed('deleteDatabase');
    const req = idbRequest(null, null, IDBOpenDBRequest);
    const rs = IDB.get(req);
    idbLine(name, done => idbHold(name, error => {
      if (error) { idbFail(req, idbErr(error, 'Database deletion failed.')); done(); return; }
      const db = idbDatabases.get(name), old = db ? db.version : 0;
      const finish = r => {
        if (r.error) idbFail(req, idbErr(r.error, 'Database deletion failed.'));
        else {
          idbDatabases.delete(name);
          rs.state = 'done'; rs.result = undefined;
          fire(req, idbVersionEvent('success', old, null));
        }
        done();
      };
      idbDrop(name);
      if (!db) { finish({}); return; }
      idbAlone(req, db, null, () => idbHold(name, error => {
        if (error) finish({ error }); else idbDrop(name, { version: 0, schema: true, stores: [] }, finish);
      }));
    }));
    return req;
  }
  databases() {
    try { idbOwn(this, IDBFactory); idbAllowed('databases'); } catch (e) { return Promise.reject(e); }
    if (K.hostIDB) return K.hostAsk('indexedDB',{op:'list'});
    return Promise.resolve([...idbDatabases.values()].filter(d => d.version > 0).map(d => ({ name: d.name, version: d.version })));
  }
  cmp(a, b) {
    idbOwn(this, IDBFactory);
    if (arguments.length < 2) throw new TypeError(`Failed to execute 'cmp' on 'IDBFactory': 2 arguments required, but only ${arguments.length} present.`);
    return idbCmp(idbKey(a, "cmp' on 'IDBFactory"), idbKey(b, "cmp' on 'IDBFactory"));
  }
}
tag(IDBFactory, 'IDBFactory');
const idbAllowed = what => {
  if (K.sandbox && !K.may('same-origin') || /^(about|data):/.test(K.url) && !K.base || !/^file:/.test(K.url) && K.originHere() === 'null') throw idbErr('SecurityError', `Failed to execute '${what}' on 'IDBFactory': access to the Indexed Database API is denied in this context.`);
};
// A frame can start from a recording of this set-up, which has no entries in
// the shared IDB. So the factory gets its own on first use.
const indexedDB_ = Object.create(IDBFactory.prototype);
const theFactory = () => IDB.has(indexedDB_) ? indexedDB_ : idbKeep(indexedDB_, IDBFactory, {});
K.indexedDB = theFactory;
Object.defineProperty(G, 'indexedDB', Object.getOwnPropertyDescriptor({ get indexedDB() { if (this !== undefined && this !== null && this !== G) throw new TypeError('Illegal invocation'); return theFactory(); } }, 'indexedDB'));
