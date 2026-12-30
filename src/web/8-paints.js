// --------------------------------------------------- what a page is told of its painting
// First paints, the largest one, elements with elementtiming, layout shifts and
// input. Nothing is looked at until a page asks for one of them.
// https://w3c.github.io/paint-timing/ https://wicg.github.io/layout-instability/
// https://w3c.github.io/largest-contentful-paint/ https://w3c.github.io/event-timing/
const paintFields = ['paintTime', 'presentationTime'];
const timingClass = (name, fields) => {
  const C = entryClass(name, fields);
  // Nodes aren't part of what toJSON gives.
  ENTRY_FIELDS.set(C, fields.filter(k => k !== 'element' && k !== 'target' && k !== 'sources'));
  Object.defineProperty(C.prototype, 'toJSON', { value: entryToJSON(C), writable: true, enumerable: true, configurable: true });
  return C;
};
const PerformancePaintTiming = timingClass('PerformancePaintTiming', paintFields);
const LargestContentfulPaint = timingClass('LargestContentfulPaint', ['loadTime', 'renderTime', 'size', 'id', 'url', 'element', ...paintFields]);
const PerformanceElementTiming = timingClass('PerformanceElementTiming', ['renderTime', 'loadTime', 'intersectionRect', 'identifier', 'naturalWidth', 'naturalHeight', 'id', 'element', 'url', ...paintFields]);
const LayoutShift = timingClass('LayoutShift', ['value', 'hadRecentInput', 'lastInputTime', 'sources']);
const PerformanceEventTiming = timingClass('PerformanceEventTiming', ['processingStart', 'processingEnd', 'cancelable', 'target', 'targetSelector', 'interactionId']);
const SHIFTED = $.symbol('layout shift source');
class LayoutShiftAttribution { constructor() { illegal(); } }
getters(LayoutShiftAttribution.prototype, {
  node() { const s = this?.[SHIFTED]; if (!s) throw new TypeError('Illegal invocation'); return $.connected(s.node) && !s.part ? s.node : null; },
  previousRect() { const s = this?.[SHIFTED]; if (!s) throw new TypeError('Illegal invocation'); return s.previous; },
  currentRect() { const s = this?.[SHIFTED]; if (!s) throw new TypeError('Illegal invocation'); return s.current; },
});
Object.defineProperty(LayoutShiftAttribution.prototype, 'toJSON', { value: { toJSON() { return { node: this.node, previousRect: this.previousRect, currentRect: this.currentRect }; } }.toJSON, writable: true, enumerable: true, configurable: true });
tag(LayoutShiftAttribution, 'LayoutShiftAttribution');
// An element that has left the document isn't given out any more.
for (const [C, k] of [[LargestContentfulPaint, 'element'], [PerformanceElementTiming, 'element'], [PerformanceEventTiming, 'target']])
  Object.defineProperty(C.prototype, k, { ...Object.getOwnPropertyDescriptor({ get [k]() { if (!(this instanceof C) || !this?.[PERF]) throw new TypeError('Illegal invocation'); const n = this[PERF][k]; return n && !K.left && $.connected(n) && docOf(n) === document ? n : null; } }, k), enumerable: true });

// Kinds of $.shown(): a row is an element, its part, its kind, what of it shows
// (x, y, width, height), the size it is drawn at, its natural size, and its address.
const SHOWN_ROW = 12, SHOWN_TEXT = 1, SHOWN_IMAGE = 2, SHOWN_BACK = 3, SHOWN_SVG = 4, SHOWN_CANVAS = 5, SHOWN_VIDEO = 6, SHOWN_PLAIN = 7, SHOWN_MASK = 8;
const MOVED_ROW = 31, MOVED_ENOUGH = 3;
const watching = { paints: false, big: false, marked: false, shifts: false, seen: -1, first: false, content: false,
  largest: 0, done: false, texts: new WeakSet(), images: new WeakMap(), marks: new Map(), stood: false, lastInput: 0, held: null };
K.paintBuffers = { element: [], event: [], 'largest-contentful-paint': [], 'layout-shift': [] };
const keepEntry = (cls, fields) => {
  const e = K.entry(cls, { name: '', duration: 0, ...fields }, true), l = K.paintBuffers[fields.entryType];
  if (l && l.length < 150) l.push(e);
  return e;
};
// A page can ask for these: entries of them are only made from then on.
K.watchPaints = (type, atOnce) => {
  const w = watching, was = w.paints || w.big || w.marked || w.shifts;
  if (type === 'paint') { if (w.content) return; w.paints = true; }
  else if (type === 'largest-contentful-paint') w.big = true;
  else if (type === 'element') w.marked = true;
  else if (type === 'layout-shift') { if (!w.shifts) { w.shifts = true; w.stood = false; if (K.readyState === 'complete') lookAtShifts(); } }
  else return;
  K.watchingPaints = true;
  w.seen = -1;
  if (atOnce && !was && K.readyState === 'complete') lookAtPaints();
  else K.frameSoon();
};
const short = url => (url.startsWith('data:') ? url.slice(0, 100) : url);
const loadedAt = (n, kind, url, now) => {
  if (url.startsWith('data:')) return now;
  let at = 0;
  if ((kind === SHOWN_IMAGE || kind === SHOWN_VIDEO && $.attr(n, 'poster')) && n[imageInfo]) { at = n[imageInfo].at; if (!at) return now; }
  for (let i = 0; i < perfResources.length; i++) { const d = perfResources[i][PERF]; if (d.name === url) at = Math.max(at, d.responseEnd); }
  return at && at < now ? at : now;
};
// How large the file of a picture is, or Infinity when that isn't known.
const pictureBytes = url => {
  if (url.startsWith('data:')) { const n = url.length - url.indexOf(',') - 1; return /;\s*base64\s*,/i.test(url.slice(0, 200)) ? n * 0.75 : n; }
  for (let i = 0; i < perfResources.length; i++) { const d = perfResources[i][PERF]; if (d.name === url && d.decodedBodySize) return d.decodedBodySize; }
  return Infinity;
};
const addressOf = (n, kind, url) => {
  if (url !== null) return K.cssPlaces[url] || '';
  if (kind === SHOWN_VIDEO) return $.attr(n, 'poster') ? resolved($.attr(n, 'poster')) || '' : mediaState(n).url || '';
  return n[imageInfo]?.currentSrc || n[imageInfo]?.url || '';
};
const viewSize = () => { const m = document.documentElement && $.metrics(document.documentElement); return m ? [m[0], m[1]] : [1, 1]; };
// Does an inline SVG draw anything? Its pictures get rows of their own.
const DRAWN = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'use', 'image', 'foreignObject']);
const HOLDS = new Set(['defs', 'symbol', 'clipPath', 'mask', 'pattern', 'marker', 'linearGradient', 'radialGradient', 'filter']);
const drawnIn = (n, rows, at) => {
  let found = false;
  for (const c of $.kids(n, true)) {
    const name = $.name(c);
    if (HOLDS.has(name) || $.style(c, 'display') === 'none') continue;
    if (DRAWN.has(name)) {
      if (name === 'image') {
        const info = c[imageInfo];
        if (!info?.done || !info.ok) continue;
        const r = $.rect(c, true), l = Math.max(r[0], rows[at + 3]), t = Math.max(r[1], rows[at + 4]);
        rows.push(c, 0, SHOWN_IMAGE, l, t, Math.min(r[0] + r[2], rows[at + 3] + rows[at + 5]) - l, Math.min(r[1] + r[3], rows[at + 4] + rows[at + 6]) - t, r[2], r[3], info.w, info.h, null);
      }
      found = true;
    }
    if (drawnIn(c, rows, at)) found = true;
  }
  return found;
};
const lookAtPaints = () => {
  const w = watching;
  if (!w.paints && !w.big && !w.marked) return;
  if (K.frameHidden?.()) return;
  const rows = $.shown(), now = K.now(), [wide, high] = viewSize();
  let any = false, content = false, best = null;
  const here = new Set();
  const times = { paintTime: now, presentationTime: Math.round((now + 0.1) * 10) / 10 }, at = times.presentationTime;
  for (let i = 0; i < rows.length; i += SHOWN_ROW) {
    const n = rows[i], part = rows[i + 1], kind = rows[i + 2], width = rows[i + 5], height = rows[i + 6];
    any = true;
    if (kind === SHOWN_SVG) { if (w.content && !w.big && !w.marked) continue; if (drawnIn(n, rows, i)) content = true; continue; }
    if (kind !== SHOWN_PLAIN || rows[i + 9] && /\S/.test($.name(n) === 'select' || $.name(n) === 'button' ? 'x' : rawValue(n))) content = true;
    if (kind === SHOWN_PLAIN || kind === SHOWN_CANVAS || kind === SHOWN_MASK || width <= 0 || height <= 0) continue;
    // The one before it can still show while the next one loads.
    if (kind === SHOWN_IMAGE && rows[i + 11] === null && n[imageInfo] && !n[imageInfo].done) continue;
    const url = kind === SHOWN_TEXT ? '' : addressOf(n, kind, rows[i + 11]);
    const mark = w.marked && $.kind(n) === 1 ? $.attr(n, 'elementtiming') : null;
    if (mark !== null && $.root(n) === document) {
      here.add(n);
      let told = w.marks.get(n);
      if (!told) w.marks.set(n, told = new Set());
      const key = kind === SHOWN_TEXT ? 'text' : 'image ' + url;
      if (!told.has(key)) {
        told.add(key);
        const box = kind === SHOWN_TEXT ? new DOMRectReadOnly(Math.floor(rows[i + 3]), Math.floor(rows[i + 4]), Math.ceil(rows[i + 3] + width) - Math.floor(rows[i + 3]), Math.ceil(rows[i + 4] + height) - Math.floor(rows[i + 4])) : new DOMRectReadOnly(rows[i + 3], rows[i + 4], width, height);
        keepEntry('PerformanceElementTiming', { entryType: 'element', name: kind === SHOWN_TEXT ? 'text-paint' : 'image-paint', startTime: at, renderTime: at, loadTime: kind === SHOWN_TEXT ? 0 : loadedAt(n, kind, url, now),
          intersectionRect: box, identifier: mark, naturalWidth: kind === SHOWN_TEXT ? 0 : rows[i + 9], naturalHeight: kind === SHOWN_TEXT ? 0 : rows[i + 10], id: $.attr(n, 'id') || '', element: n, url: short(url), ...times });
      }
    }
    if (!w.big || w.done) continue;
    if (kind === SHOWN_TEXT) { if (!rows[i + 9] || w.texts.has(n)) continue; w.texts.add(n); }
    else {
      let told = w.images.get(n);
      if (!told) w.images.set(n, told = new Set());
      // The same address can be loaded again.
      const what = kind === SHOWN_IMAGE && n[imageInfo] || url;
      if (told.has(what)) continue;
      told.add(what);
    }
    let size = width * height;
    if (kind !== SHOWN_TEXT) {
      // What fills the whole view is taken for a background.
      if (width >= wide && height >= high) continue;
      const drawn = rows[i + 7] * rows[i + 8], natural = rows[i + 9] * rows[i + 10];
      if (kind === SHOWN_BACK) size = Math.min(size, natural || size, drawn || size);
      else if (kind === SHOWN_IMAGE && natural > 0 && natural < drawn) size = size * natural / drawn;
    }
    size = Math.round(size);
    // A picture of next to no detail is a placeholder.
    if (kind !== SHOWN_TEXT && size > w.largest) {
      const info = kind === SHOWN_VIDEO && n[imageInfo], area = info && info.w ? Math.min(size, info.w * info.h) : size;
      if (pictureBytes(url) * 8 / area < 0.05) continue;
    }
    if (size > w.largest) { w.largest = size; best = { n, part, kind, url, size }; }
  }
  // An element that was gone for a while is told of again.
  for (const n of w.marks.keys()) if (!here.has(n)) w.marks.delete(n);
  if (any && !w.first) { w.first = true; K.entry('PerformancePaintTiming', { entryType: 'paint', name: 'first-paint', startTime: at, duration: 0, ...times }); }
  if (content && !w.content) { w.content = true; w.paints = false; K.entry('PerformancePaintTiming', { entryType: 'paint', name: 'first-contentful-paint', startTime: at, duration: 0, ...times }); }
  if (best) {
    keepEntry('LargestContentfulPaint', { entryType: 'largest-contentful-paint', startTime: at, renderTime: at, loadTime: best.kind === SHOWN_TEXT ? 0 : loadedAt(best.n, best.kind, best.url, now),
      size: best.size, id: $.attr(best.n, 'id') || '', element: best.n, url: short(best.url), ...times });
  }
  if (any) while (K.now() < at);
};
// Compares where everything is with where it was at the last frame.
const near = (a, b) => Math.abs(a) < MOVED_ENOUGH && Math.abs(b) < MOVED_ENOUGH;
const areaOf = rects => {
  // The area that the rectangles cover together, by columns.
  const xs = [...new Set(rects.flatMap(r => [r[0], r[2]]))].sort((a, b) => a - b);
  let area = 0;
  for (let i = 0; i + 1 < xs.length; i++) {
    const l = rects.filter(r => r[0] <= xs[i] && r[2] >= xs[i + 1]).sort((a, b) => a[1] - b[1]);
    let end = -Infinity, tall = 0;
    for (const r of l) if (r[3] > end) { tall += r[3] - Math.max(end, r[1]); end = r[3]; }
    area += tall * (xs[i + 1] - xs[i]);
  }
  return area;
};
const snapped = (x, y, w, h) => { const l = Math.round(x), t = Math.round(y); return w > 0 && h > 0 ? [l, t, Math.round(x + w), Math.round(y + h)] : [0, 0, 0, 0]; };
const cut = (r, c) => { const x = Math.max(r[0], c[0]), y = Math.max(r[1], c[1]); return [x, y, Math.min(r[0] + r[2], c[0] + c[2]) - x, Math.min(r[1] + r[3], c[1] + c[3]) - y]; };
const lookAtShifts = () => {
  const w = watching, rows = $.shown(w.stood ? 2 : 1), rects = [], sources = [];
  w.stood = true;
  let far = 0;
  for (let i = 0; i < rows.length; i += MOVED_ROW) {
    const [n, part, kind, dx, dy, mx, my, sx, sy, ax, ay, ox, oy, px, py] = rows.slice(i, i + 15), down = kind & 2;
    // What transforms, scrolling or scroll anchoring make up for is no shift.
    if (near(dx + mx, dy + my) || near(dx - sx, dy - sy) || near(dx - ax, dy - ay) || near(dx + mx - sx, dy + my - sy)) continue;
    // Scrolling by the page or its reader took it along.
    const rx = sx - ax, ry = sy - ay;
    let from = rows.slice(i + 15, i + 19);
    if (rx || ry) { const [x, y, wide, high] = rows.slice(i + 23, i + 27); from = cut([x - rx, y - ry, wide, high], rows.slice(i + 27, i + 31)); }
    const to = rows.slice(i + 19, i + 23), a = snapped(...from), b = snapped(...to), gone = a[2] <= a[0], here = b[2] > b[0];
    if (gone && !here) continue;
    const ux = px - ox + rx, uy = py - oy + ry;
    if (near(ux, uy)) continue;
    // Into or out of view along its lines only.
    if ((gone || !here) && Math.abs(down ? ux : uy) < MOVED_ENOUGH) continue;
    if ((gone || !here) && (down ? Math.abs(dy) >= MOVED_ENOUGH && Math.abs(dx) < MOVED_ENOUGH : Math.abs(dx) >= MOVED_ENOUGH && Math.abs(dy) < MOVED_ENOUGH)) continue;
    far = Math.max(far, Math.abs(ux), Math.abs(uy));
    if (!gone) rects.push(a);
    if (here) rects.push(b);
    sources.push({ node: n, part, a, b, from: gone ? [0, 0, 0, 0] : from, to: here ? to : [0, 0, 0, 0], size: areaOf([a, b]) });
  }
  if (!rects.length) return;
  const [wide, high] = viewSize(), value = areaOf(rects) / (wide * high) * Math.min(1, far / Math.max(wide, high));
  if (!(value > 0)) return;
  // The five with the largest effect, without what another one holds.
  const told = [], within = (a, b) => (b[2] <= b[0] || a[2] <= a[0]) ? a[2] <= a[0] : a[0] >= b[0] && a[1] >= b[1] && a[2] <= b[2] && a[3] <= b[3];
  for (const s of sources) {
    const over = told.findIndex(t => within(s.a, t.a) && within(s.b, t.b));
    if (over >= 0) continue;
    const under = told.findIndex(t => within(t.a, s.a) && within(t.b, s.b));
    if (under >= 0) { told[under] = s; for (let j = told.length - 1; j > under; j--) if (within(told[j].a, s.a) && within(told[j].b, s.b)) told.splice(j, 1); continue; }
    if (told.length < 5) { told.push(s); continue; }
    let least = 0;
    for (let j = 1; j < 5; j++) if (told[j].size < told[least].size) least = j;
    if (told[least].size < s.size) told[least] = s;
  }
  told.sort((x, y) => y.size - x.size);
  const now = K.now(), rect = r => new DOMRectReadOnly(...r);
  const shift = { entryType: 'layout-shift', startTime: now, value, hadRecentInput: w.lastInput > 0 && now - w.lastInput < 500, lastInputTime: w.lastInput,
    sources: Object.freeze(told.map(s => { const o = Object.create(LayoutShiftAttribution.prototype); hide(o, SHIFTED, { node: s.node, part: s.part, previous: rect(s.from), current: rect(s.to) }); return o; })) };
  if (w.held) w.held.push(shift);
  else keepEntry('LayoutShift', shift);
};
// Pictures that arrive change what shows, but nothing in the document.
K.lookAgain = movie => { const w = watching; if ((w.paints || w.big || w.marked) && !(movie && w.images.has(movie))) { w.seen = -1; K.frameSoon(); } };
K.tellPaints = () => {
  const version = $.renderVersion(2);
  if (watching.seen !== version) {
    watching.seen = version;
    lookAtPaints();
    if (watching.shifts) lookAtShifts();
    watching.seen = $.renderVersion(2);
  }
};
