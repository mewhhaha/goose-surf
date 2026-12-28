// ----------------------------------------- elements drawn into canvases
// A canvas with content=drawable lays out what it contains (see
// src/ks_drawable.goose). Pictures of the elements in it that have a
// `drawable` attribute are taken once a frame. The page draws those.
const SHOWN = $.symbol('shown');
class ElementImage {
  constructor() { illegal(); }
  close() { if (!this?.[PICTURE]) throw new TypeError('Illegal invocation'); this[PICTURE].shot = null; }
}
tag(ElementImage, 'ElementImage');
const frozenList = (init, what) => {
  if (init === undefined) return Object.freeze([]);
  if (init === null || typeof init !== 'object') throw new TypeError(`Failed to read the '${what}' property: The provided value cannot be converted to a sequence.`);
  const l = [...init];
  for (const e of l) if (!$.isNode(e) || $.kind(e) !== 1) throw new TypeError(`Failed to read the '${what}' property: Failed to convert value to 'Element'.`);
  return Object.freeze(l);
};
const listEvent = (name, key) => {
  const cls = { [name]: class extends Event {
    constructor(type, init) { need(1, arguments, `construct '${name}'`); super(type, init); hide(this, SHOWN, frozenList(init?.[key], key)); }
    get [key]() { const l = this?.[SHOWN]; if (!l) throw new TypeError('Illegal invocation'); return l; }
  } }[name];
  Object.defineProperty(cls.prototype, key, { enumerable: true });
  tag(cls, name);
  return cls;
};
const CanvasPaintEvent = listEvent('CanvasPaintEvent', 'changedElements');
const ElementGeometryUpdateEvent = listEvent('ElementGeometryUpdateEvent', 'elements');

// What a canvas keeps of its elements: the last pictures of them, where the
// page put them, whether it asked for a paint event, and numbers for workers.
const elementsOf = c => (c.elements ??= { mark: `${K.now()}-${Math.random()}`, shots: new Map(), moves: new Map(), asked: false, keys: new Map(), told: [] });
let drawTurn = 0;
const drawnCanvases = new Set();
const upFrom = e => $.parent(e) ?? ($.kind(e) === 11 ? $.hostOf(e) : null);
// The same in the tree that shows: a slot is around what is put in it.
const shownFrom = e => {
  const p = $.parent(e);
  if (!p) return $.kind(e) === 11 ? $.hostOf(e) : null;
  return $.kind(p) === 1 && $.shadow(p, false) ? slotOf(e) : p;
};
const isDrawing = n => $.name(n) === 'canvas' && $.isNode(n) && lc($.attr(n, 'content') ?? '') === 'drawable' && n instanceof G.HTMLCanvasElement;
// The canvas that n is drawable in, or null.
const canvasAround = n => {
  if (!$.isNode(n) || $.kind(n) !== 1 || $.attr(n, 'drawable') === null || !$.connected(n)) return null;
  for (let e = shownFrom(n); e; e = shownFrom(e)) if ($.kind(e) === 1 && isDrawing(e)) return e;
  return null;
};
const inDrawing = e => { for (e = shownFrom(e); e; e = shownFrom(e)) if ($.kind(e) === 1 && isDrawing(e)) return true; return false; };
const ofCanvas = (el, n, what) => {
  if (!$.isNode(n) || $.kind(n) !== 1) throw new TypeError(`${what}: parameter 1 is not of type 'Element'.`);
  if (!el || !$.connected(el) || canvasAround(n) !== el) fail('InvalidStateError', `${what}: The element is not a drawable descendant of a canvas with content=drawable.`);
};
// The picture that an element or an ElementImage stands for on canvas c.
const shotOf = (c, x, what) => {
  if (x?.[PICTURE]) {
    const { shot, mark } = x[PICTURE];
    if (!shot) fail('InvalidStateError', `${what}: The ElementImage is closed.`);
    if (!c.elements || mark !== c.elements.mark) fail('InvalidStateError', `${what}: The ElementImage is of another canvas.`);
    return shot;
  }
  if (!$.isNode?.(x) || $.kind(x) !== 1) throw new TypeError(`${what}: The provided value is not of type '(Element or ElementImage)'.`);
  ofCanvas(c.el, x, what);
  const shot = c.elements?.shots.get(x);
  if (!shot) fail('InvalidStateError', `${what}: The element was not painted yet.`);
  return shot;
};
// The bitmaps that frames in the picture show. What the page must not read is
// left out: frames of other sites, and canvases and videos with their pictures.
const framePictures = (live, k) => {
  const l = [], held = [];
  for (const el of live ?? []) {
    const name = $.name(el);
    if (name === 'canvas' && !canvasOf(el).clean || name === 'video' && el[MOVIE] && !el[MOVIE].clean) l.push(el, -1);
    if (name !== 'iframe') continue;
    let inner = null;
    for (const f of frames.values()) if (f.el === el) inner = f[INNER];
    const p = inner && K.frameDocument(el) ? inner.paintPage?.(k) : null;
    l.push(el, p ? p.id : -1); held.push(p);
  }
  return [l, held];
};
K.paintPage = k => {
  const [vw, vh] = vpIn(), w = Math.max(1, Math.round(vw * k)), h = Math.max(1, Math.round(vh * k));
  if (w > 32767 || h > 32767 || w * h > ROOM) return null;
  const pixels = {}, id = $.bitmap(w, h, undefined, pixels), live = $.pageLive();
  const [l, held] = framePictures(live, k);
  $.pagePaint(null, id, 0, 0, k, l);
  return { id, pixels, held };
};
const paintedAt = (node, ink, k, live, under) => {
  const x = Math.floor(ink[0] * k + 0.001), y = Math.floor(ink[1] * k + 0.001);
  const w = Math.max(1, Math.ceil((ink[0] + ink[2]) * k - 0.001) - x), h = Math.max(1, Math.ceil((ink[1] + ink[3]) * k - 0.001) - y);
  if (w > 32767 || h > 32767 || w * h > ROOM) return null;
  const before = $.drawsContent(), pixels = {}, id = $.bitmap(w, h, undefined, pixels);
  under?.(id, x, y, w, h);
  const [l] = framePictures(live, k);
  const sum = $.drawnPaint(node, id, x / k, y / k, k, l, !!under);
  $.drawsContent(false, $.drawsContent() - before);
  return { id, pixels, w, h, x, y, k, sum };
};
const BLENDS = { __proto__: null, 'plus-lighter': ops.indexOf('lighter') };
for (const o of ops.slice(ops.indexOf('multiply'), ops.indexOf('clear'))) BLENDS[o] = ops.indexOf(o);
// Take the picture of a node, or keep the last one if it is still the same.
const takeShot = (c, node, last, size) => {
  const b = $.drawnBox(node);
  if (!b) return null;
  const [w, h, ix, iy, iw, ih, cw, ch, zoom, items, writes, live, ...own] = b;
  if (!cw || !ch) return null;
  const k = size ?? Math.min(8, Math.max(1, G.devicePixelRatio || 1, c.w / cw, c.h / ch));
  const empty = !iw || !ih;
  const p = empty ? null : paintedAt(node, [ix, iy, iw, ih], k, live);
  const sum = [w, h, ix, iy, iw, ih, items, writes, ...own, p?.sum].join(' ');
  const version = $.drawsContent(true);
  if (last && last.sum === sum) { last.version = version; last.mark = K.drawnMark(); last.p = p; last.other = null; last.cw = cw; last.ch = ch; return last; }
  return { node, w, h, ink: [ix, iy, iw, ih], cw, ch, zoom, k, live, p, sum, version, mark: K.drawnMark(), clean: true,
    blend: BLENDS[$.style(node, 'mix-blend-mode')] ?? 0, backdrop: $.style(node, 'backdrop-filter') !== 'none' };
};
const holdsIt = (e, n) => { for (; e; e = shownFrom(e)) if (e === n) return true; return false; };
const deepOrder = n => { const l = []; for (let e = n; e; ) { l.push(e); const p = $.parent(e); if (p) { e = p; continue; } e = upFrom(e); if (e) l.push(null); } return l.reverse(); };
// Is a before b in the tree, with shadow trees before the children of their hosts?
const isBefore = (a, b) => {
  const p = deepOrder(a), q = deepOrder(b);
  for (let i = 0; ; i++) {
    if (i >= p.length) return true;
    if (i >= q.length) return false;
    if (p[i] === q[i]) continue;
    if (p[i] === null || q[i] === null) return p[i] === null;
    return $.order(p[i], q[i]) < 0;
  }
};
let drawnSeen = '';
// A number that changes with what the page and its frames show, or false.
K.drawnMark = () => { let v = $.drawsContent(); if (v !== false) for (const f of K.childFrames?.() ?? []) v += ` ${f.drawnMark?.()}`; return v; };
K.drawnChanged = () => { const v = K.drawnMark(); return v !== false && v !== drawnSeen || [...drawnCanvases].some(el => elementsOf(canvasOf(el)).asked); };
// Pictures and paint events, from the innermost canvas out.
K.tellDrawn = () => {
  if ($.drawsContent() === false && !drawnCanvases.size) return false;
  if (reels.length) runPictures();
  // the elements that a canvas in them was told to paint: they count as changed
  const told = [];
  for (const f of [...frames.values()]) { const inner = f[INNER]; if (inner?.tellDrawn?.() || inner?.drawnTold) { inner.drawnTold = false; told.push(f.el); } }
  if (!told.length && !K.drawnChanged()) return false;
  if ($.freshHighlights()) K.paintHighlights();
  const all = $.drawnList(), inside = new Map();
  for (let i = 0; i < all.length; i += 2) { inside.set(all[i], all[i + 1]); drawnCanvases.add(all[i]); }
  const canvases = [...drawnCanvases].filter(el => { if ($.connected(el)) return true; drawnCanvases.delete(el); return false; });
  canvases.sort((a, b) => (a === b ? 0 : isBefore(a, b) ? 1 : -1));
  const fires = new Set(canvases.filter(el => elementsOf(canvasOf(el)).asked));
  for (const el of fires) elementsOf(canvasOf(el)).asked = false;
  drawnSeen = K.drawnMark();
  for (const el of canvases) {
    const c = canvasOf(el), held = elementsOf(c);
    if (!isDrawing(el) && held.shots.size) { for (const n of held.shots.keys()) $.drawnPlace(n, undefined, 0); held.shots.clear(); }
    const nodes = inside.get(el) ?? [], shots = new Map(), changed = [];
    for (const n of nodes) {
      const last = held.shots.get(n), s = takeShot(c, n, last);
      if (!s) continue;
      shots.set(n, s);
      if (s !== last || told.some(e => holdsIt(e, n))) changed.push(n);
    }
    let gone = false;
    for (const n of held.shots.keys()) if (!shots.has(n)) { gone = true; $.drawnPlace(n, undefined, 0); }
    held.shots = shots;
    if (fires.has(el) || changed.length || gone) { told.push(el); fire(el, new CanvasPaintEvent('paint', { changedElements: changed })); $.checkpoint(); }
  }
  if (reels.length) followPictures(canvases);
  if (told.length && K.frameParent) { K.drawnTold = true; K.frameParent.frameSoon?.(); }
  return told.length > 0;
};
// Animated pictures in the elements make a frame whenever they change.
let pictureTimer = 0;
const followPictures = canvases => {
  const live = canvases.some(el => { for (const s of elementsOf(canvasOf(el)).shots.values()) if (s.live?.some(n => $.name(n) === 'img')) return true; return false; });
  if (!live || pictureTimer) return;
  let due = Infinity;
  for (const l of reels) { const r = l.deref()?.[REEL]; if (r && r.due >= 0) due = Math.min(due, r.start + r.due - K.now()); }
  if (due === Infinity) return;
  pictureTimer = setTimeout(() => { pictureTimer = 0; runPictures(); K.frameSoon(); }, Math.max(1, Math.ceil(due)));
};
// Where a node is on the canvas, as a matrix of its own layout's units, what
// part of it is there, and its place among those under the pointer.
// Does the element of a picture still look like it?
const stillSame = s => {
  const version = $.drawsContent(true);
  if (s.version === version) return true;
  const c = canvasOf(canvasAround(s.node)), now = takeShot(c, s.node, s, s.k);
  if (now !== s) return false;
  s.version = version;
  return true;
};
const nineOf = ({ m }) => [m[0], m[1], m[3], m[4], m[5], m[7], m[12], m[13], m[15]];
const isPlain = ({ m }) => m.every((v, i) => v === (i % 5 ? 0 : 1));
// g: { matrix, clip, keep }, each only if it was told; null for no place at all
const placeNode = (c, n, g) => {
  const held = elementsOf(c), was = held.moves.get(n);
  if (!g) { held.moves.delete(n); $.drawnPlace(n, was && !isPlain(was.matrix) ? null : undefined, 0, null); return; }
  const matrix = g.matrix ?? was?.matrix ?? { m: IDENTITY.slice(), is2D: true };
  held.moves.set(n, { matrix });
  const same = (was?.matrix.m ?? IDENTITY).every((v, i) => v === matrix.m[i]);
  $.drawnPlace(n, same ? undefined : isPlain(matrix) ? null : nineOf(matrix), was && g.keep ? undefined : ++drawTurn, g.clip);
};
// What a canvas that was handed over did to the places of elements is told in
// a task.
const tellMove = (c, x, g, handed) => {
  if (c.el) {
    const n = x?.[PICTURE] ? x[PICTURE].shot.node : x;
    if (!handed) { placeNode(c, n, g); return; }
    const held = elementsOf(c);
    if (!held.told.length) queueTask(() => { const l = held.told; held.told = []; movedElements(c, l); });
    held.told.push([n, g]);
  } else if (c.sink) {
    if (!c.moved) { c.moved = []; queueTask(() => { const l = c.moved; c.moved = null; toOther(c.sink, { root: ['moved', JSON.stringify(l)], list: [], ports: [] }); }); }
    c.moved.push([x[PICTURE].key, g]);
  }
};
const movedElements = (c, l) => {
  const seen = new Set();
  for (const [n, g] of l) { if (canvasAround(n) !== c.el) continue; placeNode(c, n, g); seen.add(n); }
  if (seen.size) fire(c.el, new ElementGeometryUpdateEvent('elementgeometryupdate', { elements: [...seen] }));
};
K.canvasMoved = (c, json) => {
  const nodes = new Map(), l = [];
  for (const [n, k] of elementsOf(c).keys) nodes.set(k, n);
  for (const [key, g] of JSON.parse(json)) if (nodes.has(key)) l.push([nodes.get(key), g]);
  movedElements(c, l);
};
const drawnCanvas = (o, what) => {
  const c = o instanceof OffscreenCanvas ? o[CV] : canvasOf(o);
  if (o instanceof OffscreenCanvas && !c.el && !c.sink) fail('InvalidStateError', `${what}: The OffscreenCanvas shows on no canvas element.`);
  return c;
};
const geometryMethods = name => {
  const says = f => `Failed to execute '${f}' on '${name}'`;
  return {
    getElementImageDefaultSize(image) {
      const what = says('getElementImageDefaultSize');
      need(1, arguments, `'getElementImageDefaultSize' on '${name}'`);
      const c = drawnCanvas(this, what), s = shotOf(c, image, what);
      return { width: s.w * c.w / s.cw, height: s.h * c.h / s.ch };
    },
    updateElementGeometry(element, geometry = undefined) {
      const what = says('updateElementGeometry');
      need(1, arguments, `'updateElementGeometry' on '${name}'`);
      const c = drawnCanvas(this, what);
      if (element?.[PICTURE]) shotOf(c, element, what); else ofCanvas(c.el, element, what);
      const { canvasClip, canvasTransform, preserveHitTestOrder } = dictionary(geometry, 'ElementGeometryInit'), g = { keep: !!preserveHitTestOrder };
      if (canvasClip !== undefined) {
        const { x = 0, y = 0, width = 0, height = 0 } = dictionary(canvasClip, 'DOMRectInit'), [l, t, w, h] = [x, y, width, height].map(Number);
        g.clip = [Math.min(l, l + w), Math.min(t, t + h), Math.max(l, l + w), Math.max(t, t + h)];
      }
      if (canvasTransform !== undefined) g.matrix = matrixFromInit(canvasTransform);
      tellMove(c, element, g, this instanceof OffscreenCanvas);
    },
    clearElementGeometry(element) {
      const what = says('clearElementGeometry');
      need(1, arguments, `'clearElementGeometry' on '${name}'`);
      const c = drawnCanvas(this, what);
      if (element?.[PICTURE]) shotOf(c, element, what); else ofCanvas(c.el, element, what);
      tellMove(c, element, null, this instanceof OffscreenCanvas);
    },
  };
};
const keyForHere = (held, n) => { let k = held.keys.get(n); if (!k) held.keys.set(n, k = held.keys.size + 1); return k; };
if (G.HTMLCanvasElement) {
  wordAttr(G.HTMLCanvasElement.prototype, 'content', 'content', { words: ['fallback', 'drawable'], missing: 'fallback', invalid: 'fallback' });
  onHandlers(G.HTMLCanvasElement.prototype, ['paint', 'elementgeometryupdate']);
  mixIn(G.HTMLCanvasElement, {
    requestPaint() { const c = canvasOf(this); drawnCanvases.add(this); elementsOf(c).asked = true; scheduleFrame(); },
    captureElementImage(element) {
      const what = "Failed to execute 'captureElementImage' on 'HTMLCanvasElement'";
      need(1, arguments, "'captureElementImage' on 'HTMLCanvasElement'");
      const c = canvasOf(this);
      if (element?.[PICTURE]) throw new TypeError(`${what}: parameter 1 is not of type 'Element'.`);
      const shot = shotOf(c, element, what), held = elementsOf(c), o = Object.create(ElementImage.prototype);
      hide(o, PICTURE, { shot, mark: held.mark, key: keyForHere(held, element) });
      return o;
    },
    getElementTransform(element) {
      const what = "Failed to execute 'getElementTransform' on 'HTMLCanvasElement'";
      need(1, arguments, "'getElementTransform' on 'HTMLCanvasElement'");
      ofCanvas(this, element, what);
      const m = canvasOf(this).elements?.moves.get(element)?.matrix;
      return newMatrix(DOMMatrix, m ? { m: m.m.slice(), is2D: m.is2D } : { m: IDENTITY.slice(), is2D: true });
    },
    ...geometryMethods('HTMLCanvasElement'),
  });
  Object.defineProperty(G.HTMLElement.prototype, 'drawable', { get() { return $.attr(this, 'drawable') !== null; }, set(v) { if (v) this.setAttribute('drawable', ''); else this.removeAttribute('drawable'); }, enumerable: true, configurable: true });
}
mixIn(OffscreenCanvas, geometryMethods('OffscreenCanvas'));

const drawElementImage = function (name) {
  return { drawElementImage(image, ...l) {
    const what = `Failed to execute 'drawElementImage' on '${name}'`, c = ctxOf(this), at = c.canvas;
    need(3, arguments, `'drawElementImage' on '${name}'`);
    let opts = {};
    if (l.length % 2 && l.length !== 1 || l.length > 8) opts = dictionary(l.length > 8 ? l[8] : l.pop(), 'DrawElementImageOptions');
    if (l.length > 8) l.length = 8;
    if (l.length % 2) throw new TypeError(`${what}: Valid arities are: [3, 5, 7, 9], but ${l.length + 1} arguments provided.`);
    const n = l.map(Number);
    const s = shotOf(drawnCanvas(c.owner, what), image, what);
    if (!finite(n)) return;
    // the sizes of the picture in the canvas's units
    const gx = at.w / s.cw, gy = at.h / s.ch, W = s.w * gx, H = s.h * gy;
    let sx = 0, sy = 0, sw = W, sh = H, dx, dy, dw = W, dh = H;
    if (n.length === 2) [dx, dy] = n;
    else if (n.length === 4) [dx, dy, dw, dh] = n;
    else { [sx, sy, sw, sh, dx, dy] = n; dw = sw; dh = sh; if (n.length === 8) [, , , , , , dw, dh] = n; }
    if (sw < 0) { sx += sw; sw = -sw; }
    if (sh < 0) { sy += sh; sh = -sh; }
    if (dw < 0) { dx += dw; dw = -dw; }
    if (dh < 0) { dy += dh; dh = -dh; }
    if (!sw || !sh || !dw || !dh || at.id < 0) return;
    const kx = dw / sw, ky = dh / sh, m = c.s.m;
    if (!opts.preserveElementGeometry) {
      // in the units of the element's own styles
      const ux = gx * s.zoom, uy = gy * s.zoom;
      const t = times(times([1 / ux, 0, 0, 1 / uy, 0, 0], m), times([kx, 0, 0, ky, dx - sx * kx, dy - sy * ky], [ux, 0, 0, uy, 0, 0]));
      tellMove(at, image, { matrix: { m: six(t), is2D: true }, clip: n.length > 4 ? [sx / ux, sy / uy, (sx + sw) / ux, (sy + sh) / uy] : null }, c.owner instanceof OffscreenCanvas);
    }
    const u = undo(m);
    if (!u || !s.p) return;
    if (!s.clean) at.clean = false;
    // As sharp as it is drawn, if the element still looks like that.
    let p = s.p;
    const k = Math.min(8, Math.max(kx * gx * Math.hypot(m[0], m[1]), ky * gy * Math.hypot(m[2], m[3])));
    if (s.node && k > 0) {
      // Canvases and videos in it show what they do now, unless a page kept this picture of them.
      if (!image[PICTURE] && s.live && s.mark !== K.drawnMark() && s.version === $.drawsContent(true)) { s.mark = K.drawnMark(); s.p = p = paintedAt(s.node, s.ink, s.p.k, s.live) ?? p; s.other = null; }
      if (Math.abs(k - p.k) > 1e-6) {
        if (s.other && Math.abs(s.other.k - k) < 1e-6) p = s.other;
        else if (canvasAround(s.node) && (!s.live || s.mark === K.drawnMark()) && stillSame(s)) p = s.other = paintedAt(s.node, s.ink, k, s.live) ?? p;
      }
    }
    const fx = p.k / (kx * gx), fy = p.k / (ky * gy);
    let x0 = p.x / p.k * gx, y0 = p.y / p.k * gy, x1 = (p.x + p.w) / p.k * gx, y1 = (p.y + p.h) / p.k * gy;
    if (n.length > 4) { x0 = Math.max(x0, sx); y0 = Math.max(y0, sy); x1 = Math.min(x1, sx + sw); y1 = Math.min(y1, sy + sh); }
    else {
      // whole pixels of the picture, as an element is painted
      const right = Math.round(s.w * p.k) / p.k * gx, bottom = Math.round(s.h * p.k) / p.k * gy;
      x0 = Math.max(x0, 0); y0 = Math.max(y0, 0); x1 = Math.min(x1, right); y1 = Math.min(y1, bottom);
    }
    if (x1 <= x0 || y1 <= y0) return;
    const ox = dx - sx * kx, oy = dy - sy * ky;
    // The element's own blend mode is one with the canvas, and what filters its
    // backdrop sees the canvas there.
    let op = ops.indexOf(c.s.op) || s.blend;
    if (s.backdrop && s.node && !ops.indexOf(c.s.op) && c.s.alpha === 1 && at.clean && canvasAround(s.node) && stillSame(s)) {
      const seen = paintedAt(s.node, s.ink, p.k, s.live, (id, x, y, w, h) => $.draw(id, [0, 0, 0, 1, w, 0, 1, w, h, 1, 0, h, 4],
        [4, 1, 0, 0, ...times(m, [1 / fx, 0, 0, 1 / fy, ox + x / fx, oy + y / fy]), at.id, 0, 0, 1, 0, 0, at.w, at.h, 1], [], [], []));
      if (seen) { p = seen; op = 0; }
    }
    const cut = [x0 / gx * p.k - p.x, y0 / gy * p.k - p.y, x1 / gx * p.k - p.x, y1 / gy * p.k - p.y];
    const left = Math.max(0, Math.floor(cut[0] + 1e-6)), top = Math.max(0, Math.floor(cut[1] + 1e-6));
    drawCanvas(c, box(m, ox + x0 * kx, oy + y0 * ky, (x1 - x0) * kx, (y1 - y0) * ky),
      [4, c.s.alpha, op, 0, ...times([fx, 0, 0, fy, -ox * fx - p.x, -oy * fy - p.y], u), p.id, 0, 0, c.s.smooth ? 1 : 0, left, top,
        Math.min(p.w, Math.ceil(cut[2] - 1e-6)) - left, Math.min(p.h, Math.ceil(cut[3] - 1e-6)) - top, 1], [], shadowOf(c.s), p);
  } };
};
mixIn(CanvasRenderingContext2D, drawElementImage('CanvasRenderingContext2D'));
mixIn(OffscreenCanvasRenderingContext2D, drawElementImage('OffscreenCanvasRenderingContext2D'));

// An ElementImage moves to a worker with its pixels.
CLONES.ElementImage = [v => {
  const { shot, mark, key } = v[PICTURE];
  if (!shot) notCloned('An ElementImage is closed and could not be transferred.');
  const { w, h, ink, cw, ch, zoom, p, clean, blend } = shot;
  let pixels = '';
  if (p) { const b = $.buffer(p.w * p.h * 4, ArrayBuffer.prototype); $.getPixels(p.id, b, p.w, [0, 0, 0, 0, p.w, p.h]); pixels = $.latin1(b, 0, p.w * p.h * 4); }
  return [JSON.stringify({ mark, key, w, h, ink, cw, ch, zoom, clean, blend, p: p && { w: p.w, h: p.h, x: p.x, y: p.y, k: p.k } }), pixels];
}, ([json, d]) => {
  const { mark, key, p, ...shot } = JSON.parse(json);
  if (p) {
    p.pixels = {}; p.id = $.bitmap(p.w, p.h, undefined, p.pixels);
    const b = $.buffer(p.w * p.h * 4, ArrayBuffer.prototype);
    $.unlatin1(d, b);
    $.putPixels(p.id, b, p.w, [0, 0, 0, 0, p.w, p.h]);
  }
  const o = Object.create(ElementImage.prototype);
  hide(o, PICTURE, { shot: { ...shot, p }, mark, key });
  return o;
}];
