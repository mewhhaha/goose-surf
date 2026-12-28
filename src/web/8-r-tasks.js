// ------------------------------------------------- tasks and frames that take long
// https://w3c.github.io/longtasks/ https://w3c.github.io/long-animation-frames/
const LONG = 50, LONG_KEPT = 200;
const PerformanceLongTaskTiming = timingClass('PerformanceLongTaskTiming', ['startTime', 'duration', 'name', 'entryType', 'attribution']);
const TaskAttributionTiming = timingClass('TaskAttributionTiming', ['startTime', 'duration', 'name', 'entryType', 'containerType', 'containerSrc', 'containerId', 'containerName']);
const PerformanceLongAnimationFrameTiming = timingClass('PerformanceLongAnimationFrameTiming', ['startTime', 'duration', 'name', 'entryType', 'renderStart', 'styleAndLayoutStart', 'styleDuration', 'layoutDuration', 'blockingDuration', 'firstUIEventTimestamp', 'scripts', ...paintFields]);
const PerformanceScriptTiming = timingClass('PerformanceScriptTiming', ['startTime', 'duration', 'name', 'entryType', 'invokerType', 'invoker', 'executionStart', 'sourceURL', 'sourceFunctionName', 'sourceCharPosition', 'sourceLine', 'sourceColumn', 'pauseDuration', 'forcedStyleAndLayoutDuration', 'forcedStyleDuration', 'forcedLayoutDuration', 'windowAttribution']);
Object.defineProperty(PerformanceScriptTiming.prototype, 'window', Object.getOwnPropertyDescriptor({ get window() { if (!(this instanceof PerformanceScriptTiming)) throw new TypeError('Illegal invocation'); const k = this[PERF][KEEPER]; return k.left ? null : k.global(); } }, 'window'));
Object.defineProperty(PerformanceScriptTiming.prototype, 'window', { enumerable: true });
K.global = () => G;
Object.assign(K.paintBuffers, { longtask: [] });
// What the frame to come has cost so far. `forced` is what scripts made styles
// and layout take after the frame asked for its own.
const work = { from: 0, tasks: [], scripts: [], ui: 0, renderAt: 0, layoutAt: 0, spent: null, forced: [0, 0], drewAt: 0, pauses: [], kept: 0 };
// Is a script of this page running? All frames of a page share it.
const openScript = () => (K.scriptRun ??= embedder ? embedder.scriptRunning() : { on: false, seen: -1 });
K.scriptRunning = openScript;
// Milliseconds that styles and layout took.
const spent = (when = 0) => { const n = $.spent(when), low = n % 67108864; return [(n - low) / 671088640, low / 10]; };
// The document that all the frames of a page are drawn with.
const pageHolder = k => { while (k.holder) k = k.holder; return k; };
K.holder = localPopup ? null : embedder;
K.taskTold = (from, name, duration, startTime) => {
  const el = from.holder ? from.holder.holdingElement(from) : null;
  const attribution = madeEntry(TaskAttributionTiming, { name: 'unknown', entryType: 'taskattribution', startTime: 0, duration: 0, containerType: el ? $.name(el) : 'window',
    containerSrc: el && $.attr(el, $.name(el) === 'object' ? 'data' : 'src') || '', containerId: el && $.attr(el, 'id') || '', containerName: el && $.attr(el, 'name') || '' });
  const e = K.entry('PerformanceLongTaskTiming', { name, entryType: 'longtask', startTime, duration, attribution: Object.freeze([attribution]) }, true);
  if (K.paintBuffers.longtask.length < LONG_KEPT) K.paintBuffers.longtask.push(e);
};
// The element here that keeper k is in, however deep.
K.holdingElement = k => { for (const f of frames.values()) { const inner = f[INNER]; if (inner && (inner === k || inner.holdingElement(k))) return f.el; } return null; };
K.eachKeeper = tell => { tell(K); for (const f of frames.values()) { const inner = f[INNER]; if (inner && !inner.left && inner.eachKeeper) inner.eachKeeper(tell); } };
const isIn = (k, outer) => { for (let h = k.holder; h; h = h.holder) if (h === outer) return true; return false; };
const relation = (k, here) => (k.left ? 'other' : k === here ? 'self' : isIn(k, here) ? 'descendant' : isIn(here, k) ? 'ancestor' : pageHolder(k) === pageHolder(here) ? 'same-page' : 'other');
const longFrame = (frame, end) => {
  const duration = end - frame.from, longest = Math.max(0, ...frame.tasks), drawn = frame.renderAt ? end - frame.renderAt : 0;
  if (duration < LONG) return;
  let blocking = 0, added = false;
  for (const d of frame.tasks) { const more = !added && d === longest ? (added = true, drawn) : 0; blocking += Math.max(0, d + more - LONG); }
  if (!added) blocking = Math.max(0, drawn - LONG);
  const scripts = Object.freeze(frame.scripts.map(s => madeEntry(PerformanceScriptTiming, { ...s, windowAttribution: relation(s[KEEPER], K) })));
  const painted = frame.renderAt ? frame.from + duration : 0;
  const hidden = work.kept >= LONG_KEPT;
  if (!hidden) work.kept++;
  K.entry('PerformanceLongAnimationFrameTiming', { name: 'long-animation-frame', entryType: 'long-animation-frame', startTime: frame.from, duration, renderStart: frame.renderAt, styleAndLayoutStart: frame.layoutAt,
    styleDuration: frame.style, layoutDuration: frame.layout, blockingDuration: blocking, firstUIEventTimestamp: frame.ui, scripts, paintTime: painted, presentationTime: painted ? painted + 0.1 : 0 }, hidden);
};
K.longFrame = longFrame;
const startAgain = () => { const w = work; w.tasks = []; w.scripts = []; w.pauses = []; w.from = w.ui = w.renderAt = w.layoutAt = 0; w.spent = null; };
const frameDone = end => {
  const w = work, frame = { from: w.from, tasks: w.tasks, scripts: w.scripts, ui: w.ui, renderAt: w.renderAt, layoutAt: w.layoutAt, style: 0, layout: 0 };
  if (w.spent) { const now = spent(); frame.style = Math.max(0, now[0] - w.spent[0] - w.forced[0]); frame.layout = Math.max(0, now[1] - w.spent[1] - w.forced[1]); }
  startAgain();
  if (end - frame.from < LONG) return;
  // One that was drawn is told to the page around all of its frames.
  const to = frame.renderAt ? pageHolder(K) : K, shift = to === K ? 0 : K.origin - to.origin;
  if (shift) { frame.from += shift; end += shift; frame.renderAt += shift; if (frame.layoutAt) frame.layoutAt += shift; frame.scripts = frame.scripts.map(s => ({ ...s, startTime: s.startTime + shift, executionStart: s.executionStart + shift })); }
  (to.longFrame || longFrame)(frame, end);
};
// A task of this document took so many milliseconds.
K.taskOver = took => {
  if (!G.document) return;
  const end = K.now(), w = work;
  let from = Math.max(0, end - took);
  if (took >= LONG) {
    const duration = Math.round(took);
    pageHolder(K).eachKeeper?.(k => {
      const as = relation(K, k);
      if (k.taskTold) k.taskTold(K, as === 'self' ? 'self' : as === 'descendant' || as === 'ancestor' ? 'same-origin-' + as : 'same-origin', duration, from + K.origin - k.origin);
    });
  }
  // Drawing is told when it ends, and its timer comes to an end after that.
  if (from < w.drewAt) { from = w.drewAt; took = end - from; if (took < 0.5) return; }
  w.from ||= from;
  w.tasks.push(took);
  if (K.rafOn || K.frameComing()) return;
  // Where nothing changed since the last look, there is nothing to draw.
  const r = openScript(), version = $.renderVersion(2);
  if (version === r.seen) { frameDone(end); return; }
  r.seen = version;
  if (end - w.from >= LONG) K.frameSoon();
  else startAgain();
};
// Drawing starts, lays out and ends.
K.renderBegins = () => { const w = work; w.renderAt = K.now(); w.from ||= w.renderAt; w.spent = null; };
K.layoutBegins = () => { const w = work; if (w.renderAt) { w.layoutAt = K.now(); w.spent = spent(); w.forced = [0, 0]; } };
K.renderEnds = () => { const w = work; w.drewAt = K.now(); openScript().seen = $.renderVersion(2); frameDone(w.drewAt); };
const scriptOver = (invokerType, invoker, made, startTime, before) => {
  const w = work, now = K.now(), duration = now - startTime;
  if (duration < 5 && !w.spent) return;
  const after = spent(), style = after[0] - before[0], layout = after[1] - before[1];
  w.forced[0] += style; w.forced[1] += layout;
  if (duration < 5) return;
  const at = typeof made === 'function' ? $.madeAt(made) : made;
  if (typeof made === 'function' && !at) return; // the browser's own
  const secret = !at || mutedURLs.has(at[2]);
  w.scripts = w.scripts.filter(s => s.startTime < startTime);
  w.scripts.push({ name: 'script', entryType: 'script', startTime, duration, executionStart: startTime, invokerType, invoker, sourceURL: secret ? '' : at[2], sourceFunctionName: secret ? '' : at[1], sourceCharPosition: secret ? -1 : at[3],
    sourceLine: secret ? -1 : at[4], sourceColumn: secret ? -1 : at[5], pauseDuration: w.pauses.reduce((n, [at, took]) => (at >= startTime ? n + took : n), 0), forcedStyleAndLayoutDuration: style + layout, forcedStyleDuration: style, forcedLayoutDuration: layout, [KEEPER]: at?.[0] || K });
};
// What a page gave runs from here on, if it isn't inside another script: which
// one it is counts for the frame it is in. Called for each event, so it is short.
K.scriptBegins = () => {
  const r = openScript();
  if (r.on || !(r.page ??= !!G.document)) return false;
  r.on = true;
  $.spent(2);
  return true;
};
// For a listener, `invoker` is what it listens to.
K.scriptEnds = (invokerType, invoker, made, type) => {
  openScript().on = false;
  const took = $.spent(3) / 10;
  if (took < 5 && !work.spent) return;
  scriptOver(invokerType, type === undefined ? invoker : `${invokerOf(invoker)}.on${type}`, type === undefined || typeof made === 'function' ? made : made?.handleEvent, K.now() - took, spent(4));
};
K.scriptTimed = (invokerType, invoker, made, run) => {
  if (!K.scriptBegins()) return run();
  try { return run(); }
  finally {
    if (invoker !== 'MutationCallback') $.checkpoint();
    K.scriptEnds(invokerType, invoker, made);
  }
};
// A timer took long. The time is negative for one that comes again.
K.timerOver = (took, handler) => {
  if (!G.document) return;
  scriptOver('user-callback', (took < 0 ? 'TimerHandler:setInterval' : 'TimerHandler:setTimeout'), handler, K.now() - Math.abs(took), spent(1));
};
// A promise's job took long, outside of any script.
K.jobOver = (took, rejected) => {
  if (!G.document || openScript().on) return;
  scriptOver(rejected ? 'reject-promise' : 'resolve-promise', rejected ? 'Promise.catch' : 'Promise.then', null, K.now() - took, spent());
};
K.paused = took => { work.pauses.push([K.now() - took, took]); };
K.uiEvent = at => { work.ui ||= at; };
const invokerOf = t => {
  if (t === G) return 'Window';
  if (!$.isNode(t)) return t.constructor?.name || 'EventTarget';
  if ($.kind(t) !== 1) return t.nodeName;
  const id = $.attr(t, 'id'), src = $.attr(t, 'src');
  return t.nodeName + (id ? '#' + id : src ? `[src=${JSON.stringify(src)}]` : '');
};
