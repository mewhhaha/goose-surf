// Performance timeline, user timing and navigation timing.
// https://w3c.github.io/performance-timeline/ https://w3c.github.io/user-timing/
const PERF = $.symbol('performance entry');
const asDouble = (v, what) => { const n = Number(v); if (!Number.isFinite(n)) throw new TypeError(`${what}: The provided double value is non-finite.`); return n; };
const detailOf = d => (d === undefined || d === null ? null : structuredClone(d));
const isDict = (v, what) => { if (v !== undefined && v !== null && typeof v !== 'object' && typeof v !== 'function') throw new TypeError(`${what}: The provided value is not of type 'dictionary'.`); return v === undefined || v === null ? {} : v; };
const ENTRY_FIELDS = new Map();
let perfEntrySeq = 0;
const perfNavId = 1;
const madeEntry = (cls, fields) => {
  const e = Object.create(cls.prototype);
  hide(e, PERF, { id: ++perfEntrySeq, navigationId: K.isWorker ? 0 : perfNavId, ...fields });
  return e;
};
const entryFields = (cls, own) => {
  ENTRY_FIELDS.set(cls, own);
  for (const k of own) Object.defineProperty(cls.prototype, k, { get: { [k]() { if (!(this instanceof cls) || !this?.[PERF]) throw new TypeError('Illegal invocation'); return this[PERF][k]; } }[k], enumerable: true, configurable: true });
};
const entryToJSON = cls => ({ toJSON() {
  if (!(this instanceof cls) || !this?.[PERF]) throw new TypeError('Illegal invocation');
  const o = {};
  for (let c = Object.getPrototypeOf(this); c && c !== Object.prototype; c = Object.getPrototypeOf(c))
    for (const k of ENTRY_FIELDS.get(c.constructor) || []) if (!(k in o)) o[k] = this[k];
  return o;
} }).toJSON;
class PerformanceEntry {
  constructor() { illegal(); }
}
Object.defineProperty(PerformanceEntry.prototype, 'toJSON', { value: entryToJSON(PerformanceEntry), writable: true, enumerable: true, configurable: true });
entryFields(PerformanceEntry, ['id', 'name', 'entryType', 'startTime', 'duration', 'navigationId']);
tag(PerformanceEntry, 'PerformanceEntry');
class PerformanceMark extends PerformanceEntry {
  constructor(name, options = undefined) {
    need(1, arguments, "'PerformanceMark'");
    const what = "Failed to construct 'PerformanceMark'", o = isDict(options, what);
    name = str(name);
    const detail = o.detail, start = o.startTime;
    if (G.document && TIMINGS.includes(name)) fail('SyntaxError', `${what}: '${name}' is part of the PerformanceTiming interface, and cannot be used as a mark name.`);
    const at = start === undefined ? K.now() : asDouble(start, what);
    if (at < 0) throw new TypeError(`${what}: '${name}' cannot have a negative start time.`);
    return Object.setPrototypeOf(madeEntry(PerformanceMark, { name, entryType: 'mark', startTime: at, duration: 0, detail: detailOf(detail) }), new.target.prototype);
  }
}
entryFields(PerformanceMark, ['detail']);
tag(PerformanceMark, 'PerformanceMark');
const entryClass = (name, fields, base = PerformanceEntry) => { const C = { [name]: class extends base { constructor() { illegal(); } } }[name]; entryFields(C, fields); tag(C, name); return C; };
const PerformanceMeasure = entryClass('PerformanceMeasure', ['detail']);
// What the server says about its own work, from its Server-Timing header.
class PerformanceServerTiming { constructor() { illegal(); } }
for (const k of ['name', 'duration', 'description']) Object.defineProperty(PerformanceServerTiming.prototype, k, { get: { [k]() { if (!this?.[PERF]) throw new TypeError('Illegal invocation'); return this[PERF][k]; } }[k], enumerable: true, configurable: true });
Object.defineProperty(PerformanceServerTiming.prototype, 'toJSON', { value: { toJSON() { if (!this?.[PERF]) throw new TypeError('Illegal invocation'); return { name: this.name, duration: this.duration, description: this.description }; } }.toJSON, writable: true, enumerable: true, configurable: true });
tag(PerformanceServerTiming, 'PerformanceServerTiming');
const serverTimings = header => {
  const list = [];
  let at = 0;
  const take = re => { re.lastIndex = at; const m = re.exec(header); if (!m) return null; at = re.lastIndex; return m[1]; };
  const TOKEN = /[ \t]*([!#$%&'*+\-.^_`|~\w]+)[ \t]*/y, REST = /([^,;]*)/y, QUOTED = /[ \t]*"((?:[^"\\]|\\.)*)"/y;
  for (;;) {
    const name = header ? take(TOKEN) : null;
    if (name === null) break;
    const said = new Map();
    take(REST);
    while (take(/[ \t]*(;)/y)) {
      const key = take(TOKEN);
      if (key === null) continue;
      let value = '';
      if (take(/[ \t]*(=)/y)) {
        const quoted = take(QUOTED);
        value = quoted === null ? take(TOKEN) ?? '' : quoted.replace(/\\(.)/g, '$1');
      }
      take(REST);
      if (!said.has(lc(key))) said.set(lc(key), value);
    }
    const e = Object.create(PerformanceServerTiming.prototype);
    hide(e, PERF, { name, duration: parseFloat(said.get('dur')) || 0, description: said.get('desc') ?? '' });
    list.push(e);
    if (!take(/[ \t]*(,)/y)) break;
  }
  return Object.freeze(list);
};
const PerformanceResourceTiming = entryClass('PerformanceResourceTiming', ['initiatorType', 'deliveryType', 'nextHopProtocol', 'workerStart', 'redirectStart', 'redirectEnd', 'fetchStart', 'domainLookupStart', 'domainLookupEnd', 'connectStart', 'connectEnd', 'secureConnectionStart', 'requestStart', 'finalResponseHeadersStart', 'firstInterimResponseStart', 'responseStart', 'responseEnd', 'workerRouterEvaluationStart', 'workerCacheLookupStart', 'workerMatchedRouterSource', 'workerFinalRouterSource', 'transferSize', 'encodedBodySize', 'decodedBodySize', 'responseStatus', 'renderBlockingStatus', 'contentType', 'contentEncoding', 'serverTiming']);
Object.defineProperty(PerformanceResourceTiming.prototype, 'toJSON', { value: entryToJSON(PerformanceResourceTiming), writable: true, enumerable: true, configurable: true });
const PerformanceNavigationTiming = entryClass('PerformanceNavigationTiming', ['unloadEventStart', 'unloadEventEnd', 'domInteractive', 'domContentLoadedEventStart', 'domContentLoadedEventEnd', 'domComplete', 'loadEventStart', 'loadEventEnd', 'type', 'redirectCount', 'criticalCHRestart', 'notRestoredReasons', 'confidence'], PerformanceResourceTiming);
Object.defineProperty(PerformanceNavigationTiming.prototype, 'toJSON', { value: entryToJSON(PerformanceNavigationTiming), writable: true, enumerable: true, configurable: true });
const visibilityOf = t => {
  if (!t || !Object.hasOwn(t, PERF) || t[PERF].entryType !== 'visibility-state') throw new TypeError('Illegal invocation');
  return t[PERF];
};
class VisibilityStateEntry extends PerformanceEntry {
  constructor() { illegal(); }
  get name() { return visibilityOf(this).name; }
  get entryType() { return visibilityOf(this).entryType; }
  get startTime() { return visibilityOf(this).startTime; }
  get duration() { return visibilityOf(this).duration; }
}
tag(VisibilityStateEntry, 'VisibilityStateEntry');
const NRR = $.symbol('not restored reasons');
const nrrOf = (t, C) => { if (!(t instanceof C) || !t?.[NRR]) throw new TypeError('Illegal invocation'); return t[NRR]; };
class NotRestoredReasonDetails {
  constructor() { illegal(); }
  get reason() { return nrrOf(this, NotRestoredReasonDetails).reason; }
  toJSON() { return { reason: nrrOf(this, NotRestoredReasonDetails).reason }; }
}
tag(NotRestoredReasonDetails, 'NotRestoredReasonDetails');
class NotRestoredReasons {
  constructor() { illegal(); }
  get src() { return nrrOf(this, NotRestoredReasons).src; }
  get id() { return nrrOf(this, NotRestoredReasons).id; }
  get name() { return nrrOf(this, NotRestoredReasons).name; }
  get url() { return nrrOf(this, NotRestoredReasons).url; }
  get reasons() { return nrrOf(this, NotRestoredReasons).reasons; }
  get children() { return nrrOf(this, NotRestoredReasons).children; }
  toJSON() {
    const d = nrrOf(this, NotRestoredReasons);
    return {
      src: d.src, id: d.id, name: d.name, url: d.url,
      reasons: d.reasons ? d.reasons.map(r => r.toJSON()) : null,
      children: d.children ? d.children.map(c => c.toJSON()) : null,
    };
  }
}
tag(NotRestoredReasons, 'NotRestoredReasons');

// Pages ask for marks and measures by name, so they are kept in a list for
// each name, in the order in which they were made.
const perfMarks = new Map(), perfMeasures = new Map();
const perfResources = [], perfOther = [];
const keepNamed = (map, e) => { const name = e[PERF].name, l = map.get(name); if (l) l.push(e); else map.set(name, [e]); };
const addNamed = (out, map) => { for (const l of map.values()) for (let i = 0; i < l.length; i++) out.push(l[i]); return out; };
let perfOrder = 0;
// The broker delivers a complete resource, or headers and streamed chunks.
// Publish once at completion, before a link's load event. Transport phases
// that the broker cannot measure remain zero.
let resourceLimit = 250, resourceCount = 0, overflowPending = false;
// Bound the transient queue independently of the caller's primary limit.
const RESOURCE_OVERFLOW_LIMIT = 250;
const resourceOverflow = [];
const dropped = { mark: 0, measure: 0, navigation: 0, resource: 0 };
const droppedFor = o => { let n = 0; for (const t of o._types) n += dropped[t] || 0; return n; };
const drainResourceOverflow = () => {
  try {
    while (resourceOverflow.length) {
      const pending = resourceOverflow.length;
      if (resourceCount >= resourceLimit)
        fireSimple(G.performance, 'resourcetimingbufferfull');
      const count = Math.min(resourceOverflow.length, Math.max(0, resourceLimit - resourceCount));
      if (!count) break;
      for (const entry of resourceOverflow.splice(0, count)) { entry[PERF]._seq = ++perfOrder; perfResources.push(entry); }
      resourceCount += count;
      if (resourceOverflow.length >= pending) break;
    }
  } finally {
    resourceOverflow.length = 0;
    overflowPending = false;
  }
};
const initiators = new Map([['stylesheet','link'],['link','link'],['image','img'],['xhr','xmlhttprequest'],
  ['font','css'],['prefetch','link'],['script','script'],['module','script'],['fetch','fetch'], ['eventsource','other'], ['media','video']]);
// The addresses that drawing waits for. An element can ask for one that has
// been loaded ahead of it.
const heldBy = new Set();
K.holdsRender = url => {
  if (heldBy.has(url)) return;
  heldBy.add(url);
  for (let i = 0; i < perfResources.length; i++) { const d = perfResources[i][PERF]; if (d.name === url) d.renderBlockingStatus = 'blocking'; }
  for (let i = 0; i < resourceOverflow.length; i++) { const d = resourceOverflow[i][PERF]; if (d.name === url) d.renderBlockingStatus = 'blocking'; }
};
const OPAQUE = { pass:false, readable:false };
// `t` is what the host says of the request, in milliseconds after it began.
const publishResource = (name, initiatorType, startTime, t = OPAQUE) => {
  const deferred = overflowPending || resourceCount >= resourceLimit;
  const scheduleDrain = deferred && !overflowPending;
  const queued = deferred && resourceOverflow.length < RESOURCE_OVERFLOW_LIMIT;
  if (deferred) {
    // Count each miss of the primary buffer once, even if a full-event
    // handler later makes room and recovers the entry.
    dropped.resource++;
    if (!queued && !perfObservers.size) return;
  } else resourceCount++;
  const now = Math.max(startTime, K.now()), at = ms => Math.min(now, startTime + ms), pass = t.pass, known = pass || t.readable;
  const responseEnd = t.end === undefined ? now : at(t.end), fetchStart = pass ? at(t.from) : startTime, connected = pass ? fetchStart : 0, answered = pass ? at(t.headers) : 0;
  const encoded = known ? t.encoded : 0;
  const entry = K.entry('PerformanceResourceTiming', {
    name, entryType:'resource', initiatorType, startTime, duration:responseEnd-startTime,
    workerStart:0, redirectStart:pass && t.hops ? startTime : 0, redirectEnd:pass && t.hops ? fetchStart : 0, fetchStart,
    domainLookupStart:connected, domainLookupEnd:connected, connectStart:connected, connectEnd:connected,
    secureConnectionStart:pass && t.secure ? connected : 0, requestStart:pass ? at(t.asked) : 0,
    finalResponseHeadersStart:answered, firstInterimResponseStart:0, responseStart:answered, responseEnd,
    workerRouterEvaluationStart:0, workerCacheLookupStart:0,
    workerMatchedRouterSource:'', workerFinalRouterSource:'',
    transferSize:!pass || t.kept === 1 ? 0 : t.kept === 2 ? 300 : encoded + 300, encodedBodySize:encoded, decodedBodySize:known ? t.decoded : 0,
    responseStatus:t.readable ? t.status : 0, deliveryType:pass && t.kept ? 'cache' : '', nextHopProtocol:pass ? t.protocol : '', serverTiming:serverTimings(pass && t.server),
    renderBlockingStatus:heldBy.has(name) ? 'blocking' : 'non-blocking', contentType:t.readable ? t.mime : '', contentEncoding:t.readable ? t.encoding : '',
  }, deferred);
  if (queued) resourceOverflow.push(entry);
  // Queue observer delivery before dispatching the full-buffer event.
  if (scheduleDrain) {
    overflowPending = true;
    setTimeout(drainResourceOverflow, 0);
  }
};
K.initiatorOf = (kind, o) => o?.initiator || initiators.get(kind);
K.recordResource = (initiatorType, name, startTime, r) => { if (/^https?:/i.test(name)) publishResource(r?.timed?.url || name, initiatorType, startTime, r?.timed); };
// A request that a policy held back.
K.resourceRefused = (kind, name, o) => { if ((o?.initiator || initiators.has(kind)) && /^https?:/i.test(name)) publishResource(name, o?.initiator || initiators.get(kind), K.now()); };
K.timeResource = (kind, name, done, o) => {
  const initiatorType = o?.initiator || initiators.get(kind);
  if (K.isJsShell || !initiatorType || o?.veiled || !/^https?:/i.test(name)) return done;
  const startTime = K.now();
  return r => {
    if (r.more === undefined && !r.stopped) publishResource(r.timed?.url || name, initiatorType, startTime, r.timed);
    done(r);
  };
};
// Style sheets from elsewhere that a page can't read. What they ask for isn't
// the page's to know either.
K.veiledSheets = new Set();
K.sheetFrom = (url, r) => { const at = r.url || url; if (/^https?:/.test(at) && !r.cors && new URL(at).origin !== pageOrigin()) K.veiledSheets.add(at); return at; };
const perfObservers = new Set();
const byStart = l => {
  const n = l.length;
  if (n <= 1) return l.slice();
  const indexed = new Array(n);
  for (let i = 0; i < n; i++) indexed[i] = [l[i], i];
  indexed.sort((a, b) => a[0][PERF].startTime - b[0][PERF].startTime || a[1] - b[1]);
  const out = new Array(n);
  for (let i = 0; i < n; i++) out[i] = indexed[i][0];
  return out;
};
const byStartSeq = (l, nav) => {
  const out = nav ? [nav] : [];
  for (let i = 0; i < l.length; i++) out.push(l[i]);
  if (out.length <= 1) return out;
  out.sort((a, b) => {
    const da = a[PERF], db = b[PERF];
    if (da.startTime !== db.startTime) return da.startTime - db.startTime;
    const sa = a === nav ? 0 : da._seq;
    const sb = b === nav ? 0 : db._seq;
    return sa - sb;
  });
  return out;
};
let tellingDue = false;
const tellObservers = () => {
  tellingDue = false;
  for (const o of [...perfObservers]) {
    const list = o._q;
    o._q = [];
    if (!list.length) continue;
    const l = Object.create(PerformanceObserverEntryList.prototype);
    hide(l, PERF, byStart(list));
    const opts = o._needsDropped ? { droppedEntriesCount: droppedFor(o) } : {};
    o._needsDropped = false;
    const call = () => o._cb.call(o, l, o, opts);
    try { K.scriptTimed('user-callback', 'PerformanceObserverCallback', o._cb, call); } catch (x) { report(x); }
  }
};
const tellSoon = () => { if (!tellingDue) { tellingDue = true; setTimeout(tellObservers, 0); } };
const queueForObservers = e => {
  if (!perfObservers.size) return;
  const d = e[PERF], et = d.entryType;
  for (const o of perfObservers) if (o._types.has(et) && (et !== 'event' || d.duration >= o._least)) { o._q.push(e); tellSoon(); }
};
K.entry = (cls, fields, hidden) => {
  const e = cls === 'mark' ? fields : madeEntry(cls === 'PerformanceResourceTiming' ? PerformanceResourceTiming : G[cls], fields);
  if (!hidden) {
    const d = e[PERF];
    d._seq = ++perfOrder;
    const et = d.entryType;
    if (et === 'resource') perfResources.push(e);
    else if (et === 'mark') keepNamed(perfMarks, e);
    else if (et === 'measure') keepNamed(perfMeasures, e);
    else perfOther.push(e);
  }
  queueForObservers(e);
  return e;
};
K.visibilityEntry = startTime => {
  let name = 'visible';
  if (K.hidden) name = 'hidden';
  const e = madeEntry(VisibilityStateEntry, { name, entryType: 'visibility-state', startTime, duration: 0 });
  e[PERF]._seq = ++perfOrder;
  perfOther.push(e);
  queueForObservers(e);
};
const picked = (l, name, type) => {
  const out = [];
  for (let i = 0; i < l.length; i++) {
    const e = l[i], d = e[PERF];
    if ((name === undefined || d.name === name) && (type === undefined || d.entryType === type)) out.push(e);
  }
  return out;
};
class PerformanceObserverEntryList {
  constructor() { illegal(); }
  getEntries() { if (!this?.[PERF]) throw new TypeError('Illegal invocation'); return this[PERF].slice(); }
  getEntriesByType(type) { if (!this?.[PERF]) throw new TypeError('Illegal invocation'); need(1, arguments, "'getEntriesByType' on 'PerformanceObserverEntryList'"); return picked(this[PERF], undefined, str(type)); }
  getEntriesByName(name, type = undefined) { if (!this?.[PERF]) throw new TypeError('Illegal invocation'); need(1, arguments, "'getEntriesByName' on 'PerformanceObserverEntryList'"); return picked(this[PERF], str(name), type === undefined ? type : str(type)); }
}
tag(PerformanceObserverEntryList, 'PerformanceObserverEntryList');
const WINDOW_ENTRY_TYPES = Object.freeze(['element', 'event', 'first-input', 'largest-contentful-paint', 'layout-shift', 'long-animation-frame', 'longtask', 'mark', 'measure', 'navigation', 'paint', 'resource', 'visibility-state']);
const WORKER_ENTRY_TYPES = Object.freeze(['mark', 'measure', 'resource']);
const supportedTypes = () => (G.document ? WINDOW_ENTRY_TYPES : WORKER_ENTRY_TYPES);
class PerformanceObserver {
  constructor(callback) {
    need(1, arguments, "'PerformanceObserver'");
    if (typeof callback !== 'function') throw new TypeError("Failed to construct 'PerformanceObserver': parameter 1 is not of type 'Function'.");
    hide(this, '_cb', callback); hide(this, '_q', []); hide(this, '_types', new Set()); hide(this, '_mode', '');
    hide(this, '_needsDropped', false); hide(this, '_least', 104);
  }
  observe(options = {}) {
    if (!this?._types) throw new TypeError('Illegal invocation');
    const what = "Failed to execute 'observe' on 'PerformanceObserver'", o = isDict(options, what);
    let { buffered, durationThreshold, entryTypes: list, type } = o;
    if (list !== undefined) {
      if (list === null || typeof list !== 'object' || typeof list[Symbol.iterator] !== 'function') throw new TypeError(`${what}: Failed to read the 'entryTypes' property from 'PerformanceObserverInit': The provided value cannot be converted to a sequence.`);
      list = Array.from(list, str);
    }
    if (type !== undefined) type = str(type);
    if (list === undefined && type === undefined) throw new TypeError(`${what}: An observe() call must include either entryTypes or type arguments.`);
    if (list !== undefined && type !== undefined) throw new TypeError(`${what}: entryTypes must be used on its own.`);
    const mode = list ? 'multiple' : 'single';
    if (this._mode && this._mode !== mode) fail('InvalidModificationError', `${what}: This PerformanceObserver has performed observe({${list ? 'type' : 'entryTypes'}}), therefore it cannot perform observe({${list ? 'entryTypes' : 'type'}}).`);
    this._mode = mode;
    this._needsDropped = true;
    const allowed = supportedTypes();
    if (list) {
      list = list.filter(t => allowed.includes(t));
      if (!list.length) return;
      this._types = new Set(list);
      for (const t of list) K.watchPaints?.(t);
    } else {
      if (!allowed.includes(type)) return;
      this._types.add(type);
      if (type === 'event') this._least = durationThreshold === undefined ? 104 : Math.max(16, asDouble(durationThreshold, what));
      K.watchPaints?.(type, buffered);
      if (buffered) {
        const old = K.paintBuffers?.[type]?.filter(e => type !== 'event' || e.duration >= this._least) || picked(allEntries(), undefined, type);
        if (old.length) { this._q.push(...old); tellSoon(); }
      }
    }
    perfObservers.add(this);
  }
  disconnect() { if (!this?._types) throw new TypeError('Illegal invocation'); perfObservers.delete(this); this._q = []; this._types.clear(); this._needsDropped = false; }
  takeRecords() { if (!this?._types) throw new TypeError('Illegal invocation'); const q = this._q; this._q = []; return byStart(q); }
}
Object.defineProperty(PerformanceObserver, 'supportedEntryTypes', { get() { return supportedTypes(); }, enumerable: true, configurable: true });
tag(PerformanceObserver, 'PerformanceObserver');

K.times = {}; // milestones of this document, in milliseconds after its start
const TIMINGS = ['navigationStart', 'unloadEventStart', 'unloadEventEnd', 'redirectStart', 'redirectEnd', 'fetchStart', 'domainLookupStart', 'domainLookupEnd', 'connectStart', 'connectEnd', 'secureConnectionStart', 'requestStart', 'responseStart', 'responseEnd', 'domLoading', 'domInteractive', 'domContentLoadedEventStart', 'domContentLoadedEventEnd', 'domComplete', 'loadEventStart', 'loadEventEnd'];
const PERF_TIMING = $.symbol('perf timing'), PERF_NAV = $.symbol('perf nav'), PERF_CONF = $.symbol('perf confidence');
class PerformanceTimingConfidence {
  constructor() { illegal(); }
  get randomizedTriggerRate() { if (!this?.[PERF_CONF]) throw new TypeError('Illegal invocation'); return 0; }
  get value() { if (!this?.[PERF_CONF]) throw new TypeError('Illegal invocation'); return 'high'; }
  toJSON() { if (!this?.[PERF_CONF]) throw new TypeError('Illegal invocation'); return { randomizedTriggerRate: 0, value: 'high' }; }
}
tag(PerformanceTimingConfidence, 'PerformanceTimingConfidence');
const confidenceObject = Object.create(PerformanceTimingConfidence.prototype);
hide(confidenceObject, PERF_CONF, true);
class PerformanceTiming {
  constructor() { illegal(); }
  toJSON() { if (!this?.[PERF_TIMING]) throw new TypeError('Illegal invocation'); const o = {}; for (const k of TIMINGS) o[k] = this[k]; return o; }
}
// The host tells of the document's request in milliseconds after it began,
// `start` after the navigation did. How it ended comes when it has.
// With a clock in whole milliseconds a connection can begin together with the
// navigation. For a secure one 0 would say that it wasn't.
const connectedAt = r => Math.max(r.start + r.from, r.secure ? 0.1 : 0);
const REQUEST_TIMES = {
  unloadEventStart:r => r.unload?.[0], unloadEventEnd:r => r.unload?.[1],
  redirectStart:r => r.hops && Math.max(r.start, 0.1), redirectEnd:r => r.hops && r.start + r.from,
  secureConnectionStart:r => r.secure && connectedAt(r), requestStart:r => Math.max(r.start + r.asked, connectedAt(r)),
  responseStart:r => r.start + r.headers, responseEnd:r => r.end !== undefined && r.start + r.end,
  finalResponseHeadersStart:r => r.start + r.headers,
};
for (const k of ['fetchStart', 'domainLookupStart', 'domainLookupEnd', 'connectStart', 'connectEnd']) REQUEST_TIMES[k] = connectedAt;
// When the milestone of the document `times` is about was, or 0.
const milestone = (times, k) => k in REQUEST_TIMES ? times.request ? Math.min(REQUEST_TIMES[k](times.request) || 0, times.request.now) : 0 : times[k] || 0;
K.navigationTimes = (r, stream) => {
  if (stream !== undefined && stream !== parser.network) return;
  r.now = K.now();
  K.times.request = { ...K.times.request, ...r, start:K.times.request?.start ?? r.start };
};
for (const k of TIMINGS) Object.defineProperty(PerformanceTiming.prototype, k, { get() {
  if (!this?.[PERF_TIMING]) throw new TypeError('Illegal invocation');
  if (k === 'navigationStart') return K.origin;
  if (k === 'domLoading') return K.origin + Math.floor(K.times.request?.ago ?? 0);
  if (!K.times.request && k in REQUEST_TIMES) return /^(unload|redirect|secure)/.test(k) ? 0 : K.origin;
  const at = milestone(K.times, k);
  return at ? K.origin + Math.floor(at) : 0;
}, enumerable: true, configurable: true });
tag(PerformanceTiming, 'PerformanceTiming');
class PerformanceNavigation {
  constructor() { illegal(); }
  get type() { if (!this?.[PERF_NAV]) throw new TypeError('Illegal invocation'); return K.activationType === 'reload' ? 1 : K.activationType === 'traverse' ? 2 : 0; }
  get redirectCount() { if (!this?.[PERF_NAV]) throw new TypeError('Illegal invocation'); return K.times.request?.hops ?? 0; }
  toJSON() { if (!this?.[PERF_NAV]) throw new TypeError('Illegal invocation'); return { type: this.type, redirectCount: this.redirectCount }; }
}
for (const [k, v] of [['TYPE_NAVIGATE', 0], ['TYPE_RELOAD', 1], ['TYPE_BACK_FORWARD', 2], ['TYPE_RESERVED', 255]])
  for (const o of [PerformanceNavigation, PerformanceNavigation.prototype]) Object.defineProperty(o, k, { value: v, enumerable: true });
tag(PerformanceNavigation, 'PerformanceNavigation');
// Navigation is already visible to scripts while the document is loading.
// Tie the entry to this document's milestones, even if a script retains it
// across a same-document history update or document replacement.
const navigationEntry = () => {
  const times = K.times;
  if (times.navigation) return times.navigation;
  const entry = madeEntry(PerformanceNavigationTiming, {
    name: times.url ?? K.url, entryType: 'navigation', startTime: 0, initiatorType: 'navigation', deliveryType: '', nextHopProtocol: 'http/1.1', type: K.activationType === 'reload' ? 'reload' : K.activationType === 'traverse' ? 'back_forward' : 'navigate', renderBlockingStatus: 'non-blocking', responseStatus: 200, redirectCount: 0, serverTiming: [],
    finalResponseHeadersStart: 0, firstInterimResponseStart: 0, workerRouterEvaluationStart: 0, workerCacheLookupStart: 0, workerMatchedRouterSource: '', workerFinalRouterSource: '', contentType: '', contentEncoding: '',
    criticalCHRestart: 0, notRestoredReasons: null, confidence: confidenceObject,
    workerStart: 0,
  });
  const live = (key, get) => Object.defineProperty(entry[PERF], key, { get, enumerable: true });
  for (const key of [...TIMINGS, 'finalResponseHeadersStart']) if (key !== 'navigationStart' && key !== 'domLoading') live(key, () => milestone(times, key));
  // Sizes, too, are only known once it has all come.
  const said = (key, name, other) => live(key, () => times.request?.[name] ?? other);
  said('encodedBodySize', 'encoded', 0); said('decodedBodySize', 'decoded', 0); said('redirectCount', 'hops', 0); said('responseStatus', 'status', 200);
  said('nextHopProtocol', 'protocol', times.request ? '' : 'http/1.1'); said('contentType', 'mime', ''); said('contentEncoding', 'encoding', '');
  live('transferSize', () => { const r = times.request; return !r || r.encoded === undefined || r.kept === 1 ? 0 : r.kept === 2 ? 300 : r.encoded + 300; });
  let timings = null;
  live('serverTiming', () => { const text = times.request?.server; return timings ??= text === undefined ? Object.freeze([]) : serverTimings(text); });
  live('deliveryType', () => times.request?.kept ? 'cache' : '');
  Object.defineProperty(entry[PERF], 'duration', { get() { return times.loadEventEnd || 0; } });
  return times.navigation = entry;
};
K.finishNavigationTiming = () => {
  if (perfObservers.size) queueForObservers(navigationEntry());
};
const allEntries = () => {
  const nav = G.document ? navigationEntry() : null;
  const combined = [];
  for (let i = 0; i < perfResources.length; i++) combined.push(perfResources[i]);
  addNamed(combined, perfMarks);
  addNamed(combined, perfMeasures);
  for (let i = 0; i < perfOther.length; i++) combined.push(perfOther[i]);
  return byStartSeq(combined, nav);
};
// The time a mark's name, or a number, stands for.
const markTime = (m, what) => {
  if (typeof m === 'number') { asDouble(m, what); if (m < 0) throw new TypeError(`${what}: The provided time value cannot be negative.`); return m; }
  m = str(m);
  if (G.document && TIMINGS.includes(m)) {
    if (m === 'navigationStart') return 0;
    const at = timingObject[m];
    if (!at) fail('InvalidAccessError', `${what}: '${m}' is empty: either the event hasn't happened yet, or it would provide cross-origin timing information.`);
    return at - K.origin;
  }
  const l = perfMarks.get(m);
  if (l) return l[l.length - 1][PERF].startTime;
  fail('SyntaxError', `${what}: The mark '${m}' does not exist.`);
};
const PERFORMANCE = $.symbol('performance');
const checkPerformance = self => {
  if (!self || self[PERFORMANCE] !== self) throw new TypeError('Illegal invocation');
};
class Performance extends EventTarget {
  constructor(token = undefined) {
    super();
    if (token !== PERFORMANCE) illegal();
    hide(this, PERFORMANCE, this);
  }
  now() { checkPerformance(this); return K.now(); }
  mark(name, options = undefined) { checkPerformance(this); need(1, arguments, "'mark' on 'Performance'"); return K.entry('mark', new PerformanceMark(name, options)); }
  measure(name, startOrOptions = undefined, endMark = undefined) {
    checkPerformance(this);
    need(1, arguments, "'measure' on 'Performance'");
    const what = "Failed to execute 'measure' on 'Performance'";
    name = str(name);
    let o = startOrOptions !== null && typeof startOrOptions === 'object' ? startOrOptions : null;
    const { detail, duration, end, start } = o || {};
    if (o && start === undefined && end === undefined && duration === undefined && detail === undefined) o = null, startOrOptions = undefined;
    if (o) {
      if (endMark !== undefined) throw new TypeError(`${what}: If a non-empty PerformanceMeasureOptions object was passed, |end_mark| must not be passed.`);
      if (start === undefined && end === undefined) throw new TypeError(`${what}: If a non-empty PerformanceMeasureOptions object was passed, at least one of its 'start' or 'end' properties must be present.`);
      if (start !== undefined && end !== undefined && duration !== undefined) throw new TypeError(`${what}: If a non-empty PerformanceMeasureOptions object was passed, it must not have all of its 'start', 'duration', and 'end' properties defined`);
    }
    const long = duration === undefined ? undefined : asDouble(duration, what);
    const e = endMark !== undefined ? markTime(str(endMark), what) : end !== undefined ? markTime(end, what) : long !== undefined ? markTime(start, what) + long : K.now();
    const s = start !== undefined ? markTime(start, what) : long !== undefined ? e - long : !o && startOrOptions !== undefined && startOrOptions !== null ? markTime(str(startOrOptions), what) : 0;
    return K.entry('PerformanceMeasure', { name, entryType: 'measure', startTime: s, duration: e - s, detail: detailOf(detail) });
  }
  clearMarks(name = undefined) {
    checkPerformance(this);
    if (name === undefined) perfMarks.clear(); else perfMarks.delete(str(name));
  }
  clearMeasures(name = undefined) {
    checkPerformance(this);
    if (name === undefined) perfMeasures.clear(); else perfMeasures.delete(str(name));
  }
  clearResourceTimings() { checkPerformance(this); resourceCount = 0; perfResources.length = 0; }
  setResourceTimingBufferSize(size) {
    checkPerformance(this);
    need(1, arguments, "'setResourceTimingBufferSize' on 'Performance'");
    resourceLimit = toULong(size);
  }
  getEntries() { checkPerformance(this); K.watchPaints?.('paint', true); return allEntries(); }
  getEntriesByType(type) {
    checkPerformance(this);
    need(1, arguments, "'getEntriesByType' on 'Performance'");
    type = str(type);
    if (type === 'paint') K.watchPaints?.(type, true);
    if (type === 'mark') return byStartSeq(addNamed([], perfMarks), null);
    if (type === 'measure') return byStartSeq(addNamed([], perfMeasures), null);
    if (type === 'resource') return byStartSeq(perfResources, null);
    if (type === 'navigation') return G.document ? [navigationEntry()] : [];
    return byStartSeq(picked(perfOther, undefined, type), null);
  }
  getEntriesByName(name, type = undefined) {
    checkPerformance(this);
    need(1, arguments, "'getEntriesByName' on 'Performance'");
    name = str(name);
    if (name.startsWith('first-')) K.watchPaints?.('paint', true);
    const t = type === undefined ? undefined : str(type);
    if (t === 'mark') return byStartSeq(perfMarks.get(name) || [], null);
    if (t === 'measure') return byStartSeq(perfMeasures.get(name) || [], null);
    if (t === 'resource') return byStartSeq(picked(perfResources, name, undefined), null);
    const nav = G.document && (t === undefined || t === 'navigation') ? navigationEntry() : null;
    let found = t === 'navigation' ? [] : picked(perfOther, name, t);
    if (t === undefined) found = found.concat(picked(perfResources, name, undefined), perfMarks.get(name) || [], perfMeasures.get(name) || []);
    return byStartSeq(found, nav && nav[PERF].name === name ? nav : null);
  }
  toJSON() { checkPerformance(this); return G.document ? { timeOrigin: this.timeOrigin, timing: this.timing, navigation: this.navigation } : { timeOrigin: this.timeOrigin }; }
}
onHandlers(Performance.prototype, ['resourcetimingbufferfull']);
getters(Performance.prototype, {
  timeOrigin() { checkPerformance(this); return K.origin; },
  timing() { checkPerformance(this); return timingObject; },
  navigation() { checkPerformance(this); return navigationObject; },
});
const timingObject = Object.create(PerformanceTiming.prototype);
hide(timingObject, PERF_TIMING, true);
const navigationObject = Object.create(PerformanceNavigation.prototype);
hide(navigationObject, PERF_NAV, true);
tag(Performance, 'Performance');
const perfObject = K.performance = new Performance(PERFORMANCE);
Object.defineProperty(G, 'performance', Object.getOwnPropertyDescriptor({
  get performance() { if (this !== undefined && this !== null && this !== G && !(G.Window && this instanceof G.Window)) throw new TypeError('Illegal invocation'); return perfObject; },
  set performance(v) { if (this !== undefined && this !== null && this !== G && !(G.Window && this instanceof G.Window)) throw new TypeError('Illegal invocation'); Object.defineProperty(this || G, 'performance', { value: v, writable: true, enumerable: true, configurable: true }); },
}, 'performance'));
if (K._prejit) K._prejit.push(madeEntry, queueForObservers, keepNamed, addNamed, picked, markTime, byStart, byStartSeq, Performance.prototype.now, Performance.prototype.mark, Performance.prototype.measure, Performance.prototype.clearMarks, Performance.prototype.clearMeasures);
