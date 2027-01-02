// Text tracks of media elements, and their cues.
const TRACK = $.symbol('text track');
const indexed = (cls, list) => {
  const o = cls === TextTrackList ? Reflect.construct(EventTarget, [], cls) : Object.create(cls.prototype);
  hide(o, TRACK, list);
  // The indexed proxy reads hidden slots from its target. Install the
  // listener map there before EventTarget methods run on the public proxy.
  if (cls === TextTrackList) hide(o, LIST, new Map());
  const place = (t, k) => typeof k === 'string' && /^\d+$/.test(k) && k in t[TRACK];
  const proxy = new Proxy(o, {
    getOwnPropertyDescriptor: (t, k) => place(t, k) ? { value: t[TRACK][k], writable: false, enumerable: true, configurable: true } : Reflect.getOwnPropertyDescriptor(t, k),
    ownKeys: t => [...t[TRACK].keys()].map(String).concat(Reflect.ownKeys(t)),
    get: (t, k) => (typeof k === 'string' && /^\d+$/.test(k) ? t[TRACK][k] : Reflect.get(t, k, o)),
    has: (t, k) => (typeof k === 'string' && /^\d+$/.test(k) ? k in t[TRACK] : k in t),
    set: (t, k, v) => (typeof k === 'string' && /^\d+$/.test(k) ? false : Reflect.set(t, k, v, t)),
  });
  weakSet(treeState.liveBrands, o, cls.name);
  weakSet(treeState.liveBrands, proxy, cls.name);
  return proxy;
};
const trackListOf = (t, name) => {
  if (weakGet(treeState.liveBrands, t) !== name) throw new TypeError('Illegal invocation');
  return t[TRACK];
};
class TextTrackList extends EventTarget {
  constructor() { illegal(); }
  get length() { return trackListOf(this, 'TextTrackList').length; }
  getTrackById(id) { const l = trackListOf(this, 'TextTrackList'); need(1, arguments, "'getTrackById' on 'TextTrackList'"); id = str(id); return l.find(x => x.id === id) || null; }
}
TextTrackList.prototype[Symbol.iterator] = Array.prototype.values;
tag(TextTrackList, 'TextTrackList');
onHandlers(TextTrackList.prototype, ['addtrack', 'change', 'removetrack']);
class TextTrackCueList {
  constructor() { illegal(); }
  get length() { return trackListOf(this, 'TextTrackCueList').length; }
  getCueById(id) { const l = trackListOf(this, 'TextTrackCueList'); need(1, arguments, "'getCueById' on 'TextTrackCueList'"); id = str(id); return (id && l.find(x => x.id === id)) || null; }
}
TextTrackCueList.prototype[Symbol.iterator] = Array.prototype.values;
tag(TextTrackCueList, 'TextTrackCueList');
class TextTrackCue extends EventTarget {
  constructor() { if (new.target === TextTrackCue) illegal(); super(); }
  get track() { return this[TRACK].track; }
  get id() { return this[TRACK].id; } set id(v) { this[TRACK].id = str(v); }
  get startTime() { return this[TRACK].start; } set startTime(v) { this[TRACK].start = asDouble(v, 'TextTrackCue'); cueMoved(this); }
  get endTime() { return this[TRACK].end; } set endTime(v) { v = Number(v); if (Number.isNaN(v) || v === -Infinity) throw new TypeError("Failed to set the 'endTime' property on 'TextTrackCue': The provided double value is non-finite."); this[TRACK].end = v; cueMoved(this); }
  get pauseOnExit() { return this[TRACK].pause; } set pauseOnExit(v) { this[TRACK].pause = !!v; }
}
onHandlers(TextTrackCue.prototype, ['enter', 'exit']);
tag(TextTrackCue, 'TextTrackCue');
const REGION = $.symbol('vtt region');
const regionOf = t => { if (!t || !t[REGION]) throw new TypeError('Illegal invocation'); return t[REGION]; };
const pct0100 = (v, m) => { v = asDouble(v, m); if (v < 0 || v > 100) fail('IndexSizeError', `The value provided (${v}) is outside the range [0, 100].`); return v; };
class VTTRegion {
  constructor() {
    hide(this, REGION, { id: '', width: 100, lines: 3, regionAnchorX: 0, regionAnchorY: 100, viewportAnchorX: 0, viewportAnchorY: 100, scroll: '' });
  }
  get id() { return regionOf(this).id; } set id(v) { regionOf(this).id = str(v); }
  get width() { return regionOf(this).width; } set width(v) { regionOf(this).width = pct0100(v, 'VTTRegion'); }
  get lines() { return regionOf(this).lines; } set lines(v) { regionOf(this).lines = toULong(v); }
  get regionAnchorX() { return regionOf(this).regionAnchorX; } set regionAnchorX(v) { regionOf(this).regionAnchorX = pct0100(v, 'VTTRegion'); }
  get regionAnchorY() { return regionOf(this).regionAnchorY; } set regionAnchorY(v) { regionOf(this).regionAnchorY = pct0100(v, 'VTTRegion'); }
  get viewportAnchorX() { return regionOf(this).viewportAnchorX; } set viewportAnchorX(v) { regionOf(this).viewportAnchorX = pct0100(v, 'VTTRegion'); }
  get viewportAnchorY() { return regionOf(this).viewportAnchorY; } set viewportAnchorY(v) { regionOf(this).viewportAnchorY = pct0100(v, 'VTTRegion'); }
  get scroll() { return regionOf(this).scroll; } set scroll(v) { const r = regionOf(this); v = str(v); if (v === '' || v === 'up') r.scroll = v; }
}
tag(VTTRegion, 'VTTRegion');
const CUE_WORDS = { vertical: ['', 'rl', 'lr'], lineAlign: ['start', 'center', 'end'], positionAlign: ['line-left', 'center', 'line-right', 'auto'], align: ['start', 'center', 'end', 'left', 'right'] };
const cueOf = t => { if (!t || !t[TRACK] || !('align' in t[TRACK])) throw new TypeError('Illegal invocation'); return t[TRACK]; };
class VTTCue extends TextTrackCue {
  constructor(startTime, endTime, text) {
    need(3, arguments, "'VTTCue'");
    super();
    const start = asDouble(startTime, "Failed to construct 'VTTCue'"), end = Number(endTime);
    if (Number.isNaN(end) || end === -Infinity) throw new TypeError("Failed to construct 'VTTCue': The provided double value is non-finite.");
    hide(this, TRACK, { track: null, id: '', start, end, pause: false, text: str(text), region: null, vertical: '', snapToLines: true, line: 'auto', lineAlign: 'start', position: 'auto', positionAlign: 'auto', size: 100, align: 'center' });
  }
  get text() { return cueOf(this).text; } set text(v) { cueOf(this).text = str(v); cueTurned(this); }
  get region() { return cueOf(this).region; } set region(v) { const c = cueOf(this); if (v !== null && !(v instanceof VTTRegion)) throw new TypeError("Failed to set the 'region' property on 'VTTCue': parameter is not of type 'VTTRegion'."); c.region = v; cueTurned(this); }
  get snapToLines() { return cueOf(this).snapToLines; } set snapToLines(v) { cueOf(this).snapToLines = !!v; cueTurned(this); }
  get line() { return cueOf(this).line; } set line(v) { cueOf(this).line = v === 'auto' ? v : asDouble(v, 'VTTCue'); cueTurned(this); }
  get position() { return cueOf(this).position; } set position(v) { const c = cueOf(this); if (v !== 'auto') { v = asDouble(v, 'VTTCue'); if (v < 0 || v > 100) fail('IndexSizeError', 'The value provided is outside the range [0, 100].'); } c.position = v; cueTurned(this); }
  get size() { return cueOf(this).size; } set size(v) { const c = cueOf(this); v = asDouble(v, 'VTTCue'); if (v < 0 || v > 100) fail('IndexSizeError', 'The value provided is outside the range [0, 100].'); c.size = v; cueTurned(this); }
  getCueAsHTML() { return cueTree(cueOf(this).text); }
}
for (const k of Object.keys(CUE_WORDS)) Object.defineProperty(VTTCue.prototype, k, { get() { return cueOf(this)[k]; }, set(v) { const c = cueOf(this); v = str(v); if (CUE_WORDS[k].includes(v)) { c[k] = v; cueTurned(this); } }, enumerable: true, configurable: true });
tag(VTTCue, 'VTTCue');
// The nodes that a cue's text stands for.
const CUE_TAGS = { c: 'span', i: 'i', b: 'b', u: 'u', ruby: 'ruby', rt: 'rt', v: 'span', lang: 'span' };
const cueTree = text => {
  const root = document.createDocumentFragment();
  if (!text) rawInsert(root, document.createTextNode(''), null);
  readCue(text, root, {
    text: t => document.createTextNode(t),
    stamp: time => document.createProcessingInstruction('timestamp', cueStamp(time)),
    element(name, classes, note) {
      const el = document.createElement(CUE_TAGS[name]);
      if (classes) el.className = classes;
      if (name === 'v') el.title = note;
      if (name === 'lang') el.lang = note;
      return el;
    },
  });
  return root;
};
// Puts what `make` makes of the parts of a cue's text into a node, and tells it where elements end.
const readCue = (text, root, make) => {
  const open = [[root, '']];
  const decoded = t => t.includes('&') ? fragmentFrom(null, t.replace(/</g, '&lt;'), true).textContent : t;
  const add = node => { if (node) rawInsert(open[open.length - 1][0], node, null); };
  const say = t => { if (t) add(make.text(decoded(t))); };
  const close = () => { const [node] = open.pop(); make.over?.(node); };
  let i = 0;
  while (i < text.length) {
    const at = text.indexOf('<', i);
    if (at < 0) { say(text.slice(i)); break; }
    say(text.slice(i, at));
    const end = text.indexOf('>', at), inside = text.slice(at + 1, end < 0 ? text.length : end);
    i = end < 0 ? text.length : end + 1;
    if (inside[0] === '/') {
      const name = inside.slice(1), top = open[open.length - 1][1];
      if (name === top) close();
      else if (name === 'ruby' && top === 'rt') { close(); close(); }
      continue;
    }
    if (/^\d/.test(inside)) {
      const time = parseVttTime(inside);
      if (time >= 0) add(make.stamp(time));
      continue;
    }
    const [, name, classes, note] = /^([^\t\n\f .]*)((?:\.[^\t\n\f .]*)*)(?:[\t\n\f ]([^]*))?/.exec(inside);
    if (!Object.hasOwn(CUE_TAGS, name) || name === 'rt' && open[open.length - 1][1] !== 'ruby') continue;
    const el = make.element(name, classes.split('.').filter(Boolean).join(' '), decoded(note || '').replace(/[\t\n\f\r ]+/g, ' ').replace(/^ | $/g, ''));
    add(el);
    open.push([el, name]);
  }
};
const cueStamp = time => {
  const ms = Math.round(time * 1000), two = n => String(n).padStart(2, '0');
  return `${two(Math.floor(ms / 3600000))}:${two(Math.floor(ms / 60000) % 60)}:${two(Math.floor(ms / 1000) % 60)}.${String(ms % 1000).padStart(3, '0')}`;
};
// Which cues are active now. `on` says that time came here by playing, so that
// cues it went over were seen for an instant. Lists stay the same objects.
const marchCues = (n, s, on = false) => {
  const list = n[TRACK]?.[TRACK];
  if (list) marchTracks(list, s, on);
};
const updateActiveCues = track => {
  const media = track[TRACK].media;
  marchTracks([track], media?.[MOVIE], false);
};
const marchTracks = (tracks, s, on) => {
  if (!s?.started && !tracks.some(t => t[TRACK].active[TRACK].length)) return;
  const time = mediaTime(s), events = [], changed = [], from = on ? s.cueTime ?? time : time;
  let pause = false;
  for (const [place, track] of tracks.entries()) {
    const t = track[TRACK], active = t.active[TRACK];
    if (!t.all.length && !active.length) continue;
    const live = s?.started && t.mode !== 'disabled';
    const next = live ? t.all.filter(c => c.startTime <= time && time < c.endTime) : [];
    const missed = live && on && time > from ? t.all.filter(c => c.startTime > from && c.startTime <= time && c.endTime <= time && !active.includes(c)) : [];
    if (!missed.length && active.length === next.length && active.every((c, i) => next[i] === c)) continue;
    const order = c => t.all.indexOf(c);
    for (const cue of active) if (!next.includes(cue)) { events.push([Math.max(cue.endTime, cue.startTime), place, order(cue), 1, cue]); if (on && cue.pauseOnExit) pause = true; }
    for (const cue of missed) { events.push([cue.startTime, place, order(cue), 0, cue], [Math.max(cue.endTime, cue.startTime), place, order(cue), 1, cue]); if (cue.pauseOnExit) pause = true; }
    for (const cue of next) if (!active.includes(cue)) events.push([cue.startTime, place, order(cue), 0, cue]);
    active.length = 0;
    for (const cue of next) active.push(cue);
    changed.push(track);
  }
  if (s) s.cueTime = time;
  const shown = cueShows.get(tracks[0]?.[TRACK].media);
  if (shown?.cues.some(c => c.stamps.length)) cuesTurned(tracks[0][TRACK].media);
  if (!changed.length) return;
  cuesTurned(changed[0][TRACK].media);
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3] - b[3]);
  if (pause) K.pauseMedia(changed[0][TRACK].media);
  queueTask(() => {
    for (const e of events) fireSimple(e[4], e[3] ? 'exit' : 'enter');
    for (const track of changed) {
      fireSimple(track, 'cuechange');
      if (track[TRACK].of) fireSimple(track[TRACK].of, 'cuechange');
    }
  });
};
// When the next cue starts or ends after a time.
const nextCueChange = (n, time) => {
  let next = Infinity;
  for (const track of n[TRACK]?.[TRACK] || []) {
    const t = track[TRACK];
    if (t.mode === 'disabled') continue;
    for (const c of t.all) {
      const { start, end } = c[TRACK];
      if (start > time) { next = Math.min(next, start); break; }
    }
    for (const c of t.active[TRACK]) if (c[TRACK].end > time) next = Math.min(next, c[TRACK].end);
  }
  return Math.min(next, nextCueStamp(n, time));
};
const cueOrder = (a, b) => {
  const x = a[TRACK], y = b[TRACK];
  return x.start - y.start || (x.end === y.end ? 0 : y.end > x.end ? 1 : -1);
};
const cuesSorted = t => {
  t[TRACK].all.sort(cueOrder);
  updateActiveCues(t);
};
// Puts a cue into a list in order, after those that are its equals. Scripts
// add cues one by one and mostly in order.
const placeCue = (all, cue) => {
  let from = 0, to = all.length;
  if (to && cueOrder(all[to - 1], cue) <= 0) from = to;
  while (from < to) {
    const mid = from + to >> 1;
    if (cueOrder(all[mid], cue) <= 0) from = mid + 1; else to = mid;
  }
  if (from === all.length) all.push(cue); else all.splice(from, 0, cue);
};
// One cue came, went or changed: nothing else can become active or stop.
const cueNow = (track, cue) => {
  const t = track[TRACK], s = t.media?.[MOVIE], c = cue[TRACK];
  const time = s?.started ? mediaTime(s) : NaN;
  if (t.active[TRACK].includes(cue) || c.start <= time && time < c.end) updateActiveCues(track);
};
const cueMoved = cue => {
  const track = cue.track;
  if (!track) return;
  const all = track[TRACK].all;
  all.splice(all.indexOf(cue), 1);
  placeCue(all, cue);
  cueNow(track, cue);
};

// ------------------------------------------------------------------ WebVTT
const VTT_TIME = '(?:(\\d+):)?(\\d\\d):(\\d\\d)\\.(\\d{3})(?!\\d)';
const vttSeconds = (h, m, s, ms) => (m > 59 || s > 59 ? NaN : Number(h || 0) * 3600 + Number(m) * 60 + Number(s) + Number(ms) / 1000);
const parseVttTime = s => { const m = new RegExp(`^${VTT_TIME}$`).exec(s); return m ? vttSeconds(...m.slice(1)) : NaN; };
const VTT_LINE = new RegExp(`^[\\t\\f ]*${VTT_TIME}[\\t\\f ]*-->[\\t\\f ]*${VTT_TIME}`);
const vttTimings = line => {
  // The shortest is 00:00.000-->00:00.000.
  const m = line.length < 21 ? null : VTT_LINE.exec(line);
  if (!m) return null;
  const start = vttSeconds(...m.slice(1, 5)), end = vttSeconds(...m.slice(5, 9));
  return Number.isFinite(start) && Number.isFinite(end) ? { start, end, rest: line.slice(m[0].length) } : null;
};
const vttPercent = s => { const m = /^(\d+(?:\.\d+)?)%$/.exec(s), v = m ? Number(m[1]) : NaN; return v <= 100 ? v : null; };
const vttSettings = (text, f) => {
  for (const word of text.split(/[\t\n\f\r ]+/)) {
    const i = word.indexOf(':');
    if (i > 0 && i < word.length - 1) f(word.slice(0, i), word.slice(i + 1));
  }
};
const vttRegion = text => {
  const region = new VTTRegion(), r = region[REGION];
  vttSettings(text, (k, v) => {
    if (k === 'id') { if (!v.includes('-->')) r.id = v; }
    else if (k === 'width') { v = vttPercent(v); if (v !== null) r.width = v; }
    else if (k === 'lines') { if (/^\d+$/.test(v)) r.lines = Number(v) % 4294967296; }
    else if (k === 'regionanchor' || k === 'viewportanchor') {
      const [x, y, more] = v.split(',').map(vttPercent), to = k === 'regionanchor' ? 'regionAnchor' : 'viewportAnchor';
      if (more === undefined && x !== null && y !== null && y !== undefined) { r[to + 'X'] = x; r[to + 'Y'] = y; }
    }
    else if (k === 'scroll' && v === 'up') r.scroll = 'up';
  });
  return region;
};
const vttCueSettings = (cue, text, regions) => {
  const c = cue[TRACK];
  vttSettings(text, (k, v) => {
    if (k === 'region') c.region = regions.findLast(r => r.id === v) || null;
    else if (k === 'vertical') { if (v === 'rl' || v === 'lr') c.vertical = v; }
    else if (k === 'line') {
      const [at, align, more] = v.split(','), percent = at.endsWith('%');
      const n = percent ? vttPercent(at) : /^-?\d+(?:\.\d+)?$/.test(at) ? Number(at) : null;
      if (n === null || more !== undefined || align !== undefined && !CUE_WORDS.lineAlign.includes(align)) return;
      c.line = n;
      c.snapToLines = !percent;
      if (align) c.lineAlign = align;
    }
    else if (k === 'position') {
      const [at, align, more] = v.split(','), n = vttPercent(at);
      if (n === null || more !== undefined || align !== undefined && !['line-left', 'center', 'line-right'].includes(align)) return;
      c.position = n;
      if (align) c.positionAlign = align;
    }
    else if (k === 'size') { const n = vttPercent(v); if (n !== null) c.size = n; }
    else if (k === 'align') { if (CUE_WORDS.align.includes(v)) c.align = v; }
  });
  if (c.line !== 'auto' || c.size !== 100 || c.vertical) c.region = null;
};
const VTT_STYLE = /^STYLE[\t\f ]*$/;
// The cues of a file and its style sheet, or null if it isn't WebVTT.
const parseWebVTT = text => {
  const lines = text.replace(/\0/g, '\uFFFD').replace(/\r\n?/g, '\n').split('\n');
  if (!/^WEBVTT(?:[ \t]|$)/.test(lines[0])) return null;
  const cues = [], regions = [], styles = [];
  let i = 1;
  // A block ends at an empty line, or before the timings of a next one.
  const block = header => {
    let count = 0, buffer = '', cue = null, arrow = false, region = false, style = false, note = false;
    for (; i < lines.length; i++) {
      const line = lines[i];
      count++;
      if (line.includes('-->')) {
        if (header || count !== 1 && (count !== 2 || arrow)) break;
        arrow = true;
        const at = vttTimings(line);
        if (at) {
          cue = new VTTCue(at.start, at.end, '');
          cue[TRACK].id = buffer;
          vttCueSettings(cue, at.rest, regions);
          buffer = '';
        }
      } else if (line === '') break;
      else {
        if (!header && count === 2 && !cue) {
          if (VTT_STYLE.test(buffer)) { style = true; buffer = ''; }
          else if (/^REGION[\t\f ]*$/.test(buffer)) { region = true; buffer = ''; }
        }
        // As in Chromium, one can also begin within the header or a comment.
        if (count === 1 && /^NOTE(?:[\t ]|$)/.test(line)) note = true;
        if ((header || note) && !style && VTT_STYLE.test(line)) { style = true; buffer = ''; continue; }
        buffer += buffer === '' ? line : '\n' + line;
      }
    }
    if (cue) { cue[TRACK].text = buffer; cues.push(cue); }
    else if (region) regions.push(vttRegion(buffer));
    else if (style && !cues.length) styles.push(buffer);
  };
  if (i < lines.length && lines[i] !== '') block(true);
  while (i < lines.length) if (lines[i] === '') i++; else block(false);
  return { cues, styles: cueSheet(styles) };
};
// Reads a track once it is wanted: it is in an audio or video element, and its
// mode isn't disabled.
const loadTrackElement = (el, again = false) => {
  const st = el[TRACK_STATE] || hide(el, TRACK_STATE, { readyState: 0, loaded: null, run: 0, request: null });
  const src = $.attr(el, 'src');
  if (again) {
    // Its address changed.
    st.run++;
    if (st.readyState === 1) queueTask(() => fireSimple(el, 'error'));
    st.request?.abort();
    st.request = null;
    st.loaded = null;
    dropCues(el.track);
    st.readyState = 0;
  }
  const media = el.track[TRACK].media;
  if (st.loaded !== null || !media || el.track.mode === 'disabled') return;
  st.loaded = src || '';
  const run = ++st.run;
  queueMicrotask(() => {
    if (st.run !== run) return;
    st.readyState = 1;
    const over = (state, type) => {
      if (st.run !== run) return;
      st.request = null;
      queueTask(() => {
        if (st.run !== run) return;
        st.readyState = state;
        fireSimple(el, type);
        K.trackSettled?.(media);
      });
    };
    const url = src ? mediaURL(src, el) : null;
    if (!url || !allowed(media, 'media', url)) { over(3, 'error'); return; }
    const cross = $.attr(media, 'crossorigin');
    const request = st.request = new G.AbortController();
    fetchAs('track', url, { mode: cross === null ? 'same-origin' : 'cors', credentials: cross !== null && lc(cross) === 'use-credentials' ? 'include' : 'same-origin', signal: request.signal })
      .then(r => r.ok ? r.text() : Promise.reject(new Error('HTTP ' + r.status))).then(text => {
        if (st.run !== run) return;
        const read = parseWebVTT(text);
        if (!read) { over(3, 'error'); return; }
        const all = el.track[TRACK].all;
        el.track[TRACK].styles = read.styles;
        for (const cue of read.cues) { cue[TRACK].track = el.track; all.push(cue); }
        cuesSorted(el.track);
        over(2, 'load');
      }).catch(() => over(3, 'error'));
  });
};
const dropCues = track => {
  const all = track[TRACK].all;
  for (const cue of all) cue[TRACK].track = null;
  all.length = 0;
  updateActiveCues(track);
};
// Data that is to come waits for the tracks that were chosen.
const TRACKS_AWAITED = $.symbol('tracks awaited');
K.whenTracksReady = (n, s, f) => {
  const run = s.run;
  hide(n, TRACKS_AWAITED, [...(n[TRACKS_AWAITED] || []), () => {
    if (s.run !== run) return true;
    if ((n[TRACK]?.[TRACK] || []).some(t => t[TRACK].of && t.mode !== 'disabled' && t[TRACK].of.readyState < 2)) return false;
    f();
    return true;
  }]);
  K.trackSettled(n);
};
K.trackSettled = n => { if (n[TRACKS_AWAITED]) hide(n, TRACKS_AWAITED, n[TRACKS_AWAITED].filter(f => !f())); };
const TRACK_STATE = $.symbol('track state');
const textTrackOf = t => { if (!t || !t[TRACK] || !('mode' in t[TRACK])) throw new TypeError('Illegal invocation'); return t[TRACK]; };
class TextTrack extends EventTarget {
  constructor() { illegal(); }
  get cues() { const t = textTrackOf(this); return t.mode === 'disabled' ? null : t.cues; }
  get activeCues() { const t = textTrackOf(this); return t.mode === 'disabled' ? null : t.active; }
  get mode() { return textTrackOf(this).mode; }
  set mode(v) {
    const t = textTrackOf(this);
    v = str(v);
    if (!['disabled', 'hidden', 'showing'].includes(v) || v === t.mode) return;
    t.mode = v;
    t.honored = true;
    updateActiveCues(this);
    cuesTurned(t.media);
    if (t.of && v !== 'disabled') loadTrackElement(t.of);
    const l = t.media && t.media[TRACK];
    if (l) setTimeout(() => fireSimple(l, 'change'), 0);
  }
  addCue(cue) { const t = textTrackOf(this); need(1, arguments, "'addCue' on 'TextTrack'"); if (!cue || !_hasOwn.call(cue, TRACK) || !('align' in cue[TRACK])) throw new TypeError("Failed to execute 'addCue' on 'TextTrack': parameter 1 is not of type 'TextTrackCue'."); const was = cue.track; if (was) { if (was === this) return; was.removeCue(cue); } cue[TRACK].track = this; placeCue(t.all, cue); cueNow(this, cue); }
  removeCue(cue) { const t = textTrackOf(this); need(1, arguments, "'removeCue' on 'TextTrack'"); if (!cue || !_hasOwn.call(cue, TRACK) || !('align' in cue[TRACK])) throw new TypeError("Failed to execute 'removeCue' on 'TextTrack': parameter 1 is not of type 'TextTrackCue'."); if (cue.track !== this) fail('NotFoundError', "Failed to execute 'removeCue' on 'TextTrack': The specified cue is not listed in the TextTrack's list of cues."); const l = t.all; l.splice(l.indexOf(cue), 1); cue[TRACK].track = null; cueNow(this, cue); }
}
for (const k of ['kind', 'label', 'language', 'id']) Object.defineProperty(TextTrack.prototype, k, { get() { const t = textTrackOf(this); return t.of ? (k === 'id' ? t.of.id : k === 'kind' ? t.of.kind : k === 'label' ? t.of.label : t.of.srclang) : t[k]; }, enumerable: true, configurable: true });
onHandlers(TextTrack.prototype, ['cuechange']);
tag(TextTrack, 'TextTrack');
const madeTrack = o => { const t = Reflect.construct(EventTarget, [], TextTrack), all = []; hide(t, TRACK, { all, cues: indexed(TextTrackCueList, all), active: indexed(TextTrackCueList, []), ...o }); return t; };
// Register listeners and dispatch events on the same indexed object the
// page sees. Binding methods to its backing object loses target identity.
const textTracksOf = media => media[TRACK] || hide(media, TRACK, indexed(TextTrackList, []));
subEvent('TrackEvent', Event, { track: null });
// Element tracks precede script-added ones. Update the existing list so a
// previously saved reference reflects DOM edits before addtrack is delivered.
K.syncTextTracks = media => {
  const view = textTracksOf(media), target = media[TRACK], list = target[TRACK];
  const elements = $.kids(media,true).filter(c => $.name(c) === 'track' && $.ns(c) === 0).map(c => c.track);
  const added = elements.filter(t => !list.includes(t));
  const emit = (type, track) => queueTask(() => fire(target, new G.TrackEvent(type, {track})));
  for (const t of list) if (t[TRACK].of && !elements.includes(t)) {
    t[TRACK].media = null;
    updateActiveCues(t);
    emit('removetrack',t);
    K.trackSettled(media);
  }
  const scripted = list.filter(t => !t[TRACK].of);
  list.length = 0;
  list.push(...elements, ...scripted);
  for (const t of added) {
    t[TRACK].media = media;
    emit('addtrack',t);
    if (t.mode !== 'disabled') loadTrackElement(t[TRACK].of);
    if (t[TRACK].of.default) queueTask(() => {
      if (t[TRACK].media === media) K.honorTracks(media);
    });
  }
  return view;
};
// Turns on the tracks that are to be on without being asked for: one that is
// marked so of each kind, and all of those that are for scripts.
K.honorTracks = media => {
  const list = media[TRACK]?.[TRACK] || [];
  const group = k => k === 'captions' ? 'subtitles' : k;
  for (const t of list) {
    if (t[TRACK].honored || !t[TRACK].of) continue;
    const el = t[TRACK].of;
    if (!el.default || t.mode !== 'disabled') continue;
    t[TRACK].honored = true;
    if (t.kind === 'metadata') t.mode = 'hidden';
    else if (['subtitles', 'captions', 'descriptions', 'chapters'].includes(t.kind) && !list.some(o => o !== t && o.mode === 'showing' && group(o.kind) === group(t.kind))) t.mode = 'showing';
  }
};
Object.defineProperties(G.HTMLMediaElement.prototype, {
  textTracks: { get() { return K.syncTextTracks(this); }, enumerable: true, configurable: true },
  addTextTrack: { value: function addTextTrack(kind, label = '', language = '') {
    need(1, arguments, "'addTextTrack' on 'HTMLMediaElement'");
    kind = str(kind);
    if (!['subtitles', 'captions', 'descriptions', 'chapters', 'metadata'].includes(kind)) throw new TypeError(`Failed to execute 'addTextTrack' on 'HTMLMediaElement': The provided value '${kind}' is not a valid enum value of type TextTrackKind.`);
    textTracksOf(this);
    const t = madeTrack({ kind, label: str(label), language: str(language), id: '', mode: 'hidden', media: this });
    this[TRACK][TRACK].push(t);
    queueTask(() => fire(this[TRACK], new G.TrackEvent('addtrack', { track: t })));
    return t;
  }, enumerable: true, configurable: true, writable: true },
});
Object.defineProperties(G.HTMLTrackElement.prototype, {
  track: { get() {
    checkHtmlTag(this, 'track');
    return cached(this, 'track', () => madeTrack({ of: this, mode: 'disabled', media: null }));
  }, enumerable: true, configurable: true },
  readyState: { get() { checkHtmlTag(this, 'track'); return this[TRACK_STATE]?.readyState || 0; }, enumerable: true, configurable: true },
});
for (const [k, v] of [['NONE', 0], ['LOADING', 1], ['LOADED', 2], ['ERROR', 3]]) for (const o of [G.HTMLTrackElement, G.HTMLTrackElement.prototype]) Object.defineProperty(o, k, { value: v, enumerable: true });
