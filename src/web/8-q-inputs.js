// ---------------------------------------------------- how long input took to show
// https://w3c.github.io/event-timing/
const TIMED_INPUT = ['auxclick', 'click', 'contextmenu', 'dblclick', 'mousedown', 'mouseenter', 'mouseleave', 'mouseout', 'mouseover', 'mouseup',
  'pointerover', 'pointerenter', 'pointerdown', 'pointerup', 'pointercancel', 'pointerout', 'pointerleave', 'gotpointercapture', 'lostpointercapture',
  'touchstart', 'touchend', 'touchcancel', 'keydown', 'keypress', 'keyup', 'beforeinput', 'input', 'compositionstart', 'compositionupdate', 'compositionend',
  'dragstart', 'dragend', 'dragenter', 'dragleave', 'dragover', 'drop'];
const inputCounts = new Map(TIMED_INPUT.map(k => [k, 0]));
const COUNTS = $.symbol('event counts');
const countsOf = self => { if (!self?.[COUNTS]) throw new TypeError('Illegal invocation'); return inputCounts; };
class EventCounts {
  constructor() { illegal(); }
  get size() { return countsOf(this).size; }
  entries() { return countsOf(this).entries(); }
  forEach(callback, self = undefined) {
    const counts = countsOf(this);
    need(1, arguments, "'forEach' on 'EventCounts'");
    if (typeof callback !== 'function') throw new TypeError("Failed to execute 'forEach' on 'EventCounts': parameter 1 is not of type 'Function'.");
    counts.forEach((v, k) => callback.call(self, v, k, this));
  }
  get(type) { const counts = countsOf(this); need(1, arguments, "'get' on 'EventCounts'"); return counts.get(str(type)); }
  has(type) { const counts = countsOf(this); need(1, arguments, "'has' on 'EventCounts'"); return counts.has(str(type)); }
  keys() { return countsOf(this).keys(); }
  values() { return countsOf(this).values(); }
}
for (const k of ['size', 'entries', 'forEach', 'get', 'has', 'keys', 'values']) Object.defineProperty(EventCounts.prototype, k, { enumerable: true });
Object.defineProperty(EventCounts.prototype, Symbol.iterator, { value: EventCounts.prototype.entries, writable: true, configurable: true });
tag(EventCounts, 'EventCounts');
const eventCountsObject = Object.create(EventCounts.prototype);
hide(eventCountsObject, COUNTS, true);
// Presses, taps and keys are numbered. All events of one share its number.
const interactions = { count: 0, last: 1000 + Math.floor(Math.random() * 9000), downs: new Map(), keys: new Map(), key: 0 };
const newInteraction = () => { interactions.count++; return interactions.last += 7; };
const interactionOf = (ev, type, rec) => {
  const s = interactions;
  if (type === 'keydown') { const id = newInteraction(); s.keys.set(ev.code || ev.key, id); s.key = id; return id; }
  if (type === 'keypress') return s.key;
  if (type === 'keyup') { const key = ev.code || ev.key, id = s.keys.get(key) || 0; s.keys.delete(key); return id; }
  if (type !== 'pointerdown' && type !== 'pointerup' && type !== 'pointercancel' && type !== 'contextmenu' && type !== 'click') return 0;
  const pointer = ev.pointerId;
  // A key stands for one without a pointer.
  if (type === 'click' && pointer === -1) return s.key;
  if (type === 'pointerdown') { s.downs.set(pointer, { rec, id: 0 }); return 0; }
  const down = s.downs.get(pointer);
  if (!down) return 0;
  if (type === 'pointercancel') { s.downs.delete(pointer); down.rec.settled = true; return 0; }
  if (!down.id) { down.id = newInteraction(); down.rec.id = down.id; down.rec.settled = true; }
  if (type === 'click') s.downs.delete(pointer);
  return down.id;
};
const PRESSING = new Set(['pointerdown', 'mousedown', 'keydown', 'click']);
const timed = { open: [], waiting: [], first: false, soon: false };
const selectorOf = n => {
  if (!n || !$.isNode(n)) return '';
  if ($.kind(n) !== 1) return n.nodeName;
  const id = $.attr(n, 'id'), src = $.attr(n, 'src');
  if (id) return `${n.nodeName}#${CSS.escape(id)}`;
  if (src !== null && $.name(n) === 'img') return `${n.nodeName}[src=${JSON.stringify(src)}]`;
  const classes = $.attr(n, 'class')?.trim();
  return classes ? n.nodeName + classes.split(/\s+/).map(c => '.' + CSS.escape(c)).join('') : n.nodeName;
};
const wantsInput = () => { if (!timed.first) return true; for (const o of perfObservers) if (o._types.has('event')) return true; return false; };
const releaseShifts = recent => {
  const w = watching, l = w.held;
  w.held = null;
  for (const f of l || []) keepEntry('LayoutShift', recent ? { ...f, hadRecentInput: true, lastInputTime: w.lastInput } : f);
};
K.inputNow = at => { watching.lastInput = at; if (watching.held) releaseShifts(true); };
K.timeEvent = (target, ev, prepare) => {
  const type = ev[EV].type, w = watching;
  inputCounts.set(type, inputCounts.get(type) + 1);
  const rec = { type, start: ev.timeStamp, from: K.now(), to: 0, end: 0, id: 0, cancelable: ev.cancelable, target: null, selector: '', settled: type !== 'pointerdown' };
  rec.id = interactionOf(ev, type, rec);
  K.uiEvent(rec.start);
  if (type === 'keydown' || type === 'pointerdown' || type === 'mousedown') { w.done = true; }
  if (type === 'keydown' || type === 'mousedown' || type === 'click') K.inputNow(rec.start);
  // What moves while a finger is down waits for what that turns out to be.
  if (type === 'pointerdown' && ev.pointerType === 'touch') w.held ||= [];
  else if (type === 'pointerup' && w.held) K.inputNow(rec.start);
  else if (type === 'pointercancel' && w.held) releaseShifts(false);
  timed.open.push(rec);
  try { return dispatch(target, ev, undefined, prepare); }
  finally {
    timed.open.splice(timed.open.indexOf(rec), 1);
    rec.to = K.now();
    if (rec.to - rec.start >= 90 || wantsInput()) {
      rec.target = ev.target && $.isNode(ev.target) ? ev.target : null;
      rec.selector = selectorOf(rec.target);
      timed.waiting.push(rec);
      K.framesToTime = true;
      if (!timed.soon) { timed.soon = true; K.frameSoon(true); }
    }
  }
};
// What a page waits for a person to answer is not counted as its own time.
K.inputHeld = () => { for (const r of timed.open) r.end ||= K.now(); };
K.tellInputs = () => {
  const now = K.now(), left = [];
  timed.soon = false;
  for (const r of timed.waiting) {
    r.end ||= Math.max(now, r.to);
    // A press is told of once it is known what it became.
    if (!r.settled && now - r.end < 1000) { left.push(r); continue; }
    const duration = Math.max(0, Math.round((r.end - r.start) / 8) * 8);
    const fields = { entryType: 'event', name: r.type, startTime: r.start, duration, processingStart: r.from, processingEnd: r.to, cancelable: r.cancelable, target: r.target, targetSelector: r.selector, interactionId: r.id };
    if (duration >= 104) keepEntry('PerformanceEventTiming', fields);
    else if (duration >= 16) K.entry('PerformanceEventTiming', fields, true);
    if (!timed.first && r.id && PRESSING.has(r.type)) { timed.first = true; K.entry('PerformanceEventTiming', { ...fields, entryType: 'first-input' }); }
  }
  timed.waiting = left;
  K.framesToTime = left.length > 0;
};
getters(Performance.prototype, {
  eventCounts() { checkPerformance(this); return eventCountsObject; },
  interactionCount() { checkPerformance(this); return interactions.count; },
});
// What the next press brings is not part of how long the last one took.
let handling = 0;
for (const k of ['mouse', 'key', 'touch']) {
  const handle = K[k];
  K[k] = (...a) => {
    if (!handling && timed.waiting.length) { const now = K.now(); for (const r of timed.waiting) r.end ||= now; }
    handling++;
    try { return handle(...a); } finally { handling--; }
  };
}
