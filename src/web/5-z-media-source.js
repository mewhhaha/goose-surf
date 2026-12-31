// Media sources: what a page puts together itself for an audio or video
// element to play. A source keeps the frames that its buffers were given. The
// element sees a view of them: {ready, live, ended, duration, ranges, runs,
// w, h}, where a run is a series of pictures that one decoder can go through.
const SOURCE_MOST = 16, SOUND_MOST = 12 << 20, VIDEO_MOST = 150 << 20;
const sourceEvent = (o, type) => queueTask(() => fireSimple(o, type));
const plainObject = C => Object.setPrototypeOf(new EventTarget(), C.prototype);

// ------------------------------------------------------------------ time ranges
// Times without what sums of fractions leave over.
const tidyTime = t => Math.round(t * 1e9) / 1e9;
// The times a track has. Small gaps between frames don't count, nor what was
// lost where something new went over a part of it: `near` is where the frame
// joins what is before it. `from` is where all that came with it began.
// They are found group by group. `marks` are where that can go on from when
// only what comes after them has changed.
const trackRanges = t => {
  if (t.ranges) return t.ranges;
  const { frames, marks } = t, first = (a, b) => a.shown - b.shown;
  while (marks.length && marks[marks.length - 1].at > t.dirty) marks.pop();
  const from = marks[marks.length - 1];
  const out = t.found = from ? t.found.slice(0, from.count) : [];
  let last = from ? from.last.slice() : null, longest = from ? from.longest : 0, i = from ? from.at : 0;
  if (last) out.push(last);
  while (i < frames.length) {
    let z = Math.min(i + 64, frames.length);
    while (z < frames.length && !frames[z].key) z++;
    const some = t.video ? frames.slice(i, z).filter(f => !f.hidden).sort(first) : frames.slice(i, z);
    for (const f of some) {
      const end = f.shown + f.length;
      longest = Math.max(longest, f.length);
      if (last && (f.near ?? f.shown) <= last[1] + longest + 1e-6) last[1] = Math.max(last[1], end);
      else { out.push(last = [f.from ?? f.shown, end]); longest = f.length; }
    }
    i = z;
    if (last && i < frames.length) marks.push({ at: i, count: out.length - 1, last: last.slice(), longest });
  }
  t.dirty = Infinity;
  return t.ranges = out.map(r => r.map(tidyTime));
};
const rangesEnd = l => l.length ? l[l.length - 1][1] : 0;
// What several have in common. Once the source has ended, the last range of
// each goes on to where the longest one ends.
const commonRanges = (lists, ended) => {
  if (!lists.length) return [];
  const most = Math.max(...lists.map(rangesEnd));
  let common = [[0, most]];
  for (const list of lists) {
    const out = [];
    for (const [a, b] of common) for (const [i, [c, d]] of list.entries()) {
      const from = Math.max(a, c), to = Math.min(b, ended && i === list.length - 1 ? most : d);
      if (from < to) out.push([from, to]);
    }
    common = out;
  }
  return common;
};
const bufferRanges = b => commonRanges(b.tracks.map(trackRanges), b.source.ready === 'ended');

// ------------------------------------------------------------------ the source
const MEDIA_SOURCE = $.symbol('media source');
const ownSource = (o, C) => { const s = o === null || typeof o !== 'object' ? null : o[MEDIA_SOURCE]; if (!s || !(o instanceof C)) throw new TypeError('Illegal invocation'); return s; };
const refuseState = (what, why) => { throw new DOMException(what + ': ' + why, 'InvalidStateError'); };
const bufferList = C => { const o = plainObject(C); hide(o, MEDIA_SOURCE, { list: [] }); return o; };
const syncList = (o, now, quiet = false) => {
  const s = o[MEDIA_SOURCE], was = s.list;
  s.list = now;
  for (const [i] of now.entries()) if (!Object.hasOwn(o, i)) Object.defineProperty(o, i, { get: () => s.list[i][ITS_OBJECT], enumerable: true, configurable: true });
  for (let i = now.length; i < was.length; i++) delete o[i];
  if (quiet) return;
  for (const b of was) if (!now.includes(b)) sourceEvent(o, 'removesourcebuffer');
  for (const b of now) if (!was.includes(b)) sourceEvent(o, 'addsourcebuffer');
};
const ITS_OBJECT = $.symbol('its object');
const setSourceReady = (m, now) => {
  if (m.ready === now) return;
  m.ready = now;
  sourceEvent(m[ITS_OBJECT], now === 'open' ? 'sourceopen' : now === 'ended' ? 'sourceended' : 'sourceclose');
};
// An element, or the window that has one, came for the source.
const openSource = (m, link) => {
  if (m.ready !== 'closed' || m.link) return false;
  m.link = link;
  setSourceReady(m, 'open');
  return true;
};
const closeSource = m => {
  if (!m.link) return;
  m.link = null;
  m.duration = m.asked = NaN;
  m.live = null;
  // (Chromium tells of it once, however many there were.)
  const empty = o => { syncList(o, [], true); sourceEvent(o, 'removesourcebuffer'); };
  empty(m.active);
  for (const b of m.buffers) dropBuffer(b);
  m.buffers = [];
  empty(m.all);
  setSourceReady(m, 'closed');
};
// What an element attaches to, which can be in another frame.
const nearSource = m => ({ open: link => openSource(m, link), close: () => closeSource(m) });
const dropBuffer = b => {
  if (b.updating) {
    b.run++;
    b.updating = false;
    sourceEvent(b[ITS_OBJECT], 'abort');
    sourceEvent(b[ITS_OBJECT], 'updateend');
  }
  b.source = null;
  b.tracks = [];
};
// The pictures of a track, as runs that a decoder can go through at once. They
// are kept short, so that what is appended changes only the last of them.
const RUN_MOST = 240;
const pictureRuns = t => {
  const { frames } = t, was = t.runs, runs = [];
  let i = 0;
  // Those before what has changed stay as they are.
  for (const r of was) {
    if (r === was[was.length - 1] || r.at + r.frames.length > t.runsDirty) break;
    runs.push(r);
    i = r.at + r.frames.length;
  }
  const kept = runs.length;
  let run = null;
  for (; i < frames.length; i++) {
    const f = frames[i], last = frames[i - 1];
    if (f.key && (!run || f.made !== run.made || run.frames.length >= RUN_MOST || f.decoded - last.decoded > 2 * Math.max(last.length, 0.1))) runs.push(run = { at: i, made: f.made, frames: [], start: Infinity, film: null });
    if (!run) continue;
    run.frames.push(f);
    if (!f.hidden) run.start = Math.min(run.start, f.shown);
  }
  for (let k = kept; k < runs.length; k++) {
    const r = runs[k], old = was.find(o => o.frames[0] === r.frames[0] && o.made === r.made);
    if (old && old.frames.length === r.frames.length && old.frames.every((f, j) => f === r.frames[j])) { old.at = r.at; runs[k] = old; }
  }
  t.runsDirty = Infinity;
  return t.runs = runs;
};
const sourceView = m => {
  const active = m.active[MEDIA_SOURCE].list, pictures = active.flatMap(b => b.tracks).find(t => t.video);
  const runs = !pictures ? [] : pictures.runsDirty < Infinity ? pictureRuns(pictures) : pictures.runs;
  // (Until then the element knows only a duration that a page set. What it
  // knows stays when buffers come or go.)
  const ready = m.buffers.length > 0 && m.buffers.every(b => b.tracks.length > 0);
  if (ready) m.asked = m.duration;
  return {
    ready, live: m.live, ended: m.ready === 'ended', duration: m.asked,
    ranges: commonRanges(active.map(bufferRanges), m.ready === 'ended'), runs, w: pictures?.made?.w || 0, h: pictures?.made?.h || 0, pictures: !!pictures,
  };
};
const tellElement = m => { if (m.link) m.link.show(sourceView(m)); };
const setDuration = (m, v) => {
  if (m.duration === v || v !== v && m.duration !== m.duration) return;
  const tracks = m.buffers.flatMap(b => b.tracks);
  if (tracks.some(t => t.frames.some(f => f.shown > v))) refuseState("Failed to set the 'duration' property on 'MediaSource'", 'Setting duration below highest presentation timestamp of any buffered coded frames is disallowed. Instead, first do asynchronous remove(newDuration, oldDuration) on all sourceBuffers, where newDuration < oldDuration.');
  v = Math.max(v, ...tracks.map(t => rangesEnd(trackRanges(t))));
  if (m.duration === v) return;
  m.duration = m.asked = v;
  tellElement(m);
};
const endSource = (m, error) => {
  setSourceReady(m, 'ended');
  if (error) { m.link?.fail(error); return; }
  m.duration = Math.max(0, ...m.buffers.flatMap(b => b.tracks).map(t => rangesEnd(trackRanges(t)))) || m.duration;
  tellElement(m);
};
const reopen = m => { if (m.ready === 'ended') { setSourceReady(m, 'open'); tellElement(m); } };

class MediaSource extends EventTarget {
  constructor() {
    super();
    const all = bufferList(SourceBufferList), active = bufferList(SourceBufferList);
    const m = hide(this, MEDIA_SOURCE, { ready: 'closed', duration: NaN, asked: NaN, live: null, link: null, buffers: [], all, active, handle: null });
    hide(m, ITS_OBJECT, this);
  }
  get sourceBuffers() { return ownSource(this, MediaSource).all; }
  get activeSourceBuffers() { return ownSource(this, MediaSource).active; }
  get duration() { return ownSource(this, MediaSource).duration; }
  set duration(v) {
    const m = ownSource(this, MediaSource), what = "Failed to set the 'duration' property on 'MediaSource'";
    v = Number(v);
    if (!(v >= 0)) throw new TypeError(`${what}: The duration ${v !== v ? 'is not a number' : `provided (${v}) is less than the minimum bound (0)`}.`);
    if (m.ready !== 'open') refuseState(what, "The MediaSource's readyState is not 'open'.");
    if (m.buffers.some(b => b.updating)) refuseState(what, "The 'updating' attribute is true on one or more of this MediaSource's SourceBuffers.");
    setDuration(m, v);
  }
  get readyState() { return ownSource(this, MediaSource).ready; }
  addSourceBuffer(type) {
    const m = ownSource(this, MediaSource), what = "Failed to execute 'addSourceBuffer' on 'MediaSource'";
    need(1, arguments, "'addSourceBuffer' on 'MediaSource'");
    type = str(type);
    if (!type) throw new TypeError(what + ': The type provided is empty');
    const kind = streamType(type);
    if (!kind) throw new DOMException(`${what}: The type provided ('${type}') is unsupported.`, 'NotSupportedError');
    if (m.ready !== 'open') refuseState(what, "The MediaSource's readyState is not 'open'.");
    if (m.buffers.length >= SOURCE_MOST) fail('QuotaExceededError', what + ': This MediaSource has reached the limit of SourceBuffer objects it can handle. No additional SourceBuffer objects may be added.');
    const o = plainObject(SourceBuffer);
    const b = hide(o, MEDIA_SOURCE, {
      source: m, kind, reader: kind.reader(), bytes: 0, tracks: [], begun: false, updating: false, removing: false, run: 0, mode: kind.generates ? 'sequence' : 'segments', offset: 0,
      from: 0, to: Infinity, groupStart: null, groupEnd: 0, groupFrom: null,
    });
    hide(b, ITS_OBJECT, o);
    // (The mode starts a new group only when a page sets it.)
    m.buffers.push(b);
    syncList(m.all, [...m.buffers]);
    return o;
  }
  removeSourceBuffer(buffer) {
    const m = ownSource(this, MediaSource);
    need(1, arguments, "'removeSourceBuffer' on 'MediaSource'");
    if (!(buffer instanceof SourceBuffer)) throw new TypeError("Failed to execute 'removeSourceBuffer' on 'MediaSource': parameter 1 is not of type 'SourceBuffer'.");
    const b = ownSource(buffer, SourceBuffer);
    if (!m.buffers.includes(b)) throw new DOMException("Failed to execute 'removeSourceBuffer' on 'MediaSource': The SourceBuffer provided is not contained in this MediaSource.", 'NotFoundError');
    m.buffers = m.buffers.filter(x => x !== b);
    dropBuffer(b);
    syncList(m.active, m.active[MEDIA_SOURCE].list.filter(x => x !== b));
    syncList(m.all, [...m.buffers]);
    tellElement(m);
  }
  endOfStream(error = undefined) {
    const m = ownSource(this, MediaSource), what = "Failed to execute 'endOfStream' on 'MediaSource'";
    if (error !== undefined) {
      error = str(error);
      if (error !== 'network' && error !== 'decode') throw new TypeError(`${what}: The provided value '${error}' is not a valid enum value of type EndOfStreamError.`);
    }
    if (m.ready !== 'open') refuseState(what, "The MediaSource's readyState is not 'open'.");
    if (m.buffers.some(b => b.updating)) refuseState(what, "The 'updating' attribute is true on one or more of this MediaSource's SourceBuffers.");
    endSource(m, error);
  }
  setLiveSeekableRange(start, end) {
    const m = ownSource(this, MediaSource), what = "Failed to execute 'setLiveSeekableRange' on 'MediaSource'";
    need(2, arguments, "'setLiveSeekableRange' on 'MediaSource'");
    start = asDouble(start, what);
    end = asDouble(end, what);
    if (m.ready !== 'open') refuseState(what, "The MediaSource's readyState is not 'open'.");
    if (start < 0 || start > end) throw new TypeError(`${what}: The start value provided (${start}) is outside the range [0, ${end}].`);
    m.live = [start, end];
    tellElement(m);
  }
  clearLiveSeekableRange() {
    const m = ownSource(this, MediaSource);
    if (m.ready !== 'open') refuseState("Failed to execute 'clearLiveSeekableRange' on 'MediaSource'", "The MediaSource's readyState is not 'open'.");
    m.live = null;
    tellElement(m);
  }
  static get canConstructInDedicatedWorker() { return true; }
  static isTypeSupported(type) { need(1, arguments, "'isTypeSupported' on 'MediaSource'"); return !!streamType(str(type)); }
}
tag(MediaSource, 'MediaSource');
onHandlers(MediaSource.prototype, ['sourceopen', 'sourceended', 'sourceclose']);
for (const k of ['canConstructInDedicatedWorker', 'isTypeSupported']) Object.defineProperty(MediaSource, k, { enumerable: true });

class SourceBufferList extends EventTarget {
  constructor() { illegal(); }
  get length() { return ownSource(this, SourceBufferList).list.length; }
}
tag(SourceBufferList, 'SourceBufferList');
onHandlers(SourceBufferList.prototype, ['addsourcebuffer', 'removesourcebuffer']);
Object.defineProperty(SourceBufferList.prototype, Symbol.iterator, { value: Array.prototype[Symbol.iterator], writable: true, configurable: true });

// ------------------------------------------------------------------ a buffer
// What has to hold before a page may change it.
const steady = (b, what, within = '') => {
  if (!b.source) refuseState(what, 'This SourceBuffer has been removed from the parent media source.');
  if (b.updating) refuseState(what, "This SourceBuffer is still processing an 'appendBuffer' or 'remove' operation.");
  if (within) {
    reopen(b.source);
    if (b.reader.inside) refuseState(what, `The ${within} may not be set while the SourceBuffer's append state is 'PARSING_MEDIA_SEGMENT'.`);
  }
};
// Something that takes a while: `work` runs in a task, unless it was aborted.
const updateBuffer = (b, work) => {
  const run = ++b.run, o = b[ITS_OBJECT];
  b.updating = true;
  sourceEvent(o, 'updatestart');
  queueTask(() => {
    if (b.run !== run) return;
    const good = work();
    b.updating = b.removing = false;
    sourceEvent(o, good ? 'update' : 'error');
    sourceEvent(o, 'updateend');
    if (!good) endSource(b.source, 'decode');
  });
};
const framesChanged = (t, i) => {
  t.ranges = null;
  t.dirty = Math.min(t.dirty, i);
  t.runsDirty = Math.min(t.runsDirty, i);
};
// Frames are kept as they are decoded, each picture that others need before
// those, and such groups by when they are shown. So the times of decoding only
// go up but for `late`, the longest that a picture waits to be shown.
const byDecoded = (t, time) => {
  let a = 0, z = t.frames.length;
  while (a < z) { const mid = a + z >> 1; if (t.frames[mid].decoded < time) a = mid + 1; else z = mid; }
  return a;
};
// Takes out the frames that are shown in a span, and those after them that
// can't be decoded any more.
const takeOut = (b, t, from, to, over = false) => {
  const { frames } = t;
  let gone = false, lost = 0, before = 0, first = -1, i = byDecoded(t, from - 2 * t.late), kept = i;
  for (; i < frames.length; i++) {
    const f = frames[i];
    if (f.key) { if (gone && over && lost >= f.shown - f.length) f.near = Math.min(f.near ?? f.shown, to); gone = false; lost = 0; if (f.decoded >= to + 2 * t.late) break; }
    if (gone || f.shown >= from && f.shown < to) {
      gone = t.video;
      lost = Math.max(lost, f.shown + f.length);
      b.bytes -= f.size;
      if (i < t.next) before++;
      if (first < 0) first = i;
    } else frames[kept++] = f;
  }
  if (kept === i) return;
  frames.splice(kept, i - kept);
  t.next -= before;
  framesChanged(t, first);
};
const trackOf = (b, t) => b.tracks.find(x => x.of === t);
// The start of a stream says which tracks there are.
const beginStream = (b, { tracks, duration }) => {
  const m = b.source, { codecs } = b.kind;
  if (codecs && tracks.some(t => !codecs.includes(t.codec === 'avc3' ? 'avc1' : t.codec))) streamError();
  if (b.begun) {
    // Later ones have the same kinds of tracks.
    const count = (l, v) => l.filter(t => t.video === v).length;
    if (count(tracks, true) !== count(b.tracks, true) || count(tracks, false) !== count(b.tracks, false)) streamError();
    const left = [...b.tracks];
    for (const t of tracks) {
      const i = Math.max(0, left.findIndex(x => x.video === t.video && (x.id === t.id || count(tracks, t.video) === 1))), x = left.splice(i, 1)[0];
      x.of = t;
      x.id = t.id;
      x.made = sameMade(x.made, t.made);
      x.needKey = true;
    }
  } else {
    b.begun = true;
    b.tracks = tracks.map(t => ({ of: t, id: t.id, video: t.video, made: t.made, frames: [], needKey: true, last: null, end: null, next: 0, late: 0, ranges: null, found: [], marks: [], dirty: 0, runs: [], runsDirty: 0 }));
  }
  if (m.duration !== m.duration) m.duration = tidyTime(duration);
  if (!m.active[MEDIA_SOURCE].list.includes(b)) syncList(m.active, m.buffers.filter(x => x === b || m.active[MEDIA_SOURCE].list.includes(x)));
};
// Two starts that say the same make one run of pictures.
const sameMade = (a, b) => a && b && a.codec === b.codec && a.w === b.w && a.h === b.h && a.prefix === b.prefix && a.headers.length === b.headers.length &&
  a.headers.every((h, i) => h.length === b.headers[i].length && h.every((v, k) => v === b.headers[i][k])) ? a : b;
const newGroup = b => {
  b.groupFrom = null;
  for (const t of b.tracks) { t.last = t.end = null; t.length = 0; t.needKey = true; }
};
const addFrame = (b, f, first) => {
  const t = trackOf(b, f.track) || streamError();
  let { shown, decoded, length } = f;
  if (b.kind.generates) shown = decoded = 0;
  for (;;) {
    if (b.mode === 'sequence' && b.groupStart !== null) {
      b.offset = b.groupStart - (b.kind.generates ? 0 : first());
      b.groupEnd = b.groupStart;
      b.groupStart = null;
      for (const x of b.tracks) x.needKey = true;
    }
    const at = decoded + b.offset;
    if (t.last === null || at >= t.last - 1e-9 && at - t.last <= 2 * t.length + 1e-9) break;
    // A jump begins a new group.
    if (b.mode === 'segments') b.groupEnd = shown + b.offset;
    else b.groupStart = b.groupEnd;
    newGroup(b);
  }
  shown = tidyTime(shown + b.offset);
  decoded = tidyTime(decoded + b.offset);
  let end = tidyTime(shown + length);
  if (b.kind.generates) b.offset = end;
  const drop = () => { t.needKey = true; };
  if (!t.video) {
    // Sound is cut at the window's edges.
    if (shown < b.from && end > b.from) shown = decoded = b.from;
    if (end > b.to && shown < b.to) end = b.to;
    length = end - shown;
  }
  if (shown < b.from - 1e-7 || end > b.to + 1e-6) { drop(); return; }
  if (t.needKey) { if (!f.key) return; t.needKey = false; }
  t.late = Math.max(t.late, Math.abs(shown - decoded));
  if (t.last === null && !t.video) {
    // What was there ends where this begins.
    const i = byDecoded(t, shown) - 1, was = t.frames[i];
    if (was && was.shown + was.length > shown) { t.frames[i] = { ...was, length: shown - was.shown }; framesChanged(t, i); }
  }
  const inside = t.end === null && trackRanges(t).some(([a, z]) => shown > a && shown <= z + 1e-6);
  if (t.end === null) takeOut(b, t, shown, end, true);
  else if (t.end <= shown + 1e-9) takeOut(b, t, t.end, end, true);
  const one = { shown, decoded, length, key: f.key, size: f.size, hidden: !!f.hidden, data: f.data, made: t.made };
  let i = t.next;
  if (t.end === null) {
    i = byDecoded(t, shown - 2 * t.late);
    while (i < t.frames.length && !(t.frames[i].key && t.frames[i].shown > shown)) i++;
    if (b.groupFrom === null) b.groupFrom = shown;
    if (b.groupFrom < shown) one.from = one.near = b.groupFrom;
    if (inside) {
      // (Chromium lets it follow what is less than three frames before.)
      one.near = Math.min(one.near ?? shown, shown - 2 * Math.max(length, t.frames[i - 1]?.length || 0) + 1e-5);
    }
  }
  if (i === t.frames.length) t.frames.push(one); else t.frames.splice(i, 0, one);
  t.next = i + 1;
  b.bytes += f.size;
  t.last = decoded;
  t.length = length;
  t.end = Math.max(t.end ?? end, end);
  b.groupEnd = Math.max(b.groupEnd, end);
  framesChanged(t, i);
};
const appendTo = (b, bytes) => {
  const m = b.source, out = [];
  let good = true;
  try { b.reader.read(bytes, out); } catch { good = false; }
  // The tracks of one append are gone through side by side.
  if (b.tracks.length > 1 || out.some(f => f.tracks?.length > 1)) {
    let part = 0;
    for (const f of out) f.part = f.tracks ? (part += 2) : part + 1;
    out.sort((x, y) => x.part - y.part || x.decoded - y.decoded);
  }
  try {
    for (const [i, f] of out.entries()) {
      if (f.tracks) { beginStream(b, f); continue; }
      // In a sequence the earliest frame goes where the last group ended.
      addFrame(b, f, () => { let low = f.shown; for (let k = i + 1; k < out.length && !out[k].tracks && out[k].shown > f.shown - 5; k++) low = Math.min(low, out[k].shown); return low; });
    }
  } catch { good = false; }
  if (!good) resetReader(b);
  if (b.tracks.length && b.groupEnd > m.duration && b.tracks.some(t => t.frames.length)) m.duration = Math.max(m.duration, ...b.tracks.map(t => rangesEnd(trackRanges(t))));
  tellElement(m);
  return good;
};
const resetReader = b => {
  b.reader.reset();
  newGroup(b);
  if (b.mode === 'sequence') b.groupStart = b.groupEnd;
};
// Room for more: what was played long ago goes first.
const makeRoom = (b, more) => {
  const most = b.tracks.some(t => t.video) || !b.begun && b.kind.codecs?.some(c => /^(?:avc1|vp[89]|av01)$/.test(c)) ? VIDEO_MOST : SOUND_MOST;
  // Partial segments remain in the reader until the next append or reset.
  more += b.reader.pending;
  if (b.bytes + more <= most) return true;
  const now = b.source.link?.time() ?? 0;
  for (const t of b.tracks) {
    const past = t.frames.findLast(f => f.key && f.shown <= now - 1);
    if (past) takeOut(b, t, -Infinity, past.shown);
  }
  tellElement(b.source);
  return b.bytes + more <= most;
};
const APPEND_MODES = ['segments', 'sequence'];
class SourceBuffer extends EventTarget {
  constructor() { illegal(); }
  get mode() { return ownSource(this, SourceBuffer).mode; }
  set mode(v) {
    const b = ownSource(this, SourceBuffer), what = "Failed to set the 'mode' property on 'SourceBuffer'";
    v = str(v);
    if (!APPEND_MODES.includes(v)) return;
    steady(b, what);
    if (b.kind.generates && v === 'segments') throw new TypeError(what + ": The mode value provided (segments) is invalid for a byte stream format that uses generated timestamps.");
    steady(b, what, 'mode');
    if (v === 'sequence') b.groupStart = b.groupEnd;
    b.mode = v;
  }
  get updating() { return ownSource(this, SourceBuffer).updating; }
  get buffered() {
    const b = ownSource(this, SourceBuffer);
    if (!b.source) refuseState("Failed to read the 'buffered' property from 'SourceBuffer'", 'This SourceBuffer has been removed from the parent media source.');
    return timeRanges(bufferRanges(b));
  }
  get timestampOffset() { return ownSource(this, SourceBuffer).offset; }
  set timestampOffset(v) {
    const b = ownSource(this, SourceBuffer), what = "Failed to set the 'timestampOffset' property on 'SourceBuffer'";
    v = asDouble(v, what);
    steady(b, what, 'timestamp offset');
    b.offset = v;
    if (b.mode === 'sequence') b.groupStart = v;
  }
  get appendWindowStart() { return ownSource(this, SourceBuffer).from; }
  set appendWindowStart(v) {
    const b = ownSource(this, SourceBuffer), what = "Failed to set the 'appendWindowStart' property on 'SourceBuffer'";
    v = asDouble(v, what);
    steady(b, what);
    if (v < 0 || v >= b.to) throw new TypeError(`${what}: The value provided (${v}) is outside the range (0, ${b.to}].`);
    b.from = v;
  }
  get appendWindowEnd() { return ownSource(this, SourceBuffer).to; }
  set appendWindowEnd(v) {
    const b = ownSource(this, SourceBuffer), what = "Failed to set the 'appendWindowEnd' property on 'SourceBuffer'";
    v = Number(v);
    steady(b, what);
    if (!(v > b.from)) throw new TypeError(`${what}: The value provided ${v !== v ? 'is not a number' : `(${v}) is less than or equal to the minimum bound (${b.from})`}.`);
    b.to = v;
  }
  abort() {
    const b = ownSource(this, SourceBuffer), what = "Failed to execute 'abort' on 'SourceBuffer'", m = b.source;
    if (!m) refuseState(what, 'This SourceBuffer has been removed from the parent media source.');
    if (m.ready !== 'open') refuseState(what, "The parent media source's readyState is not 'open'.");
    if (b.removing) refuseState(what, "Aborting asynchronous remove() operation is disallowed.");
    if (b.updating) {
      b.run++;
      b.updating = false;
      sourceEvent(this, 'abort');
      sourceEvent(this, 'updateend');
    }
    resetReader(b);
    b.from = 0;
    b.to = Infinity;
  }
  appendBuffer(data) {
    const b = ownSource(this, SourceBuffer), what = "Failed to execute 'appendBuffer' on 'SourceBuffer'";
    need(1, arguments, "'appendBuffer' on 'SourceBuffer'");
    const buffer = ArrayBuffer.isView(data) ? data.buffer : data;
    if (!isBuffer(buffer)) throw new TypeError(`${what}: Overload resolution failed.`);
    if ($.bufferInfo(buffer, 1) || $.bufferInfo(buffer, 2) >= 0) throw new TypeError(what + ': The provided value must not be shared or resizable.');
    steady(b, what);
    if (b.source.link?.broken()) refuseState(what, 'The HTMLMediaElement.error attribute is not null.');
    reopen(b.source);
    const size = data.byteLength;
    if (!makeRoom(b, size)) fail('QuotaExceededError', what + ': The SourceBuffer is full, and cannot free space to append additional buffers.');
    // (Its own copy. The page can go on changing its data.)
    const bytes = size ? new Uint8Array(buffer, ArrayBuffer.isView(data) ? data.byteOffset : 0, size).slice() : new Uint8Array(0);
    updateBuffer(b, () => appendTo(b, bytes));
  }
  changeType(type) {
    const b = ownSource(this, SourceBuffer), what = "Failed to execute 'changeType' on 'SourceBuffer'";
    need(1, arguments, "'changeType' on 'SourceBuffer'");
    type = str(type);
    if (!type) throw new TypeError(what + ': The type provided is empty');
    steady(b, what);
    const kind = streamType(type);
    if (!kind) throw new DOMException(`${what}: Changing to the type provided ('${type}') is not supported.`, 'NotSupportedError');
    reopen(b.source);
    resetReader(b);
    b.kind = kind;
    b.reader = kind.reader();
    if (kind.generates && b.mode !== 'sequence') { b.mode = 'sequence'; b.groupStart = b.groupEnd; }
  }
  remove(start, end) {
    const b = ownSource(this, SourceBuffer), what = "Failed to execute 'remove' on 'SourceBuffer'";
    need(2, arguments, "'remove' on 'SourceBuffer'");
    start = asDouble(start, what);
    end = Number(end);
    steady(b, what);
    const m = b.source;
    if (!(start >= 0 && start <= m.duration)) throw new TypeError(`${what}: The start provided (${start}) is outside the range (0, ${m.duration || 0}).`);
    if (!(end > start)) throw new TypeError(`${what}: The end value provided (${end}) must be greater than the start value provided (${start}).`);
    reopen(m);
    b.removing = true;
    updateBuffer(b, () => {
      for (const t of b.tracks) {
        // It goes on to where decoding can begin again.
        const next = t.frames.find(f => f.key && f.shown >= end);
        takeOut(b, t, start, next ? next.shown : Infinity);
      }
      tellElement(m);
      return true;
    });
  }
}
tag(SourceBuffer, 'SourceBuffer');
onHandlers(SourceBuffer.prototype, ['updatestart', 'update', 'updateend', 'error', 'abort']);
expose('MediaSource', MediaSource);
expose('SourceBuffer', SourceBuffer);
expose('SourceBufferList', SourceBufferList);
