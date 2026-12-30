// ------------------------------------------------------------- SVG elements
const SVGP = $.symbol('svg part');
// An SVG value object: a class whose instances hold what they stand for.
const svgPart = (cls, name) => { cls.prototype.constructor = cls; return tag(cls, name); };
const newPart = (cls, s) => { const o = Object.create(cls.prototype); hide(o, SVGP, s); return o; };
const svgOf = o => { const s = o !== null && typeof o === 'object' ? o[SVGP] : undefined; if (!s) throw new TypeError('Illegal invocation'); return s; };
const readonlyPart = () => fail('NoModificationAllowedError', 'The object is read-only.');
const svg_finite = (v, what) => { v = +v; if (!Number.isFinite(Math.fround(v))) throw new TypeError(`${what}: The provided float value is non-svg_finite.`); return v; };

// ---------------------------------------------------------------- numbers
const LENGTH_UNITS = ['', '', '%', 'em', 'ex', 'px', 'cm', 'mm', 'in', 'pt', 'pc'];
const LENGTH = /^\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)(%|[a-z]+)?\s*$/i;
const viewportOf = n => {
  for (let p = $.parent(n); p && $.kind(p) === 1; p = $.parent(p)) if ($.name(p) === 'svg' && $.ns(p) === 1) { const v = viewBoxOf(p); return v ? [v[2], v[3]] : [svgSize(p, 'width'), svgSize(p, 'height')]; }
  return [svgSize(n, 'width'), svgSize(n, 'height')];
};
// How large the inside of an <svg> is. One without a box says so itself.
const svgSize = (n, k) => {
  const x = k === 'width', m = $.metrics(n);
  // The metrics of the document's root are those of the window.
  if (m && $.ns(n) === 1 && $.name(n) === 'svg' && n === docOf(n).documentElement) { const v = parseFloat($.style(n, k)); if (v >= 0) return v; }
  if (m && (m[0] || m[1])) return m[x ? 0 : 1];
  const kind = $.ns(n) === 1 && $.name(n) === 'svg' && svgLengthTypes.get(G.SVGSVGElement)?.get(k);
  if (kind) {
    const [v, u] = kind.read(n);
    if (u !== '%' || isInnerViewport(n)) return v * unitSize(n, u, kind.way);
  }
  return m ? m[x ? 0 : 1] : x ? 300 : 150;
};
// What 100% is, along x, y or neither.
const percentOf = (n, way) => { const [w, h] = viewportOf(n); return way === 'x' ? w : way === 'y' ? h : Math.sqrt((w * w + h * h) / 2); };
const svgLengthUnit = u => u === '' || u === '%' || CSSV.UNITS[u]?.[0] === 'length';
const unitSize = (n, u, way) => {
  if (!u || u === 'px') return 1;
  if (u === '%') return n ? percentOf(n, way) / 100 : 1;
  const unit = CSSV.UNITS[u];
  if (!unit || unit[0] !== 'length') return 1;
  if (unit[1]) return unit[1];
  if (!n || !$.connected(n)) {
    if (u === 'em') return 16;
    if (u === 'ex') return 8;
    n = G.document.documentElement;
    if (!n) return 1;
  }
  return COMPUTED.contextOf(n,'').unit(u) ?? 1;
};
// Six significant digits, including for very small values. Rounding
// to six decimal places would turn a nonzero angle or length into zero.
const svgNumberText = v => {
  if (!v) return '0';
  const rounded = Number(Math.fround(v).toPrecision(6));
  if (Math.abs(rounded) >= 1e-4 && Math.abs(rounded) < 1e6) return String(rounded);
  return rounded.toExponential().replace(/e([+-])(\d)$/, (_, sign, digit) => 'e' + sign + '0' + digit);
};
const svgLengthText = ([v, u]) => svgNumberText(v) + (u || '');
class SVGLength {
  constructor() { illegal(); }
  get unitType() { const i = LENGTH_UNITS.indexOf(lc(svgOf(this).get()[1] || ''), 1); return i < 0 ? 0 : i; }
  get value() { const s = svgOf(this), [v, u] = s.get(); return Math.fround(v * unitSize(s.n, lc(u || ''), s.way)); }
  set value(v) { const s = svgOf(this); let u = s.get()[1]; if (/^cq/i.test(u)) u = ''; s.put([svg_finite(v, 'SVGLength.value') / unitSize(s.n, lc(u || ''), s.way), u]); }
  get valueInSpecifiedUnits() { return Math.fround(svgOf(this).get()[0]); }
  set valueInSpecifiedUnits(v) { const s = svgOf(this); s.put([svg_finite(v, 'SVGLength.valueInSpecifiedUnits'), s.get()[1]]); }
  get valueAsString() { return svgLengthText(svgOf(this).get()); }
  set valueAsString(t) { const s = svgOf(this), m = LENGTH.exec(str(t)); if (!m || !svgLengthUnit(lc(m[2] || ''))) fail('SyntaxError', `The value provided ('${t}') is invalid.`); s.put([+m[1], lc(m[2] || '')]); }
  newValueSpecifiedUnits(u, v) { need(2, arguments, "newValueSpecifiedUnits"); const s = svgOf(this); u = toUShort(u); v = svg_finite(v, 'newValueSpecifiedUnits'); if (!(u >= 1 && u <= 10)) fail('NotSupportedError', 'Cannot set value with unknown or invalid units.'); s.put([v, LENGTH_UNITS[u]]); }
  convertToSpecifiedUnits(u) { need(1, arguments, "convertToSpecifiedUnits"); const s = svgOf(this); if (!(u >= 1 && u <= 10)) fail('NotSupportedError', 'Cannot convert to unknown or invalid units.'); const px = this.value; s.put([px / unitSize(s.n, LENGTH_UNITS[u], s.way), LENGTH_UNITS[u]]); }
}
const constants = (C, names) => names.forEach((n, i) => { for (const o of [C, C.prototype]) Object.defineProperty(o, n, { value: i, enumerable: true }); });
constants(SVGLength, ['SVG_LENGTHTYPE_UNKNOWN', 'SVG_LENGTHTYPE_NUMBER', 'SVG_LENGTHTYPE_PERCENTAGE', 'SVG_LENGTHTYPE_EMS', 'SVG_LENGTHTYPE_EXS', 'SVG_LENGTHTYPE_PX', 'SVG_LENGTHTYPE_CM', 'SVG_LENGTHTYPE_MM', 'SVG_LENGTHTYPE_IN', 'SVG_LENGTHTYPE_PT', 'SVG_LENGTHTYPE_PC']);
svgPart(SVGLength, 'SVGLength');
// Something with a value of its own, which may be in a list: `save` then
// tells the list. A new one given to a list is what the list holds after it.
const heldPart = (C, v, save, more) => {
  const s = { ...more, v, save, get: () => s.v, put(x) { if (s.save === readonlyPart) readonlyPart(); s.v = x; s.save?.(); } };
  return newPart(C, s);
};
class SVGNumber { constructor() { illegal(); } get value() { return svgOf(this).get(); } set value(v) { svgOf(this).put(Math.fround(svg_finite(v, 'SVGNumber.value'))); } }
svgPart(SVGNumber, 'SVGNumber');
// Keep the specified value and unit together. A marker also distinguishes
// auto orientations from a literal angle of zero.
const angleSuffix = ['turn', '', 'deg', 'rad', 'grad'];
const angleScale = [360, 1, 1, 180 / Math.PI, 0.9];
const svgFloat = v => Math.fround(Math.max(-3.4028234663852886e38, Math.min(3.4028234663852886e38, v)));
const angleValue = (v, u = 1, type = 2) => ({v:svgFloat(v), u, type});
const readAngle = text => {
  if (text === 'auto' || text === 'auto-start-reverse') return angleValue(0,1,text === 'auto' ? 1 : 3);
  const m = LENGTH.exec(text), unit = m && angleSuffix.indexOf(m[2] || '');
  return m && unit >= 0 && Number.isFinite(+m[1]) ? angleValue(+m[1],unit) : null;
};
const angleDegrees = a => a.v * angleScale[a.u];
const angleText = a => svgNumberText(a.v) + angleSuffix[a.u];
const checkedAngleUnit = u => {
  u = toUShort(u);
  if (!u || u >= angleSuffix.length) fail('NotSupportedError', 'Invalid angle unit');
  return u;
};
class SVGAngle {
  constructor() { illegal(); }
  get unitType() { return svgOf(this).get().u; }
  get value() { return svgFloat(angleDegrees(svgOf(this).get())); }
  set value(v) {
    const s = svgOf(this), u = s.get().u;
    s.put(angleValue(svg_finite(v, 'SVGAngle.value') / angleScale[u],u));
  }
  get valueInSpecifiedUnits() { return svgOf(this).get().v; }
  set valueInSpecifiedUnits(v) {
    const s = svgOf(this);
    s.put(angleValue(svg_finite(v, 'SVGAngle.valueInSpecifiedUnits'),s.get().u));
  }
  get valueAsString() { return angleText(svgOf(this).get()); }
  set valueAsString(t) {
    const s = svgOf(this), a = readAngle(str(t).trim());
    if (!a || !a.u) fail('SyntaxError', 'Invalid angle');
    s.put(a);
  }
  newValueSpecifiedUnits(u, v) {
    need(2, arguments, 'newValueSpecifiedUnits');
    const s = svgOf(this);
    u = toUShort(u);
    v = svg_finite(v, 'newValueSpecifiedUnits');
    s.put(angleValue(v,checkedAngleUnit(u)));
  }
  convertToSpecifiedUnits(u) {
    need(1, arguments, 'convertToSpecifiedUnits');
    const s = svgOf(this), unit = checkedAngleUnit(u);
    s.put(angleValue(angleDegrees(s.get()) / angleScale[unit],unit));
  }
}
constants(SVGAngle, ['SVG_ANGLETYPE_UNKNOWN', 'SVG_ANGLETYPE_UNSPECIFIED', 'SVG_ANGLETYPE_DEG', 'SVG_ANGLETYPE_RAD', 'SVG_ANGLETYPE_GRAD']);
svgPart(SVGAngle, 'SVGAngle');

// Places, boxes and matrices of drawings. Unlike those of CSS they take
// finite numbers only.
const svgMember = (C, names, one, round) => names.forEach((k, i) => Object.defineProperty(C.prototype, k, { configurable: true, enumerable: true,
  get: { get() { return svgOf(this).get()[i]; } }.get,
  set: { set(v) { const s = svgOf(this), l = s.get().slice(); l[i] = round(svg_finite(v, one + '.' + k)); s.put(l, i); } }.set }));
class SVGPoint {
  constructor() { illegal(); }
  matrixTransform(m) {
    const [x, y] = svgOf(this).get();
    need(1, arguments, "'matrixTransform' on 'SVGPoint'");
    const [a, b, c, d, e, f] = svgSix(m);
    return svgPoint(a*x + c*y + e, b*x + d*y + f);
  }
}
svgPart(SVGPoint, 'SVGPoint'); svgMember(SVGPoint, ['x', 'y'], 'SVGPoint', Math.fround);
const svgPoint = (x, y) => heldPart(SVGPoint, [Math.fround(x), Math.fround(y)]);
class SVGRect { constructor() { illegal(); } }
svgPart(SVGRect, 'SVGRect'); svgMember(SVGRect, ['x', 'y', 'width', 'height'], 'SVGRect', Math.fround);
const svgRect = (...l) => heldPart(SVGRect, l.map(Math.fround));
const mulSix = ([a, b, c, d, e, f], [g, h, i, j, k, l]) => [a*g + c*h, b*g + d*h, a*i + c*j, b*i + d*j, a*k + c*l + e, b*k + d*l + f];
const sixOf = m => [m.a, m.b, m.c, m.d, m.e, m.f];
// The six numbers of a matrix that a page hands over.
const svgSix = m => {
  if (m === null || typeof m !== 'object') throw new TypeError("parameter 1 is not of type 'SVGMatrix'.");
  return m[SVGP] && m instanceof SVGMatrix ? svgOf(m).get() : sixOf(DOMMatrixReadOnly.fromMatrix(m));
};
const svgMatrix = l => heldPart(SVGMatrix, l);
const svgTurned = (m, by) => svgMatrix(mulSix(svgOf(m).get(), by));
class SVGMatrix {
  constructor() { illegal(); }
  flipX() { return svgTurned(this, [-1, 0, 0, 1, 0, 0]); }
  flipY() { return svgTurned(this, [1, 0, 0, -1, 0, 0]); }
  inverse() {
    const [a, b, c, d, e, f] = svgOf(this).get(), det = a*d - b*c;
    if (!det || !Number.isFinite(det)) fail('InvalidStateError', "Failed to execute 'inverse' on 'SVGMatrix': The matrix is not invertible.");
    return svgMatrix([d/det, -b/det, -c/det, a/det, (c*f - d*e)/det, (b*e - a*f)/det]);
  }
  multiply(m = {}) { svgOf(this); return svgTurned(this, svgSix(m)); }
  rotate(angle) { svgOf(this); need(1, arguments, "'rotate' on 'SVGMatrix'"); return svgTurned(this, sixOf(transformMatrix(['rotate', [svg_finite(angle, 'angle')]]))); }
  rotateFromVector(x, y) {
    svgOf(this); need(2, arguments, "'rotateFromVector' on 'SVGMatrix'");
    x = svg_finite(x, 'x'); y = svg_finite(y, 'y');
    if (!x || !y) fail('InvalidAccessError', "Failed to execute 'rotateFromVector' on 'SVGMatrix': Arguments cannot be zero.");
    const l = Math.hypot(x, y);
    return svgTurned(this, [x/l, y/l, -y/l, x/l, 0, 0]);
  }
  scale(k) { svgOf(this); need(1, arguments, "'scale' on 'SVGMatrix'"); k = svg_finite(k, 'scaleFactor'); return svgTurned(this, [k, 0, 0, k, 0, 0]); }
  scaleNonUniform(x, y) { svgOf(this); need(2, arguments, "'scaleNonUniform' on 'SVGMatrix'"); return svgTurned(this, [svg_finite(x, 'scaleFactorX'), 0, 0, svg_finite(y, 'scaleFactorY'), 0, 0]); }
  skewX(angle) { svgOf(this); need(1, arguments, "'skewX' on 'SVGMatrix'"); return svgTurned(this, sixOf(transformMatrix(['skewX', [svg_finite(angle, 'angle')]]))); }
  skewY(angle) { svgOf(this); need(1, arguments, "'skewY' on 'SVGMatrix'"); return svgTurned(this, sixOf(transformMatrix(['skewY', [svg_finite(angle, 'angle')]]))); }
  translate(x, y) { svgOf(this); need(2, arguments, "'translate' on 'SVGMatrix'"); return svgTurned(this, [1, 0, 0, 1, svg_finite(x, 'x'), svg_finite(y, 'y')]); }
}
svgPart(SVGMatrix, 'SVGMatrix'); svgMember(SVGMatrix, ['a', 'b', 'c', 'd', 'e', 'f'], 'SVGMatrix', v => v);

// A list kept in an attribute: `read` makes its items, `text` prints them.
const ENTRY = $.symbol('list entry');
const svgList = (name, Item, make) => {
  const C = ({ [name]: class {
    constructor() { illegal(); }
    get numberOfItems() { return listNow(this).length; }
    get length() { return listNow(this).length; }
    clear() { listPut(this, []); }
    initialize(v) { need(1, arguments, "initialize"); const x = entry(this, v); listPut(this, [x]); return x; }
    getItem(i) { need(1, arguments, "getItem"); const l = listNow(this); i = toULong(i); if (i >= l.length) fail('IndexSizeError', `The index provided (${i}) is greater than or equal to the maximum bound (${l.length}).`); return l[i]; }
    insertItemBefore(v, i) { need(2, arguments, "insertItemBefore"); const l = listNow(this).slice(), x = entry(this, v); l.splice(Math.min(toULong(i), l.length), 0, x); listPut(this, l); return x; }
    replaceItem(v, i) { need(2, arguments, "replaceItem"); const l = listNow(this).slice(); i = toULong(i); if (i >= l.length) fail('IndexSizeError', 'The index provided is out of range.'); const x = entry(this, v); l[i] = x; listPut(this, l); return x; }
    removeItem(i) { need(1, arguments, "removeItem"); const l = listNow(this).slice(); i = toULong(i); if (i >= l.length) fail('IndexSizeError', 'The index provided is out of range.'); const [x] = l.splice(i, 1); listPut(this, l); return x; }
    appendItem(v) { need(1, arguments, "appendItem"); const x = entry(this, v); listPut(this, [...listNow(this), x]); return x; }
  } })[name];
  // What leaves a list is on its own again.
  const drop = (l, kept) => { if (Item !== String) for (const x of l) if (!kept?.includes(x)) { const s = svgOf(x); if (s.save !== readonlyPart) s.save = undefined; } };
  const listNow = o => {
    const s = svgOf(o);
    if (s.animated) {
      K.motionCheck();
      const sample = svgSamples.get(s.n)?.props.get(s.attr);
      if (sample) {
        if (s.t !== sample) {
          s.t = sample;
          s.items = make.sample ? make.sample(sample) : sample.list.map(([v,u]) => {
            const scale = unitSize(s.n,u,s.way);
            return lengthPart(scale ? [v/scale,u] : [v,''],s.n,s.way,readonlyPart);
          });
        }
        return s.items;
      }
    }
    const t = $.attr(s.n, s.attr);
    if (s.t !== t) { drop(s.items); s.t = t; s.items = t === null ? [] : make.read(t, s); }
    return s.items;
  };
  const listPut = (o, l) => {
    const s = svgOf(o);
    if (s.animated) readonlyPart();
    drop(s.items, l);
    s.items = l;
    s.t = l.map(make.text).join(s.attr === 'systemLanguage' ? ',' : make.sep || ' ');
    if (!l.length && Item === String) s.n.removeAttribute(s.attr);
    else s.n.setAttribute(s.attr, s.t);
  };
  const entry = (o, v) => {
    if (Item === String) return str(v);
    if (!(v instanceof Item)) throw new TypeError(`parameter 1 is not of type '${Item.name}'.`);
    const list = svgOf(o), save = () => listPut(o, listNow(o)), held = svgOf(v);
    if (list.animated) readonlyPart();
    listNow(o);
    if (held.save) return make.adopt(v, save, list);
    held.save = save;
    if (make.placed) make.placed(held, list);
    return v;
  };
  hide(C.prototype, Symbol.iterator, Array.prototype[Symbol.iterator]);
  svgPart(C, name);
  make.now = listNow; make.put = listPut;
  return (n, attr, way) => {
    const t = newPart(C, { n, attr, way, t: undefined, items: [] });
    return new Proxy(t, {
      get(o, k) { const i = indexKey(k); return i >= 0 ? listNow(o)[i] : Reflect.get(o, k, o === t ? t : o); },
      has(o, k) { const i = indexKey(k); return i >= 0 ? i < listNow(o).length : k in o; },
      ownKeys(o) { return [...listNow(o).keys()].map(String).concat(Reflect.ownKeys(o).filter(k => k !== SVGP)); },
      getOwnPropertyDescriptor(o, k) { const i = indexKey(k); if (i >= 0) { const l = listNow(o); return i < l.length ? { value: l[i], writable: true, enumerable: true, configurable: true } : undefined; } return k === SVGP ? undefined : Reflect.getOwnPropertyDescriptor(o, k); },
      set(o, k, v) { const i = indexKey(k); if (i >= 0) { o.replaceItem(v, i); return true; } return Reflect.set(o, k, v, o); },
    });
  };
};
const words = t => t.trim().split(/[\s,]+/).filter(Boolean);
const numberPart = (v,save) => heldPart(SVGNumber,v,save);
const numberMake = {
  text:x => String(svgOf(x).v),
  read:(t,s) => (svgTupleNumbers(t) || []).map(v => numberPart(v,s.animated ? readonlyPart : () => s.save())),
  sample:v => v.numbers.map(x => numberPart(x,readonlyPart)),
  adopt:(x,save) => numberPart(svgOf(x).v,save)
};
const lengthPart = (v, n, way, save) => heldPart(SVGLength, v, save, { n, way });
const lengthMake = {
  text:x => svgLengthText(svgOf(x).get()),
  read:(t,s) => {
    const l = words(t).map(w => LENGTH.exec(w));
    if (l.some(m => !m || !svgLengthUnit(lc(m[2] || '')))) return [];
    return l.map(m => lengthPart([+m[1], m[2] || ''],s.n,s.way,s.animated ? readonlyPart : () => s.save()));
  },
  placed:(x,s) => { x.n = s.n; x.way = s.way; },
  adopt:(x,save,s) => lengthPart(svgOf(x).get(),s.n,s.way,save)
};
const pointPart = (x,y,save) => heldPart(SVGPoint,[Math.fround(x),Math.fround(y)],save);
// An error anywhere leaves no points; half a point at the end is left out.
const POINT_NUMBER = /\s*([-+]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[-+]?\d+)?)\s*,?/iy;
const readPoints = t => {
  const out = [];
  let at = 0;
  for (;;) {
    POINT_NUMBER.lastIndex = at;
    const m = POINT_NUMBER.exec(t);
    if (!m) break;
    out.push(+m[1]);
    at = POINT_NUMBER.lastIndex;
  }
  return /^\s*$/.test(t.slice(at)) ? out : [];
};
const pointItems = (l,save) => {
  const out = [];
  for (let i=0; i+1<l.length; i+=2) out.push(pointPart(l[i],l[i+1],save));
  return out;
};
const pointMake = {
  sep:' ', text:p => svgOf(p).get().join(' '),
  read:(t,s) => pointItems(readPoints(t),s.animated ? readonlyPart : () => s.save()),
  sample:v => pointItems(v.points,readonlyPart),
  adopt:(p,save) => pointPart(...svgOf(p).get(),save)
};
const animatedList = l => {
  l[SVGP].animated = true;
  l[SVGP].save = readonlyPart;
  return l;
};
const listMaker = (name, Item, make) => {
  const f = svgList(name, Item, make);
  return (n, attr, way) => { const l = f(n, attr, way), s = l[SVGP]; s.save = () => { const t = s.items.map(make.text).join(make.sep || ' '); s.t = t; s.n.setAttribute(s.attr, t); }; return l; };
};
const numberList = listMaker('SVGNumberList', SVGNumber, numberMake), lengthList = listMaker('SVGLengthList', SVGLength, lengthMake), pointList = listMaker('SVGPointList', SVGPoint, pointMake);

// ------------------------------------------------------------- transforms
const TRANSFORMS = ['', 'matrix', 'translate', 'scale', 'rotate', 'skewX', 'skewY'];
const TRANSFORM_CALL = /\s*,?\s*(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/y;
const TRANSFORM_ARGS = { matrix: [6], translate: [1, 2], scale: [1, 2], rotate: [1, 3], skewX: [1], skewY: [1] };
const readTransform = t => {
  const out = []; TRANSFORM_CALL.lastIndex = 0;
  let at = 0;
  for (;;) { TRANSFORM_CALL.lastIndex = at; const m = TRANSFORM_CALL.exec(t); if (!m) break; at = TRANSFORM_CALL.lastIndex; const a = words(m[2].replace(/(\d)-/g, (x, d) => d + ' -').replace(/e -/g, 'e-')).map(Number); if (!TRANSFORM_ARGS[m[1]].includes(a.length) || a.some(Number.isNaN)) return []; out.push([m[1], a]); }
  return /^\s*$/.test(t.slice(at)) ? out : [];
};
const transformMatrix = ([k, a]) => {
  const m = new DOMMatrix();
  switch (k) { case 'matrix': return new DOMMatrix(a); case 'translate': return m.translate(a[0], a[1] || 0); case 'scale': return m.scale(a[0], a.length > 1 ? a[1] : a[0]); case 'rotate': return a.length > 1 ? m.translate(a[1], a[2]).rotate(a[0]).translate(-a[1], -a[2]) : m.rotate(a[0]); case 'skewX': return m.skewX(a[0]); }
  return m.skewY(a[0]);
};
class SVGTransform {
  constructor() { illegal(); }
  get type() { return TRANSFORMS.indexOf(svgOf(this).v[0]); }
  get angle() { const [k, a] = svgOf(this).v; return k === 'rotate' || k === 'skewX' || k === 'skewY' ? a[0] : 0; }
  get matrix() {
    const s = svgOf(this);
    return s.m ??= newPart(SVGMatrix, { get: () => sixOf(transformMatrix(s.v)), put(l) { if (s.save === readonlyPart) readonlyPart(); s.v = ['matrix', l]; s.save?.(); } });
  }
  setMatrix(m = {}) { svgOf(this).put(['matrix', svgSix(m)]); }
  setTranslate(x, y) { svgOf(this).put(['translate', [svg_finite(x, 'tx'), svg_finite(y, 'ty')]]); }
  setScale(x, y) { svgOf(this).put(['scale', [svg_finite(x, 'sx'), svg_finite(y, 'sy')]]); }
  setRotate(a, x, y) {
    a = svg_finite(a, 'angle'); x = svg_finite(x, 'cx'); y = svg_finite(y, 'cy');
    svgOf(this).put(['rotate', x || y ? [a, x, y] : [a]]);
  }
  setSkewX(a) { svgOf(this).put(['skewX', [svg_finite(a, 'angle')]]); }
  setSkewY(a) { svgOf(this).put(['skewY', [svg_finite(a, 'angle')]]); }
}
constants(SVGTransform, ['SVG_TRANSFORM_UNKNOWN', 'SVG_TRANSFORM_MATRIX', 'SVG_TRANSFORM_TRANSLATE', 'SVG_TRANSFORM_SCALE', 'SVG_TRANSFORM_ROTATE', 'SVG_TRANSFORM_SKEWX', 'SVG_TRANSFORM_SKEWY']);
svgPart(SVGTransform, 'SVGTransform');
const transformPart = (v, save) => heldPart(SVGTransform, v, save);
const transformMake = {
  text:x => { const [k,a] = svgOf(x).v; return `${k}(${a.join(' ')})`; },
  read:(t,s) => readTransform(t).map(v => transformPart(v,s.animated ? readonlyPart : () => s.save())),
  sample:v => v.transforms.map(t => transformPart(t,readonlyPart)),
  adopt:(x,save) => transformPart(svgOf(x).v,save)
};
const transformList = listMaker('SVGTransformList', SVGTransform, transformMake);
G.SVGTransformList.prototype.createSVGTransformFromMatrix = { createSVGTransformFromMatrix(m = {}) { svgOf(this); return transformPart(['matrix', svgSix(m)]); } }.createSVGTransformFromMatrix;
G.SVGTransformList.prototype.consolidate = { consolidate() { const l = [...this]; if (!l.length) return null; return this.initialize(transformPart(['matrix', l.reduce((m, t) => mulSix(m, sixOf(transformMatrix(svgOf(t).v))), [1, 0, 0, 1, 0, 0])])); } }.consolidate;

// -------------------------------------------------------- animated values
const animated = (name, settable, get) => svgPart(({ [name]: class {
  constructor() { illegal(); }
  get baseVal() { return svgOf(this).get(); }
  get animVal() { const s = svgOf(this); return s.anim || s.get(); }
} })[name], name);
const animatedSettable = name => svgPart(({ [name]: class {
  constructor() { illegal(); }
  get baseVal() { return svgOf(this).get(); } set baseVal(v) { svgOf(this).put(v); }
  get animVal() { const s = svgOf(this); return s.animated ? s.animated() : s.get(); }
} })[name], name);
const SVGAnimatedLength = animated('SVGAnimatedLength'), SVGAnimatedLengthList = animated('SVGAnimatedLengthList'), SVGAnimatedNumberList = animated('SVGAnimatedNumberList'), SVGAnimatedTransformList = animated('SVGAnimatedTransformList'), SVGAnimatedRect = animated('SVGAnimatedRect'), SVGAnimatedPreserveAspectRatio = animated('SVGAnimatedPreserveAspectRatio'), SVGAnimatedAngle = animated('SVGAnimatedAngle');
const SVGAnimatedString = animatedSettable('SVGAnimatedString'), SVGAnimatedNumber = animatedSettable('SVGAnimatedNumber'), SVGAnimatedInteger = animatedSettable('SVGAnimatedInteger'), SVGAnimatedBoolean = animatedSettable('SVGAnimatedBoolean'), SVGAnimatedEnumeration = animatedSettable('SVGAnimatedEnumeration');
const lazily = (C, prop, make) => Object.defineProperty(C.prototype, prop, { configurable: true, enumerable: true, get() { if (!$.isNode(this)) throw new TypeError('Illegal invocation'); return cached(this, 'svg ' + prop, () => make(this)); } });
// Read the same defaults in the sampler and in baseVal. Sampling must
// never run a page-defined property getter on the target.
const svgLengthTypes = new Map(), svgElementTypes = new Map();
// Lengths: name, or name=what it is without, with :x or :y for what % are of.
const svgLengths = (C, t) => { for (const w of t.split(' ')) {
  const [, name, way, dflt] = /^(\w+)(?::(\w))?(?:=(.+))?$/.exec(w), base = LENGTH.exec(dflt || '0');
  // Invalid dimensions retain the written attribute, but the live
  // length falls back to this element's default (100% for <svg>).
  const nonnegative = /^(?:width|height|markerWidth|markerHeight|textLength|r|rx|ry|fr)$/.test(name);
  const read = n => {
    const said = ($.attr(n, name) || '').trim(), value = LENGTH.exec(said);
    if (!value && /^calc\(/i.test(said)) { const all = svgTrackLength(n, way, said); if (all) return all; }
    const m = value && !(nonnegative && +value[1] < 0) && svgLengthUnit(lc(value[2] || '')) ? value : base;
    return [+m[1], lc(m[2] || '')];
  };
  if (!svgLengthTypes.has(C)) svgLengthTypes.set(C, new Map());
  svgLengthTypes.get(C).set(name, {read,way});
  lazily(C, name, n => {
    // An attribute says a number less exactly than it was given.
    let exact = null, said = null;
    const lengthBase = { n, way, get: () => exact !== null && $.attr(n, name) === said ? exact : read(n),
      put: ([v,u]) => { said = svgNumberText(v) + (u || ''); n.setAttribute(name, said); exact = nonnegative && v < 0 ? null : [Math.fround(v), u || '']; } };
    const l = newPart(SVGLength, lengthBase);
    const anim = newPart(SVGLength, { n, way, put: readonlyPart, get: () => {
      if (svgTracks.size || svgSamples.size) K.motionCheck();
      const sample = svgSamples.get(n)?.props.get(name);
      if (!sample) return lengthBase.get();
      const [v,u] = sample, scale = unitSize(n,u,way);
      return scale ? [v / scale,u] : [v,''];
    } });
    return newPart(SVGAnimatedLength, { anim, get: () => l });
  });
} };
// The other attributes that can be animated, by the class of the element:
// numbers (one, two or any number of them) and what can only be switched.
const svgKinds = new Map(), svgParents = new Map();
const svgKind = (C, name, kind) => { if (!svgKinds.has(C)) svgKinds.set(C, new Map()); svgKinds.get(C).set(name, kind); };
const svgKindOf = (tag, name) => {
  for (let C = svgElementTypes.get(lc(tag)); C; C = svgParents.get(C)) {
    const kind = svgKinds.get(C)?.get(name);
    if (kind) return kind;
  }
  return null;
};
// What an animation makes of an attribute now, if any does.
const svgNow = (n, name) => {
  if (svgTracks.size || svgSamples.size) K.motionCheck();
  return svgSamples.get(n)?.props.get(name);
};
// Numbers: name, name=what it is without, name:2 for two members, of which
// one number says both.
const svgNumbers = (C, t, K1 = SVGAnimatedNumber) => { for (const w of t.split(' ')) {
  const [, name, two, dflt] = /^(\w+)(:2)?(?:=(.+))?$/.exec(w), size = two ? 2 : 1, integer = K1 === SVGAnimatedInteger;
  const base = n => {
    const text = $.attr(n, name), part = name === 'offset' && /^\s*([^%]*)%\s*$/.exec(text);
    let l = svgTupleNumbers(part ? part[1] : text);
    if (integer && l && !l.every(Number.isInteger)) l = null;
    if (l?.length === size) return part ? [l[0] / 100] : l;
    return l?.length === 1 ? [l[0], l[0]] : Array(size).fill(+(dflt || 0));
  };
  svgKind(C, name, { size, integer, base });
  for (let i = 0; i < size; i++) lazily(C, two ? name + 'XY'[i] : name, n => {
    const get = () => (integer ? Math.trunc : svgFloat)(base(n)[i]);
    return newPart(K1, {
      get, animated: () => { const l = svgNow(n, name)?.numbers; return l ? svgFloat(l[i]) : get(); },
      put(v) {
        const l = base(n);
        l[i] = integer ? toLong(v) : svg_finite(v, name);
        n.setAttribute(name, l.join(' '));
      }
    });
  });
} };
const svgNumberList = (C, name) => {
  svgKind(C, name, { size: 0, base: n => svgTupleNumbers($.attr(n, name)) || [] });
  lazily(C, name, n => { const l = numberList(n, name), anim = animatedList(numberList(n, name)); return newPart(SVGAnimatedNumberList, { get: () => l, anim }); });
};
const svgEnums = (C, name, values, dflt) => {
  svgKind(C, name, { text: true, values });
  const at = text => { const i = values.indexOf(text); return i < 0 ? dflt : i + 1; };
  lazily(C, name, n => newPart(SVGAnimatedEnumeration, {
    get: () => at($.attr(n, name)),
    animated: () => at((svgNow(n, name) || { text: $.attr(n, name) }).text),
    put: v => {
      v = toUShort(v);
      if (v < 1 || v > values.length) throw new TypeError(`The enumeration value provided is ${v}.`);
      n.setAttribute(name, values[v - 1]);
    }
  }));
};
const svgStrings = (C, t) => { for (const name of t.split(' ')) {
  svgKind(C, name, { text: true });
  // An attribute of XLink's may have the plain name, too.
  const get = n => name !== 'href' ? $.attr(n, name) || '' : (treeState.namesTwice
    ? findAttrNS(n, null, 'href')?.value ?? findAttrNS(n, NS[4], 'href')?.value : $.attr(n, 'href')) ?? $.attr(n, 'xlink:href') ?? '';
  lazily(C, name, n => newPart(SVGAnimatedString, {
    get: () => get(n), animated: () => svgNow(n, name)?.text ?? get(n),
    put: v => {
      if (name === 'href' && !findAttrNS(n, null, 'href')) {
        if (findAttrNS(n, NS[4], 'href')) { n.setAttributeNS(NS[4], 'href', v); return; }
        if ($.attr(n, 'xlink:href') !== null) { n.setAttribute('xlink:href', v); return; }
      }
      n.setAttribute(name, v);
    }
  }));
} };
const svgBooleans = (C, name) => {
  svgKind(C, name, { text: true });
  lazily(C, name, n => newPart(SVGAnimatedBoolean, {
    get: () => $.attr(n, name) === 'true', animated: () => (svgNow(n, name) || { text: $.attr(n, name) }).text === 'true',
    put: v => n.setAttribute(name, v ? 'true' : 'false')
  }));
};
const toUShort = v => toULong(v) & 0xffff;
class SVGPreserveAspectRatio {
  constructor() { illegal(); }
  get align() { const t = svgOf(this).get(); return t[0]; } set align(v) { const s = svgOf(this); s.put([toUShort(v), s.get()[1]]); }
  get meetOrSlice() { return svgOf(this).get()[1]; } set meetOrSlice(v) { const s = svgOf(this); s.put([s.get()[0], toUShort(v)]); }
}
const ALIGNS = ['', 'none', 'xMinYMin', 'xMidYMin', 'xMaxYMin', 'xMinYMid', 'xMidYMid', 'xMaxYMid', 'xMinYMax', 'xMidYMax', 'xMaxYMax'];
constants(SVGPreserveAspectRatio, ['UNKNOWN', 'NONE', ...ALIGNS.slice(2).map(s => s.toUpperCase())].map(s => 'SVG_PRESERVEASPECTRATIO_' + s));
constants(SVGPreserveAspectRatio, ['SVG_MEETORSLICE_UNKNOWN', 'SVG_MEETORSLICE_MEET', 'SVG_MEETORSLICE_SLICE']);
svgPart(SVGPreserveAspectRatio, 'SVGPreserveAspectRatio');
const baseViewBox = n => { const t = $.attr(n, 'viewBox'); if (t === null) return null; const l = words(t).map(Number); return l.length === 4 && !l.some(Number.isNaN) && l[2] >= 0 && l[3] >= 0 ? l : null; };
const viewBoxOf = n => svgSamples.get(n)?.props.get('viewBox')?.numbers || baseViewBox(n);
const viewBoxRect = (n,animated) => newPart(SVGRect, {
  get() {
    if (animated && (svgTracks.size || svgSamples.size)) K.motionCheck();
    return ((animated ? viewBoxOf(n) : baseViewBox(n)) || [0,0,0,0]).map(Math.fround);
  },
  put(l) {
    if (animated) readonlyPart();
    n.setAttribute('viewBox',l.join(' '));
  }
});
const fitsBox = C => {
  lazily(C, 'viewBox', n => {
    const base = viewBoxRect(n,false);
    return newPart(SVGAnimatedRect,{get:() => base, anim:viewBoxRect(n,true)});
  });
  aspect(C);
};
const aspect = C => lazily(C, 'preserveAspectRatio', n => { const p = newPart(SVGPreserveAspectRatio, { get: () => { const m = /^\s*(none|x(?:Min|Mid|Max)Y(?:Min|Mid|Max))(?:\s+(meet|slice))?\s*$/.exec($.attr(n, 'preserveAspectRatio') || ''); return m ? [ALIGNS.indexOf(m[1]), m[2] === 'slice' ? 2 : 1] : [6, 1]; }, put: ([a, m]) => n.setAttribute('preserveAspectRatio', ALIGNS[a] + (m === 2 ? ' slice' : ' meet')) }); return newPart(SVGAnimatedPreserveAspectRatio, { get: () => p }); });

// --------------------------------------------------------------- elements
const svgEl = (name, tags, Base = SVGElement, members) => {
  const cls = ({ [name]: class extends Base {} })[name];
  if (members) Object.defineProperties(cls.prototype, Object.getOwnPropertyDescriptors(members));
  tag(cls, name);
  svgParents.set(cls, Base);
  for (const t of tags.split(' ').filter(Boolean)) {
    $.proto('svg ' + t, cls.prototype);
    svgElementTypes.set(lc(t), cls);
  }
  return cls;
};
// An element's own transform.
const ownTransform = n => {
  const css = $.style(n, 'transform');
  const base = css && css !== 'none' ? new DOMMatrix(css) :
    readTransform($.attr(n, 'transform') || '').reduce((m,t) => m.multiply(transformMatrix(t)), new DOMMatrix());
  const motion = svgSamples.get(n)?.props.get('motion');
  return motion ? new DOMMatrix(motion).multiply(base) : base;
};
const isViewport = n => $.ns(n) === 1 && $.name(n) === 'svg';
// From the inside of an svg element to its own box.
const viewportMatrix = n => {
  const m = new DOMMatrix(), outer = !isInnerViewport(n), w = outer ? svgSize(n, 'width') : n.width.baseVal.value, h = outer ? svgSize(n, 'height') : n.height.baseVal.value;
  if (!outer) m.translateSelf(n.x.baseVal.value, n.y.baseVal.value);
  else {
    const {at, scale} = svgClock(n);
    m.translateSelf(at[0], at[1]).scaleSelf(scale, scale);
  }
  const v = viewBoxOf(n);
  if (!v || !v[2] || !v[3]) return m;
  const p = n.preserveAspectRatio.baseVal, sx = w / v[2], sy = h / v[3];
  if (p.align === 1) return m.scaleSelf(sx, sy).translateSelf(-v[0], -v[1]);
  const s = p.meetOrSlice === 2 ? Math.max(sx, sy) : Math.min(sx, sy), a = p.align - 2;
  return m.translateSelf((w - v[2] * s) * (a % 3) / 2, (h - v[3] * s) * Math.floor(a / 3) / 2).scaleSelf(s, s).translateSelf(-v[0], -v[1]);
};
const isInnerViewport = n => { const p = $.parent(n); return !!p && $.kind(p) === 1 && $.ns(p) === 1 && $.name(p) !== 'foreignObject'; };
const matrixTo = (n, all) => {
  if (svgTracks.size || svgSamples.size) K.motionCheck();
  let m = new DOMMatrix();
  if (isViewport(n)) { m = viewportMatrix(n); if (!all && !isInnerViewport(n)) return [m, n]; if (!isInnerViewport(n)) return [m, n]; }
  else m = ownTransform(n);
  for (let p = $.parent(n); p && $.kind(p) === 1 && $.ns(p) === 1; p = $.parent(p)) {
    if (isViewport(p)) { m = viewportMatrix(p).multiply(m); if (!all || !isInnerViewport(p)) return [m, p]; }
    else m = ownTransform(p).multiply(m);
  }
  return [m, null];
};
svgEl('SVGGraphicsElement', '', SVGElement, {
  getBBox() { if (!$.isNode(this) || $.ns(this) !== 1) throw new TypeError('Illegal invocation'); if (svgTracks.size || svgSamples.size) K.motionCheck(); const r = $.svgInfo(this, 0); return svgRect(r[0], r[1], r[2], r[3]); },
  getCTM() { if (!$.isNode(this) || $.ns(this) !== 1) throw new TypeError('Illegal invocation'); return svgMatrix(sixOf(matrixTo(this, false)[0])); },
  getScreenCTM() {
    if (!$.isNode(this) || $.ns(this) !== 1) throw new TypeError('Illegal invocation');
    if (svgTracks.size || svgSamples.size) K.motionCheck();
    const screen = $.svgInfo(this, 10);
    if (screen) return svgMatrix([...screen]);
    const [m, svg] = matrixTo(this, true);
    if (!svg) return svgMatrix(sixOf(m));
    const r = $.rect(svg), b = $.metrics(svg);
    return svgMatrix(sixOf(new DOMMatrix().translateSelf(
      r[0] + (b[3] || 0) + (parseFloat($.style(svg, 'padding-left')) || 0),
      r[1] + (b[2] || 0) + (parseFloat($.style(svg, 'padding-top')) || 0)).multiply(m)));
  },
});
const animatedTransforms = (n,k) => {
  const base = transformList(n,k), anim = animatedList(transformList(n,k));
  return newPart(SVGAnimatedTransformList, {get:() => base, anim});
};
lazily(G.SVGGraphicsElement, 'transform', n => animatedTransforms(n,'transform'));
const svgInside = (n, what, p) => {
  if (!$.isNode(n) || $.ns(n) !== 1) throw new TypeError('Illegal invocation');
  if (p !== null && typeof p !== 'object' && typeof p !== 'function') throw new TypeError("The provided value is not of type 'DOMPointInit'.");
  const x = p?.x === undefined ? 0 : +p.x, y = p?.y === undefined ? 0 : +p.y;
  return Number.isFinite(x) && Number.isFinite(y) && $.svgInfo(n, what, x, y);
};
svgEl('SVGGeometryElement', '', G.SVGGraphicsElement, {
  getTotalLength() { if (!$.isNode(this) || $.ns(this) !== 1) throw new TypeError('Illegal invocation'); const l = $.svgInfo(this, 1); if (l === null) fail('InvalidStateError', "Failed to execute 'getTotalLength' on 'SVGGeometryElement': This element is non-rendered element."); return Math.fround(l); },
  getPointAtLength(d) { if (!$.isNode(this) || $.ns(this) !== 1) throw new TypeError('Illegal invocation'); need(1, arguments, "'getPointAtLength' on 'SVGGeometryElement'"); const p = $.svgInfo(this, 2, svg_finite(d, 'getPointAtLength')); if (!p) fail('InvalidStateError', "Failed to execute 'getPointAtLength' on 'SVGGeometryElement': The element's path is empty."); return svgPoint(p[0], p[1]); },
  isPointInFill(p = {}) { return svgInside(this, 3, p); },
  isPointInStroke(p = {}) { return svgInside(this, 4, p); },
});
svgNumbers(G.SVGGeometryElement, 'pathLength');
const GEO = G.SVGGeometryElement, GRA = G.SVGGraphicsElement;
const svgReceiver = (n, tags) => {
  if (!$.isNode(n) || $.ns(n) !== 1 || !tags.includes($.name(n))) throw new TypeError('Illegal invocation');
};
const svgRoot = n => svgReceiver(n, ['svg']);
const svgClock = n => {
  svgRoot(n);
  return cached(n, 'svg clock', () => {
    const c = { origin: 0, paused: null, scale: 1, at: [0, 0] };
    c.translate = newPart(SVGPoint, { save: () => {}, get: () => c.at, put(l) { c.at = l; syncViewport(n, c); } });
    return c;
  });
};
const syncViewport = (n, c) => $.svgInfo(n, 9, c.at[0], c.at[1], c.scale);
// Timelines start at load. A pause or seek in an inline script sets
// the initial position without counting time spent waiting for resources.
const svgElapsed = () => K.loaded ? Math.max(0, motionNow() - (K.svgEpoch || 0))/1000 : 0;
const svgTime = clock => clock.paused ?? svgElapsed() - clock.origin;
// Convert the query rectangle from the viewport's user coordinates to
// the same client coordinates as the graphics elements' bounding boxes.
const svgRegion = (root, rect) => {
  svgRoot(root);
  if (!(rect instanceof SVGRect) && !(rect instanceof DOMRect)) throw new TypeError('Expected SVGRect');
  const [u, v, w, h] = rect instanceof SVGRect ? svgOf(rect).get() : [rect.x, rect.y, rect.width, rect.height], [a, b, c, d, e, f] = svgSix(root.getScreenCTM());
  const corners = [u, u + w].flatMap(x => [v, v + h].map(y => ({ x: a*x + c*y + e, y: b*x + d*y + f })));
  const xs = corners.map(p => p.x), ys = corners.map(p => p.y);
  return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
};
const svgIntersects = (el, region, inside) => {
  if (!$.isNode(el) || $.ns(el) !== 1) throw new TypeError('Expected SVGElement');
  if (!(el instanceof GRA) || $.style(el, 'pointer-events') === 'none') return false;
  // A group is in it when all that it has is.
  if ($.name(el) === 'g') {
    const all = $.kids(el, true).filter(n => $.ns(n) === 1);
    return all.length > 0 && all.every(n => svgIntersects(n, region, inside));
  }
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height) return false;
  if (!inside && el instanceof G.SVGGeometryElement) {
    const m = $.svgInfo(el, 10);
    if (!m) return false;
    const [a, b, c, d, e, f] = m, det = a*d - b*c;
    if (!det) return false;
    return $.svgInfo(el, 13, [[region.left, region.top], [region.right, region.top], [region.right, region.bottom], [region.left, region.bottom]]
      .flatMap(([x, y]) => [(d*(x - e) - c*(y - f))/det, (a*(y - f) - b*(x - e))/det]));
  }
  return inside ? r.left >= region.left && r.right <= region.right && r.top >= region.top && r.bottom <= region.bottom
    : r.right > region.left && r.left < region.right && r.bottom > region.top && r.top < region.bottom;
};
const svgRegionList = (root, rect, ref, inside) => {
  const region = svgRegion(root, rect);
  if (ref != null && (!$.isNode(ref) || $.ns(ref) !== 1)) throw new TypeError('Expected SVGElement');
  if (ref && !root.contains(ref) && !ref.contains(root)) return nodeList([]);
  const scope = ref && root.contains(ref) ? ref : root;
  return nodeList(Array.from(scope.querySelectorAll('path,rect,circle,ellipse,line,polygon,polyline,text,image,use,foreignObject'))
    .filter(el => $.ns(el) === 1 && svgIntersects(el, region, inside)));
};
svgEl('SVGSVGElement', 'svg', GRA, {
  get currentScale() { return isInnerViewport(this) ? 1 : svgClock(this).scale; },
  set currentScale(v) { const scale = svg_finite(v, 'currentScale'); if (!isInnerViewport(this)) { const c = svgClock(this); c.scale = scale; syncViewport(this, c); } },
  get currentTranslate() { return svgClock(this).translate; },
  suspendRedraw(ms) { svgRoot(this); need(1, arguments, 'suspendRedraw'); toULong(ms); return 1; },
  unsuspendRedraw(handle) { svgRoot(this); need(1, arguments, 'unsuspendRedraw'); toULong(handle); },
  unsuspendRedrawAll() { svgRoot(this); },
  forceRedraw() { svgRoot(this); },
  pauseAnimations() { const c = svgClock(this); c.paused = svgTime(c); svgSample(c); },
  unpauseAnimations() {
    const c = svgClock(this);
    if (c.paused !== null) { c.origin = svgElapsed() - c.paused; c.paused = null; svgSample(c); }
  },
  animationsPaused() { return svgClock(this).paused !== null; },
  getCurrentTime() { return svgTime(svgClock(this)); },
  setCurrentTime(seconds) {
    const c = svgClock(this), value = Math.max(0, svg_finite(seconds, 'seconds'));
    if (c.paused === null) c.origin = svgElapsed() - value;
    else c.paused = value;
    svgSample(c);
  },
  deselectAll() { svgRoot(this); this.ownerDocument.getSelection()?.removeAllRanges(); },
  getElementById(id) { svgRoot(this); need(1, arguments, 'getElementById'); id = str(id); return id ? $.byId(this, id) : null; },
  getIntersectionList(rect, ref) { need(2, arguments, 'getIntersectionList'); return svgRegionList(this, rect, ref, false); },
  getEnclosureList(rect, ref) { need(2, arguments, 'getEnclosureList'); return svgRegionList(this, rect, ref, true); },
  checkIntersection(el, rect) { return svgIntersects(el, svgRegion(this, rect), false); },
  checkEnclosure(el, rect) { return svgIntersects(el, svgRegion(this, rect), true); },
  createSVGNumber() { svgRoot(this); return numberPart(0); },
  createSVGLength() { svgRoot(this); return lengthPart([0, ''], null); },
  createSVGAngle() { svgRoot(this); let a = angleValue(0); return newPart(SVGAngle, { get: () => a, put: v => { a = v; } }); },
  createSVGPoint() { svgRoot(this); return svgPoint(0, 0); },
  createSVGMatrix() { svgRoot(this); return svgMatrix([1, 0, 0, 1, 0, 0]); },
  createSVGRect() { svgRoot(this); return svgRect(0, 0, 0, 0); },
  createSVGTransform() { svgRoot(this); return transformPart(['matrix', [1, 0, 0, 1, 0, 0]]); },
  createSVGTransformFromMatrix(m = {}) { svgRoot(this); return transformPart(['matrix', svgSix(m)]); },
});
svgLengths(G.SVGSVGElement, 'x:x y:y width:x=100% height:y=100%'); fitsBox(G.SVGSVGElement);
svgEl('SVGGElement', 'g', GRA); svgEl('SVGDefsElement', 'defs', GRA); svgEl('SVGSwitchElement', 'switch', GRA); svgEl('SVGDescElement', 'desc'); svgEl('SVGTitleElement', 'title'); svgEl('SVGMetadataElement', 'metadata');
svgEl('SVGSymbolElement', 'symbol', GRA); fitsBox(G.SVGSymbolElement);
svgEl('SVGUseElement', 'use', GRA); svgLengths(G.SVGUseElement, 'x:x y:y width:x height:y'); svgStrings(G.SVGUseElement, 'href');
svgEl('SVGImageElement', 'image', GRA, { decode() { return K.decodeImage(this); } }); svgLengths(G.SVGImageElement, 'x:x y:y width:x height:y'); svgStrings(G.SVGImageElement, 'href'); aspect(G.SVGImageElement);
svgEl('SVGPathElement', 'path', GEO);
svgEl('SVGRectElement', 'rect', GEO); svgLengths(G.SVGRectElement, 'x:x y:y width:x height:y rx:x ry:y');
svgEl('SVGCircleElement', 'circle', GEO); svgLengths(G.SVGCircleElement, 'cx:x cy:y r');
svgEl('SVGEllipseElement', 'ellipse', GEO); svgLengths(G.SVGEllipseElement, 'cx:x cy:y rx:x ry:y');
svgEl('SVGLineElement', 'line', GEO); svgLengths(G.SVGLineElement, 'x1:x y1:y x2:x y2:y');
for (const [c, t] of [['SVGPolylineElement', 'polyline'], ['SVGPolygonElement', 'polygon']]) {
  svgEl(c, t, GEO);
  lazily(G[c], 'points', n => pointList(n,'points'));
  lazily(G[c], 'animatedPoints', n => animatedList(pointList(n,'points')));
}
// The letters of a text: [x, y, how far it takes the text, how it's turned, up, down, units,
// how much less its glyph is turned, how far under its place its baseline is, if it is read from right to left].
const readLetters = n => { const a = $.svgInfo(n, 5) || [], out = []; for (let i = 0; i < a.length; i += 10) { const l = a.slice(i, i + 10); for (let k = 0; k < l[6]; k++) out.push(l); } return out; };
// Scripts ask for one letter after another. The answer for the last text is kept as long as nothing has been laid out anew.
let letteredText = null, letteredAt = -1, lettered = null;
const lettersOf = n => {
  svgReceiver(n, ['text', 'textPath', 'tspan']);
  if (letteredAt >= 0 && $.renderVersion(4) === letteredAt && letteredText.deref() === n) return lettered;
  lettered = readLetters(n);
  // -1 when the answer is not that of a finished layout.
  letteredAt = $.renderVersion(4);
  letteredText = letteredAt < 0 ? null : new WeakRef(n);
  return lettered;
};
const letterAt = (n, i, what) => { need(1, [i].filter(x => x !== undefined), `'${what}' on 'SVGTextContentElement'`); i = i >>> 0; const l = lettersOf(n); if (i >= l.length) fail('IndexSizeError', `Failed to execute '${what}' on 'SVGTextContentElement': The charnum provided (${i}) is greater than or equal to the maximum bound (${l.length}).`); return l[i]; };
const letterPoint = (c, end) => { const r = c[3] * Math.PI / 180, along = end !== !!c[9] ? c[2] : 0; return svgPoint(c[0] + Math.sin(r) * c[8] + Math.cos(r) * along, c[1] - Math.cos(r) * c[8] + Math.sin(r) * along); };
const lettersLong = l => { let sum = 0; l.forEach((c, i) => { if (c !== l[i - 1]) sum += c[2]; }); return sum; };
svgEl('SVGTextContentElement', '', GRA, {
  getNumberOfChars() { return lettersOf(this).length; },
  getComputedTextLength() { return lettersLong(lettersOf(this)); },
  getSubStringLength(i, n) { need(2, arguments, "'getSubStringLength' on 'SVGTextContentElement'"); i = i >>> 0; n = n >>> 0; const l = lettersOf(this); if (i >= l.length) fail('IndexSizeError', `Failed to execute 'getSubStringLength' on 'SVGTextContentElement': The charnum provided (${i}) is greater than or equal to the maximum bound (${l.length}).`); return lettersLong(l.slice(i, i + n)); },
  getStartPositionOfChar(i) { return letterPoint(letterAt(this, i, 'getStartPositionOfChar'), false); },
  getEndPositionOfChar(i) { return letterPoint(letterAt(this, i, 'getEndPositionOfChar'), true); },
  getExtentOfChar(i) { const c = letterAt(this, i, 'getExtentOfChar'), r = c[3] * Math.PI / 180, xs = [], ys = []; for (const [u, v] of [[0, -c[4]], [c[2], -c[4]], [0, c[5]], [c[2], c[5]]]) { xs.push(c[0] + Math.cos(r) * u - Math.sin(r) * v); ys.push(c[1] + Math.sin(r) * u + Math.cos(r) * v); } const x = Math.min(...xs), y = Math.min(...ys); return svgRect(x, y, Math.max(...xs) - x, Math.max(...ys) - y); },
  getRotationOfChar(i) { const c = letterAt(this, i, 'getRotationOfChar'); return c[3] - c[7]; },
  getCharNumAtPosition(p = {}) { const x = +p.x || 0, y = +p.y || 0; return lettersOf(this).findIndex(c => { const r = c[3] * Math.PI / 180, dx = x - c[0], dy = y - c[1], u = Math.cos(r) * dx + Math.sin(r) * dy, v = Math.cos(r) * dy - Math.sin(r) * dx; return u >= 0 && u < c[2] && v >= -c[4] && v < c[5]; }); },
  selectSubString(start, count) {
    need(2, arguments, 'selectSubString');
    start = toULong(start); count = toULong(count);
    const length = lettersOf(this).length;
    if (start >= length) fail('IndexSizeError', 'Character index out of range');
    const doc = this.ownerDocument, selection = doc.getSelection();
    if (!selection) return;
    const walker = doc.createTreeWalker(this, 4);
    let at = 0, first = null, offset = 0;
    const end = Math.min(start + count, length);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!first && start < at + n.length) { first = n; offset = start - at; }
      if (first && end <= at + n.length) { selection.setBaseAndExtent(first, offset, n, end - at); return; }
      at += n.length;
    }
  },
});
svgLengths(G.SVGTextContentElement, 'textLength:x'); svgEnums(G.SVGTextContentElement, 'lengthAdjust', ['spacing', 'spacingAndGlyphs'], 1);
constants(G.SVGTextContentElement, ['LENGTHADJUST_UNKNOWN', 'LENGTHADJUST_SPACING', 'LENGTHADJUST_SPACINGANDGLYPHS']);
svgEl('SVGTextPositioningElement', '', G.SVGTextContentElement);
for (const [k, w] of [['x', 'x'], ['y', 'y'], ['dx', 'x'], ['dy', 'y']]) lazily(G.SVGTextPositioningElement, k, n => {
  const l = lengthList(n, k, w), anim = animatedList(lengthList(n, k, w));
  return newPart(SVGAnimatedLengthList, { get: () => l, anim });
});
svgNumberList(G.SVGTextPositioningElement, 'rotate');
svgEl('SVGTextElement', 'text', G.SVGTextPositioningElement); svgEl('SVGTSpanElement', 'tspan', G.SVGTextPositioningElement);
svgEl('SVGTextPathElement', 'textPath', G.SVGTextContentElement); svgLengths(G.SVGTextPathElement, 'startOffset:x'); svgStrings(G.SVGTextPathElement, 'href');
for (const [name, values, initial] of [
  ['method', ['align', 'stretch'], 1], ['spacing', ['auto', 'exact'], 2], ['side', ['left', 'right'], 1],
]) {
  svgEnums(G.SVGTextPathElement, name, values, initial);
  constants(G.SVGTextPathElement, ['unknown', ...values].map(v => 'TEXTPATH_' + name.toUpperCase() + 'TYPE_' + v.toUpperCase()));
}
svgEl('SVGAElement', 'a', GRA); svgStrings(G.SVGAElement, 'href target'); tokens(G.SVGAElement, 'relList', 'rel', ['noreferrer', 'noopener', 'opener']); reflect(G.SVGAElement, 'download ping rel hreflang type');
svgEl('SVGForeignObjectElement', 'foreignObject', GRA); svgLengths(G.SVGForeignObjectElement, 'x:x y:y width:x height:y');
svgEl('SVGClipPathElement', 'clipPath'); lazily(G.SVGClipPathElement, 'transform', n => animatedTransforms(n, 'transform')); svgEnums(G.SVGClipPathElement, 'clipPathUnits', ['userSpaceOnUse', 'objectBoundingBox'], 1);
svgEl('SVGMaskElement', 'mask'); svgLengths(G.SVGMaskElement, 'x:x=-10% y:y=-10% width:x=120% height:y=120%'); svgEnums(G.SVGMaskElement, 'maskUnits', ['userSpaceOnUse', 'objectBoundingBox'], 2); svgEnums(G.SVGMaskElement, 'maskContentUnits', ['userSpaceOnUse', 'objectBoundingBox'], 1);
svgEl('SVGMarkerElement', 'marker', SVGElement, {
  setOrientToAuto() { if (!$.isNode(this) || $.ns(this) !== 1) throw new TypeError('Illegal invocation'); this.setAttribute('orient', 'auto'); },
  setOrientToAngle(a) { if (!$.isNode(this) || $.ns(this) !== 1) throw new TypeError('Illegal invocation'); if (!(a instanceof SVGAngle)) throw new TypeError("parameter 1 is not of type 'SVGAngle'."); this.setAttribute('orient', a.valueAsString); },
});
reflect(G.SVGMarkerElement, 'orient');
svgLengths(G.SVGMarkerElement, 'refX:x refY:y markerWidth:x=3 markerHeight:y=3');
svgEnums(G.SVGMarkerElement, 'markerUnits', ['userSpaceOnUse', 'strokeWidth'], 2);
constants(G.SVGMarkerElement, ['SVG_MARKERUNITS_UNKNOWN', 'SVG_MARKERUNITS_USERSPACEONUSE', 'SVG_MARKERUNITS_STROKEWIDTH']);
constants(G.SVGMarkerElement, ['SVG_MARKER_ORIENT_UNKNOWN', 'SVG_MARKER_ORIENT_AUTO', 'SVG_MARKER_ORIENT_ANGLE', 'SVG_MARKER_ORIENT_AUTO_START_REVERSE']);
const markerAngle = n => cached(n,'svg marker angle', () => {
  let text, value;
  const get = () => {
    const raw = $.attr(n,'orient');
    if (text !== raw) {
      text = raw;
      value = readAngle((raw || '').trim()) || angleValue(0);
    }
    return value;
  };
  const animated = () => {
    if (svgTracks.size || svgSamples.size) K.motionCheck();
    return svgSamples.get(n)?.props.get('orient') || get();
  };
  const put = a => {
    value = a;
    text = a.type === 1 ? 'auto' : a.type === 3 ? 'auto-start-reverse' : angleText(a);
    n.setAttribute('orient',text);
  };
  return {get, animated, put};
});
lazily(G.SVGMarkerElement, 'orientType', n => {
  const part = markerAngle(n);
  return newPart(SVGAnimatedEnumeration, {
    get: () => part.get().type, animated: () => part.animated().type,
    put: v => {
      v = toUShort(v);
      if (v < 1 || v > 3) throw new TypeError('Invalid marker orientation');
      part.put(angleValue(0,1,v));
    }
  });
});
lazily(G.SVGMarkerElement, 'orientAngle', n => {
  const part = markerAngle(n);
  const base = newPart(SVGAngle, part);
  const anim = newPart(SVGAngle, {get: part.animated, put: readonlyPart});
  return newPart(SVGAnimatedAngle, {get: () => base, anim});
});
fitsBox(G.SVGMarkerElement);
svgEl('SVGPatternElement', 'pattern'); svgLengths(G.SVGPatternElement, 'x:x y:y width:x height:y'); svgStrings(G.SVGPatternElement, 'href'); svgEnums(G.SVGPatternElement, 'patternUnits', ['userSpaceOnUse', 'objectBoundingBox'], 2); svgEnums(G.SVGPatternElement, 'patternContentUnits', ['userSpaceOnUse', 'objectBoundingBox'], 1); fitsBox(G.SVGPatternElement);
lazily(G.SVGPatternElement, 'patternTransform', n => animatedTransforms(n,'patternTransform'));
svgEl('SVGGradientElement', ''); svgStrings(G.SVGGradientElement, 'href'); svgEnums(G.SVGGradientElement, 'gradientUnits', ['userSpaceOnUse', 'objectBoundingBox'], 2); svgEnums(G.SVGGradientElement, 'spreadMethod', ['pad', 'reflect', 'repeat'], 1);
constants(G.SVGGradientElement, ['SVG_SPREADMETHOD_UNKNOWN', 'SVG_SPREADMETHOD_PAD', 'SVG_SPREADMETHOD_REFLECT', 'SVG_SPREADMETHOD_REPEAT']);
lazily(G.SVGGradientElement, 'gradientTransform', n => animatedTransforms(n,'gradientTransform'));
svgEl('SVGLinearGradientElement', 'linearGradient', G.SVGGradientElement); svgLengths(G.SVGLinearGradientElement, 'x1:x=0% y1:y=0% x2:x=100% y2:y=0%');
svgEl('SVGRadialGradientElement', 'radialGradient', G.SVGGradientElement); svgLengths(G.SVGRadialGradientElement, 'cx:x=50% cy:y=50% r=50% fx:x=50% fy:y=50% fr=0%');
svgEl('SVGStopElement', 'stop'); svgNumbers(G.SVGStopElement, 'offset');
svgEl('SVGViewElement', 'view'); fitsBox(G.SVGViewElement);
svgEl('SVGStyleElement', 'style', SVGElement, { get sheet() { return Object.getOwnPropertyDescriptor(G.HTMLStyleElement.prototype, 'sheet').get.call(this); }, get disabled() { svgReceiver(this, ['style']); const s = this.sheet; return s ? s.disabled : false; }, set disabled(v) { svgReceiver(this, ['style']); const s = this.sheet; if (s) s.disabled = !!v; } }); reflect(G.SVGStyleElement, 'type media title');
svgEl('SVGScriptElement', 'script', SVGElement, { get async() { svgReceiver(this, ['script']); return $.attr(this, 'async') !== null; }, set async(v) { svgReceiver(this, ['script']); this.toggleAttribute('async', !!v); } }); reflect(G.SVGScriptElement, 'type'); svgStrings(G.SVGScriptElement, 'href');
svgEl('SVGFilterElement', 'filter'); svgLengths(G.SVGFilterElement, 'x:x=-10% y:y=-10% width:x=120% height:y=120%'); svgStrings(G.SVGFilterElement, 'href'); svgEnums(G.SVGFilterElement, 'filterUnits', ['userSpaceOnUse', 'objectBoundingBox'], 2); svgEnums(G.SVGFilterElement, 'primitiveUnits', ['userSpaceOnUse', 'objectBoundingBox'], 1);
svgEl('SVGComponentTransferFunctionElement', '', SVGElement);
for (const t of ['Blend', 'ColorMatrix', 'ComponentTransfer', 'Composite', 'ConvolveMatrix', 'DiffuseLighting', 'DisplacementMap', 'DistantLight', 'DropShadow', 'Flood', 'GaussianBlur', 'Image', 'Merge', 'MergeNode', 'Morphology', 'Offset', 'PointLight', 'SpecularLighting', 'SpotLight', 'Tile', 'Turbulence']) { const C = svgEl(`SVGFE${t}Element`, 'fe' + t); svgStrings(C, 'in1 result'); svgLengths(C, 'x:x=0% y:y=0% width:x=100% height:y=100%'); }
for (const t of ['FuncA', 'FuncB', 'FuncG', 'FuncR']) svgEl(`SVGFE${t}Element`, 'fe' + t, G.SVGComponentTransferFunctionElement);
const svgConst = (C, pre, names) => names.forEach((n, i) => {
  const k = pre + n;
  Object.defineProperty(C, k, { value: i, enumerable: true });
  Object.defineProperty(C.prototype, k, { value: i, enumerable: true });
});
svgConst(G.SVGFEBlendElement, 'SVG_FEBLEND_MODE_', ['UNKNOWN', 'NORMAL', 'MULTIPLY', 'SCREEN', 'DARKEN', 'LIGHTEN', 'OVERLAY', 'COLOR_DODGE', 'COLOR_BURN', 'HARD_LIGHT', 'SOFT_LIGHT', 'DIFFERENCE', 'EXCLUSION', 'HUE', 'SATURATION', 'COLOR', 'LUMINOSITY']);
svgEnums(G.SVGFEBlendElement, 'mode', ['normal', 'multiply', 'screen', 'darken', 'lighten', 'overlay', 'color-dodge', 'color-burn', 'hard-light', 'soft-light', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity'], 1);
svgStrings(G.SVGFEBlendElement, 'in2');
svgConst(G.SVGFEColorMatrixElement, 'SVG_FECOLORMATRIX_TYPE_', ['UNKNOWN', 'MATRIX', 'SATURATE', 'HUEROTATE', 'LUMINANCETOALPHA']);
svgEnums(G.SVGFEColorMatrixElement, 'type', ['matrix', 'saturate', 'hueRotate', 'luminanceToAlpha'], 1);
svgNumberList(G.SVGFEColorMatrixElement, 'values');
svgConst(G.SVGFECompositeElement, 'SVG_FECOMPOSITE_OPERATOR_', ['UNKNOWN', 'OVER', 'IN', 'OUT', 'ATOP', 'XOR', 'ARITHMETIC']);
svgEnums(G.SVGFECompositeElement, 'operator', ['over', 'in', 'out', 'atop', 'xor', 'arithmetic'], 1);
svgStrings(G.SVGFECompositeElement, 'in2'); svgNumbers(G.SVGFECompositeElement, 'k1 k2 k3 k4');
svgConst(G.SVGFEConvolveMatrixElement, 'SVG_EDGEMODE_', ['UNKNOWN', 'DUPLICATE', 'WRAP', 'NONE']);
svgEnums(G.SVGFEConvolveMatrixElement, 'edgeMode', ['duplicate', 'wrap', 'none'], 1);
svgNumbers(G.SVGFEConvolveMatrixElement, 'kernelUnitLength:2 divisor=1 bias');
svgNumbers(G.SVGFEConvolveMatrixElement, 'order:2=3 targetX targetY', SVGAnimatedInteger);
svgNumberList(G.SVGFEConvolveMatrixElement, 'kernelMatrix');
svgBooleans(G.SVGFEConvolveMatrixElement, 'preserveAlpha');
svgConst(G.SVGFEDisplacementMapElement, 'SVG_CHANNEL_', ['UNKNOWN', 'R', 'G', 'B', 'A']);
svgEnums(G.SVGFEDisplacementMapElement, 'xChannelSelector', ['R', 'G', 'B', 'A'], 4);
svgEnums(G.SVGFEDisplacementMapElement, 'yChannelSelector', ['R', 'G', 'B', 'A'], 4);
svgStrings(G.SVGFEDisplacementMapElement, 'in2'); svgNumbers(G.SVGFEDisplacementMapElement, 'scale');
svgConst(G.SVGFEMorphologyElement, 'SVG_MORPHOLOGY_OPERATOR_', ['UNKNOWN', 'ERODE', 'DILATE']);
svgEnums(G.SVGFEMorphologyElement, 'operator', ['erode', 'dilate'], 1);
svgNumbers(G.SVGFEMorphologyElement, 'radius:2');
svgConst(G.SVGFETurbulenceElement, 'SVG_TURBULENCE_TYPE_', ['UNKNOWN', 'FRACTALNOISE', 'TURBULENCE']);
svgConst(G.SVGFETurbulenceElement, 'SVG_STITCHTYPE_', ['UNKNOWN', 'STITCH', 'NOSTITCH']);
svgEnums(G.SVGFETurbulenceElement, 'type', ['fractalNoise', 'turbulence'], 2);
svgEnums(G.SVGFETurbulenceElement, 'stitchTiles', ['stitch', 'noStitch'], 2);
svgNumbers(G.SVGFETurbulenceElement, 'baseFrequency:2 seed');
svgNumbers(G.SVGFETurbulenceElement, 'numOctaves=1', SVGAnimatedInteger);
svgConst(G.SVGComponentTransferFunctionElement, 'SVG_FECOMPONENTTRANSFER_TYPE_', ['UNKNOWN', 'IDENTITY', 'TABLE', 'DISCRETE', 'LINEAR', 'GAMMA']);
svgEnums(G.SVGComponentTransferFunctionElement, 'type', ['identity', 'table', 'discrete', 'linear', 'gamma'], 1);
svgNumberList(G.SVGComponentTransferFunctionElement, 'tableValues');
svgNumbers(G.SVGComponentTransferFunctionElement, 'slope=1 intercept amplitude=1 exponent=1 offset');
svgNumbers(G.SVGFEDiffuseLightingElement, 'surfaceScale=1 diffuseConstant=1 kernelUnitLength:2');
svgNumbers(G.SVGFESpecularLightingElement, 'surfaceScale=1 specularConstant=1 specularExponent=1 kernelUnitLength:2');
svgNumbers(G.SVGFEDistantLightElement, 'azimuth elevation');
svgNumbers(G.SVGFEPointLightElement, 'x y z');
svgNumbers(G.SVGFESpotLightElement, 'x y z pointsAtX pointsAtY pointsAtZ specularExponent=1 limitingConeAngle');
svgConst(G.SVGFEGaussianBlurElement, 'SVG_EDGEMODE_', ['UNKNOWN', 'DUPLICATE', 'WRAP', 'NONE']);
svgEnums(G.SVGFEGaussianBlurElement, 'edgeMode', ['duplicate', 'wrap', 'none'], 1);
svgNumbers(G.SVGFEGaussianBlurElement, 'stdDeviation:2');
G.SVGFEGaussianBlurElement.prototype.setStdDeviation = function setStdDeviation(x, y) { need(2, arguments, "'setStdDeviation' on 'SVGFEGaussianBlurElement'"); this.setAttribute('stdDeviation', `${+x} ${+y}`); };
svgNumbers(G.SVGFEOffsetElement, 'dx dy');
svgNumbers(G.SVGFEDropShadowElement, 'dx=2 dy=2 stdDeviation:2=2');
G.SVGFEDropShadowElement.prototype.setStdDeviation = function setStdDeviation(x, y) { need(2, arguments, "'setStdDeviation' on 'SVGFEDropShadowElement'"); this.setAttribute('stdDeviation', `${+x} ${+y}`); };
svgStrings(G.SVGFEImageElement, 'href'); svgEnums(G.SVGFEImageElement, 'crossOrigin', ['anonymous', 'use-credentials'], 0); aspect(G.SVGFEImageElement);
// Scripted interval changes are relative to the owning SVG's clock.
// Keep a single wake-up per root so pause and seek also affect pending events.
const SVG_TIME = $.symbol('SVG time event');
class TimeEvent extends Event {
  constructor(key = null, type = '') {
    if (key !== SVG_TIME) illegal();
    super(type);
    hide(this, SVG_TIME, { view: G, detail: 0 });
  }
  get view() { return this[SVG_TIME].view; }
  get detail() { return this[SVG_TIME].detail; }
  initTimeEvent(type, view = null, detail = 0) {
    need(1, arguments, 'initTimeEvent');
    const data = this[SVG_TIME];
    if (!data) throw new TypeError('Illegal invocation');
    view = member('view', view, null);
    detail = toLong(detail);
    if (initEvent(this, type, false, false)) { data.view = view; data.detail = detail; }
  }
}
tag(TimeEvent, 'TimeEvent');
const svgSeconds = value => {
  const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(ms|s|min|h)?$/.exec(value.trim());
  if (match) return +match[1] * ({ms:0.001, s:1, min:60, h:3600}[match[2]] || 1);
  if (/^(?:\d+:)?[0-5]\d:[0-5]\d(?:\.\d+)?$/.test(value)) return value.split(':').reduce((n, field) => 60*n + +field, 0);
  return NaN;
};
// SVG lengths have two observers. The DOM exposes the sampled number in
// its original units. The cascade, hit testing and paint use user units.
// Keep the samples separate from the attributes, including frozen ones.
const svgTracks = new Map(), svgSamples = new Map();
const svgRootOf = el => {
  for (let p = $.parent(el); p; p = $.parent(p)) {
    if ($.ns(p) === 1 && $.name(p) === 'svg') return p;
  }
  return null;
};
const svgTimes = text => text.split(';').map(s => svgSeconds(s.trim())).filter(Number.isFinite);
const svgPaintName = /^(?:fill|stroke|color|stop-color|flood-color|lighting-color|opacity|fill-opacity|stroke-opacity|stop-opacity)$/;
// The other properties that are attributes too, and those of them that change
// step by step from one value to the next.
const svgStyleName = /^(?:alignment-baseline|baseline-shift|clip-path|clip-rule|color-interpolation|color-interpolation-filters|cursor|direction|display|dominant-baseline|fill-rule|filter|font-family|font-size|font-size-adjust|font-stretch|font-style|font-variant|font-weight|image-rendering|letter-spacing|marker-end|marker-mid|marker-start|mask|mask-type|overflow|paint-order|pointer-events|shape-rendering|stroke-dasharray|stroke-dashoffset|stroke-linecap|stroke-linejoin|stroke-miterlimit|stroke-width|text-anchor|text-decoration|text-overflow|text-rendering|transform-origin|unicode-bidi|vector-effect|visibility|word-spacing|writing-mode)$/;
const svgSmoothName = /^(?:baseline-shift|font-size|letter-spacing|stroke-dasharray|stroke-dashoffset|stroke-miterlimit|stroke-width|word-spacing)$/;
// Events that begin or end an animation: `click`, `id.click+1s`, `id.repeat(2)`.
const svgEventBase = /^(?:((?:\\.|[^\\.])+)\.)?([A-Za-z_:][\w:]*)(?:\((\d+)\))?\s*([+-].+)?$/;
const svgListenFor = el => {
  const out = [];
  for (const attr of ['begin','end']) for (const token of ($.attr(el,attr) || '').split(';')) {
    const m = svgEventBase.exec(token.trim());
    if (!m || m[1] !== undefined && (m[2] === 'begin' || m[2] === 'end') || m[2] === 'indefinite' || (m[3] !== undefined) !== (m[2] === 'repeat')) continue;
    const offset = svgSeconds((m[4] || '0').replace(/\s/g,''));
    if (!Number.isFinite(offset)) continue;
    out.push({ id: m[1] === undefined ? null : m[1].replace(/\\(.)/g,'$1'), type: m[2] === 'repeat' ? 'repeatEvent' : m[2],
      turn: m[3] === undefined ? null : +m[3], stop: attr === 'end', offset });
  }
  return out;
};
const svgParts = text => text.trim().replace(/;$/, '').split(';').map(s => s.trim());
const svgTrackPlan = el => {
  const motion = $.name(el) === 'animateMotion';
  // An animation that is wrong still has its time and its events.
  let ok = true;
  let name = motion ? 'motion' : $.attr(el, 'attributeName')?.trim();
  if (name === 'xlink:href') name = 'href';
  const paint = svgPaintName.test(name);
  const transform = $.name(el) === 'animateTransform' ? ($.attr(el,'type') ?? 'translate') : null;
  if (transform !== null && (!['transform','gradientTransform','patternTransform'].includes(name) ||
      TRANSFORMS.indexOf(transform) < 2)) ok = false;
  const vector = transform || name === 'points' || name === 'viewBox';
  if (!name) ok = false;
  const type = $.attr(el, 'attributeType');
  if (type && type !== 'XML' && type !== 'CSS' && type !== 'auto') ok = false;
  const set = $.name(el) === 'set', values = !set && $.attr(el, 'values');
  const from = !set && $.attr(el, 'from'), to = $.attr(el, 'to'), by = $.attr(el, 'by');
  const delta = !set && values === null && to === null;
  const implicit = !set && values === null && from === null;
  const parts = set ? [to] : values !== null ? svgParts(values) : [from ?? (motion ? '0,0' : '0'), delta ? by : to];
  // The interval remains observable even if it supplies no value.
  const covers = motion || parts.every(s => s !== null && (s !== '' || name === 'class' || name === 'd' || name === 'path'));
  const mode = $.attr(el, 'calcMode') || (motion ? 'paced' : 'linear');
  if (!['linear','spline','paced','discrete'].includes(mode)) ok = false;
  const discrete = mode === 'discrete' || name === 'class';
  let times = null, splines = null, keyPoints = null, rotate = 0;
  if (motion) {
    const attr = ($.attr(el,'rotate') || '').trim();
    if (attr === 'auto' || attr === 'auto-reverse') rotate = attr;
    else {
      const angle = readAngle(attr);
      if (angle) rotate = angleDegrees(angle)*Math.PI/180;
    }
    const keys = $.attr(el,'keyPoints');
    if (keys !== null) {
      const raw = svgParts(keys);
      keyPoints = raw.map(Number);
      if (raw.length < 2 || keyPoints.some((v,i) => !raw[i] || !(v >= 0 && v <= 1)) ||
          $.attr(el,'keyTimes') === null) ok = false;
    }
  }
  if ((mode !== 'paced' || keyPoints) && $.attr(el, 'keyTimes') !== null) {
    const raw = svgParts($.attr(el, 'keyTimes'));
    times = raw.map(Number);
    if ((!motion && times.length !== parts.length) || (keyPoints && times.length !== keyPoints.length) ||
        (motion && !discrete && times.length < 2) || times[0] !== 0 ||
        times.some((v,i) => !raw[i] || !(v >= 0 && v <= 1) || v < times[i-1]) ||
        (!discrete && times.length > 1 && times[times.length-1] !== 1)) ok = false;
  }
  if (mode === 'spline') {
    splines = svgParts($.attr(el, 'keySplines') || '').map(s => {
      const coords = s.split(/[ ,\t\r\n]+/).map(Number);
      return coords.length === 4 && coords.every(v => v >= 0 && v <= 1) ? bezier(...coords) : null;
    });
    const count = motion ? (times?.length || (parts[1] === null ? 2 : parts.length)) : parts.length;
    if (splines.length !== count - 1 || splines.includes(null)) ok = false;
  }
  const dur = svgDuration(el);
  const duration = dur > 0 ? dur : Infinity;
  const count = $.attr(el, 'repeatCount'), repeat = $.attr(el, 'repeatDur');
  const limit = svgSeconds(repeat || '');
  const iterations = count === 'indefinite' || (count === null && repeat !== null) ? Infinity : +count > 0 && Number.isFinite(+count) ? +count : 1;
  const span = Math.min(duration * iterations, limit > 0 ? limit : Infinity);
  const sync = [];
  for (const attr of ['begin','end']) {
    for (const token of ($.attr(el,attr) || '').split(';')) {
      const m = /^(.+)\.(begin|end)\s*([+-].+)?$/.exec(token.trim());
      if (!m) continue;
      const offset = svgSeconds((m[3] || '0').replace(/\s/g,''));
      if (Number.isFinite(offset)) sync.push({id:m[1].replace(/\\\./g,'.'), end:m[2] === 'end', stop:attr === 'end', offset});
    }
  }
  const listen = svgListenFor(el);
  const hasEffect = ok && covers;
  // Path data (including a dynamically attached mpath) takes
  // precedence over values/from/to/by. Its endpoint count is dynamic.
  const path = motion && ($.attr(el,'path') !== null || parts[1] === null);
  const vectors = hasEffect && vector ? svgVectors(parts,transform,implicit,delta,name) : null;
  const inherits = parts.includes('inherit');
  const paths = hasEffect && (name === 'd' || name === 'path') && !inherits ? svgPathValues(parts,implicit,delta) : null;
  return { name, paint, transform, vector, vectors, numbers: null, implicit, inherits, listed: values !== null && !set, paths, hasEffect, sync, listen, parts, mode, times, splines, discrete, duration, span,
    keyPoints, rotate, values:motion ? svgMotionValues(parts,delta,mode) : null,
    starts: svgTimes($.attr(el, 'begin') ?? '0'), ends: svgTimes($.attr(el, 'end') || ''),
    restart: $.attr(el,'restart'), freeze: $.attr(el, 'fill') === 'freeze',
    delta, underlying: implicit && !delta,
    sum: !set && (implicit && !path ? delta : $.attr(el, 'additive') === 'sum'),
    accumulate: !set && !(implicit && !delta && !path) && $.attr(el, 'accumulate') === 'sum' };
};
const svgAnimationTarget = el => {
  const h = $.attr(el, 'href') ?? $.attr(el, 'xlink:href');
  if (h) return h[0] === '#' && h.length > 1 ? $.byId(docOf(el), h.slice(1)) : null;
  const parent = $.parent(el);
  return parent && $.kind(parent) === 1 ? parent : null;
};
const svgMount = el => {
  const root = $.connected(el) ? svgRootOf(el) : null;
  if (!root) { svgTracks.delete(el); return; }
  const plan = svgTrackPlan(el), prev = svgTracks.get(el);
  for (const { type } of plan.listen) (svgEvents ||= new Set()).add(type);
  svgTracks.set(el, { el, plan, clock:svgClock(root), starts:prev?.starts || [], ends:prev?.ends || [], last:prev?.last });
};
// What moves in a file that a <use> shows something of goes by the time of the
// drawing the first of those is in.
const svgFileTracks = (doc, user) => {
  const root = svgRootOf(user);
  if (!root) return;
  for (const el of $.query(doc, 'animate, set, animateTransform, animateMotion', true)) {
    if ($.ns(el) !== 1 || svgTracks.has(el)) continue;
    const plan = svgTrackPlan(el);
    if (plan.hasEffect) svgTracks.set(el, { el, plan, clock: svgClock(root), starts: [], ends: [] });
  }
};
// A decoded SVG is inert. Sample its vector animations on the image
// timeline without dispatching script events into the image document.
const svgImageTracks = (root, image) => {
  for (const el of $.query(root, 'animate, set, animateTransform', true)) {
    if ($.ns(el) !== 1) continue;
    const plan = svgTrackPlan(el);
    if (!plan.hasEffect) continue;
    let track = svgTracks.get(el);
    if (!track) {
      const clock = svgClock(root);
      clock.origin = svgElapsed();
      track = {el, plan, clock, starts:[], ends:[], images:new Set(), root};
      svgTracks.set(el,track);
    }
    track.images.add(image);
  }
};
// All lengths in an interval are converted against the current viewport.
// Retain the unit of the nearer endpoint for SVGLength.unitType.
const svgTrackLength = (target, way, text) => {
  const m = LENGTH.exec(text);
  if (m) {
    const u = lc(m[2] || '');
    if (svgLengthUnit(u)) return [+m[1] * unitSize(target, u, way), u];
  } else if (text.startsWith('calc(')) {
    const parsed = CSSV.computing(COMPUTED.contextOf(target, ''), () =>
      CSSV.matchAll(CSSV.compile('<length-percentage>'), CSSV.tokenize(text)));
    const parts = parsed && lengthParts(CSSV.join(parsed));
    if (parts) return [parts[0] + parts[1] * percentOf(target, way) / 100, 'px'];
  }
  return null;
};
const svgSegment = (p, progress, times = p.times, length = p.parts.length) => {
  const last = length - 1;
  if (!last || progress >= 1) return [last, 0];
  const count = p.discrete ? last+1 : last;
  let i = times ? 0 : Math.floor(progress*count);
  if (times) while (i < last && times[i+1] <= progress) i++;
  if (i === last || p.discrete) return [i, 0];
  const part = times ? (progress-times[i])/(times[i+1]-times[i]) : progress*count-i;
  return [i, p.splines ? p.splines[i](part) : part];
};
// Parse the entire tuple. Ignoring bad tokens would shift subsequent
// coordinates and turn an invalid animation into a valid one.
const svgTupleNumbers = text => {
  if (!text || !text.trim()) return null;
  const tokens = text.trim().split(/\s*,\s*|\s+/);
  if (!tokens.every(t => /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i.test(t) && Number.isFinite(+t))) return null;
  return tokens.map(Number);
};
const svgTransformArgs = (kind,v) => {
  if (!v || !TRANSFORM_ARGS[kind].includes(v.length)) return null;
  if (v.length === 1) {
    if (kind === 'translate') return [v[0],0];
    if (kind === 'scale') return [v[0],v[0]];
    if (kind === 'rotate') return [v[0],0,0];
  }
  return v;
};
const svgVectors = (parts,kind,implicit,delta,name,numbers) => {
  const values = parts.map(text => {
    const v = svgTupleNumbers(text);
    if (!v) return null;
    if (kind) return svgTransformArgs(kind,v);
    if (name === 'points') return v.length%2 === 0 ? v : null;
    if (name === 'viewBox') return v.length === 4 ? v : null;
    const { integer, size } = numbers;
    if (integer && !v.every(Number.isInteger)) return null;
    if (size === 2 && v.length === 1) return [v[0],v[0]];
    return !size || v.length === size ? v : null;
  });
  const last = values[values.length-1];
  if (!last) return null;
  if (implicit) values[0] = last.map(() => 0);
  if (values.some(v => !v || v.length !== last.length)) return null;
  if (delta) values[1] = values[1].map((x,i) => x + values[0][i]);
  return values;
};
const svgVectorSample = (p,target,previous,time) => {
  const kind = p.transform, values = p.vectors;
  const last = values[values.length-1];
  let base, start = values[0];
  if (p.underlying || p.sum) {
    const attr = $.attr(target,p.name) || '';
    if (kind) {
      base = previous?.transforms || readTransform(attr);
      if (p.underlying && base.length === 1 && base[0][0] === kind) start = svgTransformArgs(kind,base[0][1]);
    } else {
      base = previous?.points || previous?.numbers || (p.numbers ? p.numbers.base(target) : svgTupleNumbers(attr));
      if (base && base.length !== last.length) return null;
      if (p.underlying && base) start = base;
    }
  }
  const [i,f] = svgSegment(p,time.progress);
  const out = (i ? values[i] : start).map((x,j) => {
    if (f) x += (values[i+1][j]-x)*f;
    if (p.accumulate) x += time.iteration*last[j];
    if (!kind && p.sum && base) x += base[j];
    return x;
  });
  if (!out.every(Number.isFinite)) return null;
  if (p.name === 'points') return {points:out};
  if (!kind) {
    if (p.name === 'viewBox' && (out[2] < 0 || out[3] < 0)) return null;
    return {numbers:p.numbers?.integer ? out.map(Math.round) : out};
  }
  // Keep the typed list for animVal. Only the renderer needs a matrix.
  const transforms = p.sum ? [...base,[kind,out]] : [[kind,out]];
  const matrix = transforms.reduce((m,t) => m.multiply(transformMatrix(t)),new DOMMatrix()).toString();
  return {transforms, matrix, css:p.name === 'transform' ? matrix : null};
};
// Which of the values that can't be mixed is on.
const svgPick = (p, time) => {
  const last = p.parts.length-1;
  if (p.underlying) return p.mode === 'discrete' || time.progress > 0.5 ? p.parts[last] : null;
  if (!last) return p.parts[0];
  if (!p.listed && p.mode !== 'discrete') return p.parts[time.progress > 0.5 ? 1 : 0];
  let i = p.times ? 0 : Math.min(last,Math.floor(time.progress*(last+1)));
  if (p.times) while (i < last && p.times[i+1] <= time.progress) i++;
  return p.parts[i];
};
const svgKindSample = (p,kind,target,previous,time) => {
  if (kind.text) {
    const text = p.delta ? null : svgPick(p,time);
    return text === null ? null : { text: text.trim() };
  }
  if (p.numbers !== kind) {
    p.numbers = kind;
    p.vectors = svgVectors(p.parts,null,p.implicit,p.delta,p.name,kind);
  }
  return p.vectors && svgVectorSample(p,target,previous,time);
};
// Properties go through the values of CSS animations.
const svgStyleSample = (p,target,previous,time) => {
  const { name } = p, said = text => COMPUTED.computeFor(target,'',name,text);
  if (!svgSmoothName.test(name)) {
    const text = p.delta ? null : svgPick(p,time), value = text && said(text);
    return value ? { css: value } : null;
  }
  const values = p.parts.map((text,i) => !i && p.implicit ? null : said(text)), last = values[values.length-1];
  if (values.some((v,i) => !v && (i || !p.implicit))) return null;
  const base = previous?.css || $.computed(target,name,true) || $.style(target,name);
  const add = (a,b) => name === 'stroke-dasharray' ? b : compositeValue(name,a,b,'add',target);
  if (p.delta) {
    values[1] = add(p.implicit ? base : values[0],last);
    if (p.implicit) values[0] = base;
  } else if (p.implicit) values[0] = base;
  const [i,f] = svgSegment(p,time.progress), a = values[i];
  let css = f ? mix(name,a,values[i+1],f) ?? (f > 0.5 ? values[i+1] : a) : a;
  if (p.accumulate && time.iteration) {
    const m = /^(-?[\d.]+(?:e[-+]?\d+)?)([a-z%]*)$/.exec(last);
    if (m) css = add(css,m[1]*time.iteration + m[2]);
  }
  if (p.sum && !p.implicit) css = add(base,css);
  return css ? { css } : null;
};
// Motion has a separate transform in parent coordinates. The authored
// transform and its computed CSS value stay unchanged during playback.
const svgMotionPoint = text => {
  const v = svgTupleNumbers(text);
  return v?.length === 2 ? v : null;
};
const svgMotionValues = (parts,delta,mode) => {
  const points = parts.map(svgMotionPoint);
  if (points.includes(null)) return null;
  if (delta) {
    points[1][0] += points[0][0];
    points[1][1] += points[0][1];
  }
  let times = null;
  if (mode === 'paced' && points.length > 2) {
    const distances = [0];
    for (let i=1; i<points.length; i++) {
      const [x,y] = points[i-1];
      distances.push(distances[i-1] + Math.hypot(points[i][0]-x,points[i][1]-y));
    }
    const total = distances[distances.length-1];
    if (total) times = distances.map(s => s/total);
  }
  return {points,times};
};
const svgMotionSample = (track, previous, time) => {
  const {el,plan:p} = track;
  let source = null;
  for (let child=$.first(el); child; child=$.next(child)) {
    if ($.kind(child) !== 1 || $.ns(child) !== 1 || $.name(child) !== 'mpath') continue;
    const ref = svgAnimationTarget(child);
    if (ref && $.ns(ref) === 1 && /^(path|circle|ellipse|line|polyline|polygon|rect)$/.test($.name(ref))) {
      source = ref;
      break;
    }
  }
  if (!source && $.attr(el,'path') !== null) source = el;
  let x,y,dx,dy,endX,endY;
  if (source) {
    if (p.discrete && !p.keyPoints) {
      const vertices = $.svgInfo(source,7);
      if (!vertices || p.times && p.times.length !== vertices.length/2) return null;
      const [index] = svgSegment(p,time.progress,p.times,vertices.length/2);
      const i = index*2, j = i || (vertices.length > 2 ? 2 : 0);
      x = vertices[i]; y = vertices[i+1];
      dx = j ? vertices[j]-vertices[j-2] : 0;
      dy = j ? vertices[j+1]-vertices[j-1] : 0;
      endX = vertices[vertices.length-2]; endY = vertices[vertices.length-1];
    } else {
      let fraction = time.progress;
      if (p.keyPoints || p.times || p.splines) {
        const count = p.keyPoints?.length || p.times?.length || 2;
        const [i,f] = svgSegment(p,time.progress,p.times,count);
        if (p.keyPoints) {
          fraction = p.keyPoints[i];
          if (f) fraction += (p.keyPoints[i+1]-fraction)*f;
        } else fraction = (i+f)/(count-1);
      }
      const point = $.svgInfo(source,6,fraction);
      if (!point) return null;
      [x,y,dx,dy,endX,endY] = point;
    }
  } else {
    // Points along the way say how far, unless the pace does.
    const keys = p.mode === 'paced' ? null : p.keyPoints;
    if (!p.values || !p.keyPoints && p.times && p.times.length !== p.parts.length) return null;
    const {points,times} = p.values, last = points.length-1;
    let progress = time.progress;
    if (keys) {
      const [k,part] = svgSegment(p,progress,p.times,keys.length);
      progress = keys[k] + (part ? (keys[k+1]-keys[k])*part : 0);
    }
    const [i,f] = svgSegment(p,progress,times || (p.keyPoints ? null : p.times));
    const start = p.underlying && previous ? [previous[4],previous[5]] : points[0];
    const j = Math.min(i,last-1);
    const left = j > 0 ? points[j] : start, right = points[j+1];
    dx = right[0]-left[0]; dy = right[1]-left[1];
    [x,y] = i ? points[i] : start;
    x += dx*f; y += dy*f;
    [endX,endY] = points[last];
  }
  if (p.accumulate) { x += time.iteration*endX; y += time.iteration*endY; }
  let a = p.rotate;
  if (a === 'auto' || a === 'auto-reverse') {
    a = (dx || dy ? Math.atan2(dy,dx) : 0) + (a === 'auto-reverse' ? Math.PI : 0);
  }
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(a)) return null;
  const c = Math.cos(a), s = Math.sin(a);
  if (previous && p.sum) {
    const [u,v,,,tx,ty] = previous;
    return [u*c-v*s,v*c+u*s,-v*c-u*s,u*c-v*s,tx+u*x-v*y,ty+v*x+u*y];
  }
  return [c,s,-s,c,x,y];
};
const svgPaintValue = (target, name, text) => {
  if (name.endsWith('opacity')) {
    const v = text.endsWith('%') ? Number(text.slice(0,-1))/100 : Number(text);
    return Number.isFinite(v) ? [v] : null;
  }
  const tokens = CSSV.tokenize(text);
  if (tokens.length !== 1) return null;
  if (tokens[0].l === 'inherit') {
    const up = $.parent(target), text = $.computed(up,name,true) ?? $.style(up,name);
    return text && lc(text) !== 'inherit' ? svgPaintValue(up,name,text) : null;
  }
  if (tokens[0].l === 'currentcolor') return rgba($.style(target,'color'));
  const c = CSSV.computing(COMPUTED.contextOf(target,''), () => CSSV.readColor(tokens[0]));
  return c && !c.text ? CSSV.colorBytes(c) : null;
};
// Use the same absolute command coordinates as CSS path interpolation.
// An empty path is a discrete value. Malformed path data invalidates the effect.
const svgPathMatch = (a,b) => a.length === b.length && a.every(([cmd],i) => cmd === b[i][0]);
const svgPathValues = (parts,implicit,delta) => {
  const values = parts.map((s,i) => {
    if ((!i && implicit) || !s.trim()) return [];
    return CSSP.pathData('path("' + s.replace(/[\n\r\f]/g,' ') + '")',true)?.segments;
  });
  if (values.some(v => !v)) return null;
  if (delta) {
    const [from,by] = values;
    if (!by.length) return null;
    if (implicit) values[0] = by.map(([cmd,args]) => [cmd,args.map(() => 0)]);
    else {
      if (!svgPathMatch(from,by)) return null;
      values[1] = from.map(([cmd,args],i) => [cmd,args.map((x,j) => x + by[i][1][j])]);
    }
  }
  return values;
};
const svgPathSample = (p,target,previous,time) => {
  if (p.inherits) p.paths = p.parts.map(s => s === 'inherit' ? CSSP.pathData($.computed($.parent(target),'d'),true)?.segments || [] : svgPathValues([s],false,false)?.[0]);
  if (!p.paths || p.paths.includes(undefined)) return null;
  let base;
  if (p.underlying || p.sum) {
    base = previous?.segments ?? (p.name === 'path' ? svgPathValues([$.attr(target,'path') ?? ''],false,false)?.[0] :
      CSSP.pathData($.computed(target,'d',true) ?? $.computed(target,'d'),true)?.segments) ?? [];
  }
  const [i,f] = svgSegment(p,time.progress);
  const a = !i && p.underlying ? base : p.paths[i], b = f ? p.paths[i+1] : a;
  const mix = a !== b && svgPathMatch(a,b);
  const start = mix || f < 0.5 ? a : b;
  const last = p.paths[p.paths.length-1], repeats = p.accumulate && time.iteration;
  if ((p.sum && !svgPathMatch(start,base)) || (repeats && !svgPathMatch(start,last))) return null;
  const segments = start.map(([cmd,args],k) => [cmd,args.map((x,j) => {
    if (mix) x += f*(b[k][1][j]-x);
    if (repeats) x += repeats*last[k][1][j];
    if (p.sum) x += base[k][1][j];
    return cmd === 'A' && (j === 3 || j === 4) ? +(x >= 0.5) : x;
  })]);
  if (p.name === 'path') return {segments,data:segments.map(([cmd,args]) => cmd + args.join(' ')).join('')};
  return {segments,css:segments.length ? CSSP.pathValue({segments,fill:'',box:''}) : 'none'};
};
const svgSamplePaint = (p, target, previous, time) => {
  const [i, f] = svgSegment(p,time.progress);
  // `none` and pictures can only be switched on and off.
  const only = !p.name.endsWith('opacity') && !p.delta && !p.sum && p.parts.some((t,j) => (j || !p.implicit) && !svgPaintValue(target,p.name,t));
  if (only) {
    const said = text => COMPUTED.computeFor(target,'',p.name,text), text = svgPick(p,time);
    return text && p.parts.every((t,j) => !j && p.implicit || said(t)) ? {css:said(text)} : null;
  }
  const parts = p.parts.map(t => svgPaintValue(target,p.name,t));
  let base;
  if (p.sum || p.underlying) {
    base = previous?.channels || svgPaintValue(target,p.name,$.computed(target,p.name,true) ?? $.style(target,p.name));
    if (!base) return null;
    if (p.underlying) parts[0] = base;
    else if (p.delta && p.parts[0] === '0') parts[0] = base.map(() => 0);
  }
  if (parts.includes(null)) return null;
  if (p.delta) parts[1] = parts[0].map((v,j) => v+parts[1][j]);
  // SVG interpolates the color channels independently. Keep fractional
  // channels through additive composition and round once for CSS.
  const channels = parts[i].map((v,j) => {
    if (f) v += (parts[i+1][j] - v)*f;
    if (p.accumulate) v += time.iteration*parts[parts.length-1][j];
    if (p.sum) v += base[j];
    return v;
  });
  const css = channels.length === 1 ? String(Math.min(1,Math.max(0,channels[0]))) : CSSV.rgbText(...channels);
  return {css, channels};
};
const svgInterpolateAngle = (p, target, previous, time) => {
  const parts = p.parts.map(readAngle);
  if (parts.includes(null)) return null;
  const base = previous || markerAngle(target).get();
  if (p.underlying) parts[0] = base;
  const [i,f] = svgSegment(p,time.progress);
  const left = parts[i], right = parts[i+1];
  if (left.type !== 2 || right && right.type !== 2) {
    if (p.sum || p.delta) return null;
    return f >= 0.5 ? right : left;
  }
  const degrees = parts.map(angleDegrees);
  if (p.delta) degrees[1] += degrees[0];
  let v = degrees[i];
  if (f) v += (degrees[i+1] - v)*f;
  if (p.accumulate) v += time.iteration*degrees[degrees.length-1];
  if (p.sum) v += angleDegrees(base);
  const u = f > 0.5 ? right.u : left.u;
  return angleValue(v / angleScale[u],u);
};
const svgInterpolateLength = (p, target, way, base, progress, iteration, parts = p.parts) => {
  const values = parts.map(s => svgTrackLength(target, way, s));
  if (values.includes(null)) return null;
  if (p.underlying) values[0] = base;
  if (p.delta) values[1][0] += values[0][0];
  const last = values.length - 1;
  let times = p.times;
  if (p.mode === 'paced' && last > 1) {
    const distances = [0];
    for (let i=1; i<=last; i++) distances.push(distances[i-1] + Math.abs(values[i][0] - values[i-1][0]));
    if (distances[last]) times = distances.map(d => d / distances[last]);
  }
  const [i, fraction] = svgSegment(p, progress, times);
  let [value, unit] = values[i];
  if (fraction) {
    value += (values[i+1][0] - value) * fraction;
    if (fraction >= 0.5) unit = values[i+1][1];
  }
  if (p.accumulate) value += values[last][0] * iteration;
  if (p.sum) value += base[0];
  return Number.isFinite(value) ? [value, unit] : null;
};
const svgInterpolateList = (p, target, way, prior, time) => {
  const parts = p.parts.map(words);
  if (p.delta && p.sum && p.parts[0] === '0') parts[0] = parts[1].map(() => '0');
  const list = [];
  const base = prior?.list || words($.attr(target, p.name) || '').map(s => svgTrackLength(target,way,s));
  if (parts.some(row => row.length !== parts[0].length)) {
    // Lists with different arity switch as a whole at the midpoint.
    if (parts.length !== 2 || p.delta) return null;
    const row = parts[time.progress < 0.5 ? 0 : 1];
    if (p.underlying && time.progress < 0.5) return null;
    for (const s of row) list.push(svgTrackLength(target,way,s));
  } else {
    for (let i=0; i<parts[0].length; i++) {
      list.push(svgInterpolateLength(p,target,way,base[i] || [0,''],time.progress,time.iteration,parts.map(row => row[i])));
    }
  }
  return list.includes(null) ? null : {list};
};
const svgTrackEvent = (track, type, detail = 0) => {
  if (track.images) return;
  setTimeout(() => {
    if (svgTracks.get(track.el) !== track) return;
    const event = new TimeEvent(SVG_TIME, type);
    event[SVG_TIME].detail = detail;
    fire(track.el, event);
  }, 0);
};
const svgStopsAt = (start,span,ends) => {
  let end = start+span;
  for (const t of ends) if (t >= start) end = Math.min(end,t);
  return end;
};
// Resolve references against this sample's document and clock. A reference
// can supply a start or a stop, and its own interval may also be dependent.
const svgSyncTimes = () => {
  const sources = new Map(), instances = new Map();
  for (const track of svgTracks.values()) for (const edge of track.plan.sync) {
    const source = svgTracks.get($.byId($.root(track.el), edge.id));
    if (!source || source.clock !== track.clock || !$.connected(source.el)) continue;
    if (!sources.has(source)) sources.set(source,[]);
    sources.get(source).push({track,edge});
  }
  if (!sources.size) return instances;
  const times = track => {
    if (!instances.has(track)) instances.set(track,{
      starts:new Set(track.plan.starts.concat(track.starts)), ends:new Set(track.plan.ends.concat(track.ends))
    });
    return instances.get(track);
  };
  const queue = [];
  for (const track of sources.keys()) {
    for (const start of times(track).starts) queue.push({track,start});
  }
  for (let i=0; i<queue.length; i++) {
    const item = queue[i], source = item.track;
    const end = svgStopsAt(item.start,source.plan.span,times(source).ends);
    for (const {track,edge} of sources.get(source)) {
      let t = (edge.end ? end : item.start) + edge.offset;
      if (!Number.isFinite(t)) continue;
      const dest = times(track);
      if (edge.stop) {
        if (dest.ends.has(t)) continue;
        dest.ends.add(t);
        if (sources.has(track)) for (const start of dest.starts) {
          if (start <= t) queue.push({track,start,parent:item});
        }
        continue;
      }
      // A zero-time cycle cannot create another instance. For a positive
      // cycle jump to the last turn at or before now and keep the next
      // boundary. Seeking hours ahead must not replay hours of events.
      if (dest.starts.has(t)) continue;
      let prior = item;
      while (prior && prior.track !== track) prior = prior.parent;
      if (prior) {
        const period = t-prior.start, now = svgTime(track.clock);
        if (!(period > 0) || prior.start > now) continue;
        if (t < now) t += Math.floor((now-t)/period)*period;
        if (dest.starts.has(t)) continue;
      }
      dest.starts.add(t);
      if (sources.has(track)) queue.push({track,start:t,parent:item});
    }
  }
  return instances;
};
// Recompute intervals from instance times on seek, including backward
// seeks. A long jump never needs to replay every intermediate iteration.
const svgTrackTime = (track, now, seeking, sync) => {
  const {plan:p} = track;
  let start = -Infinity, end = -Infinity, next = Infinity;
  const ends = sync ? sync.ends : p.ends.concat(track.ends);
  const starts = sync ? [...sync.starts] : p.starts.concat(track.starts);
  for (const t of starts.sort((a,b) => a-b)) {
    if (t <= start || (p.restart === 'whenNotActive' && t < end)) continue;
    if (t > now) { next = t; break; }
    start = t;
    end = svgStopsAt(t,p.span,ends);
    // What ended before the drawing began never was.
    if (t < 0 && end <= 0) { start = end = -Infinity; continue; }
    if (p.restart === 'never') break;
  }
  // Subtracting a fractional start from its end can add an extra
  // iteration to a frozen effect. Use the original span at its end.
  const active = now < end;
  const elapsed = !Number.isFinite(start) ? 0 : !active && end === start + p.span ? p.span : Math.min(now,end)-start;
  const cycles = elapsed / p.duration;
  const iteration = active ? Math.floor(cycles) : Math.max(0, Math.ceil(cycles)-1);
  const last = track.last;
  if (last?.active && (last.start !== start || !active)) svgTrackEvent(track,'endEvent');
  if (active) {
    if (!last?.active || last.start !== start) svgTrackEvent(track,'beginEvent');
    else if (!seeking && iteration > last.iteration) svgTrackEvent(track,'repeatEvent',iteration);
    next = Math.min(next, end, start + (iteration+1)*p.duration);
  } else if (!seeking && last && start > last.now && end > start) {
    // A short interval can fall entirely between two frames.
    svgTrackEvent(track,'beginEvent');
    svgTrackEvent(track,'endEvent');
  }
  track.last = { start, active, iteration, next, now };
  if (!Number.isFinite(start) || !(end > start) || (!active && !p.freeze)) return null;
  return { start, iteration, progress:cycles-iteration };
};
// Elements whose lengths are properties.
const svgBoxTag = /^(?:rect|circle|ellipse|image|use|foreignObject|svg)$/;
let svgNext = Infinity, svgTimer = null;
const svgSample = seeking => {
  if (!svgTracks.size && !svgSamples.size && svgTimer === null) return;
  const pending = [], samples = new Map(), sync = svgSyncTimes();
  let deadline = Infinity;
  for (const [el,track] of svgTracks) {
    if (track.images) {
      for (const image of track.images) {
        if (!$.connected(image) || image[imageInfo]?.drawing !== track.root) track.images.delete(image);
      }
      if (!track.images.size) { svgTracks.delete(el); continue; }
    } else if (!$.connected(el)) { svgTracks.delete(el); continue; }
    if (!$.svgInfo(el, 8)) continue;
    const clock = track.clock, now = svgTime(clock);
    const time = svgTrackTime(track, now, clock === seeking, sync.get(track));
    if (clock.paused === null && K.loaded) deadline = Math.min(deadline, track.last.next + clock.origin + (K.svgEpoch || 0)/1000);
    if (time && track.plan.hasEffect) pending.push({ track, time });
  }
  // Later starts have higher priority. Ties follow document order.
  pending.sort((a,b) => a.time.start-b.time.start || (a.track.el.compareDocumentPosition(b.track.el) & 2 ? 1 : -1));
  for (const {track, time} of pending) {
    const target = svgAnimationTarget(track.el), p = track.plan;
    if (!target || $.ns(target) !== 1) continue;
    const tag = $.name(target);
    const props = samples.get(target) || new Map();
    let sample;
    if (p.name === 'motion') sample = svgMotionSample(track,props.get(p.name),time);
    else if (p.name === 'd') {
      if (tag === 'path') sample = svgPathSample(p,target,props.get(p.name),time);
    } else if (p.name === 'path') {
      if (tag === 'textPath') sample = svgPathSample(p,target,props.get(p.name),time);
    } else if (p.vector) {
      if (!p.vectors ||
          (p.name === 'viewBox' && !['svg','view','symbol','marker','pattern'].includes(tag)) ||
          (p.name === 'points' && tag !== 'polygon' && tag !== 'polyline') ||
          (p.name === 'gradientTransform' && tag !== 'linearGradient' && tag !== 'radialGradient') ||
          (p.name === 'patternTransform' && tag !== 'pattern')) continue;
      sample = svgVectorSample(p,target,props.get(p.name),time);
    } else if (p.name === 'class') {
      const [i] = svgSegment(p,time.progress);
      sample = {className:p.underlying && !i ? $.attr(target,'class') || '' : p.parts[i]};
    } else if (p.name === 'orient') {
      if (tag === 'marker') sample = svgInterpolateAngle(p,target,props.get(p.name),time);
    } else if (p.paint) sample = svgSamplePaint(p,target,props.get(p.name),time);
    else if (svgStyleName.test(p.name)) sample = svgStyleSample(p,target,props.get(p.name),time);
    else if ((tag === 'text' || tag === 'tspan') && /^d?[xy]$/.test(p.name)) {
      sample = svgInterpolateList(p,target,p.name.slice(-1),props.get(p.name),time);
    } else {
      const kind = svgKindOf(tag,p.name);
      let base = null;
      if (!kind) for (let C = svgElementTypes.get(lc(tag)); C && !base; C = svgParents.get(C)) base = svgLengthTypes.get(C)?.get(p.name);
      if (kind) sample = svgKindSample(p,kind,target,props.get(p.name),time);
      if (!sample && !base) continue;
      if (base) {
      const [value,unit] = base.read(target);
      const previous = props.get(p.name) || [value * unitSize(target,unit,base.way),unit];
      sample = svgInterpolateLength(p,target,base.way,previous,time.progress,time.iteration);
      }
    }
    if (!sample) continue;
    props.set(p.name,sample);
    samples.set(target,props);
  }
  for (const target of svgSamples.keys()) if (!samples.has(target)) {
    svgSamples.delete(target);
    svgApplySample(target);
  }
  for (const [target,props] of samples) {
    let text = '', lists = null;
    for (const [name,v] of props) {
      const attr = value => ((lists ||= [])[10] ||= []).push(name,value);
      if (name === 'orient') attr(v.type === 1 ? 'auto' : v.type === 3 ? 'auto-start-reverse' : angleText(v));
      else if (v.css) text += name + ':' + v.css + ';';
      else if (v.numbers) {
        if (name === 'viewBox') (lists ||= [])[9] = v.numbers;
        else attr(v.numbers);
      } else if (v.text !== undefined) attr(v.text); else if (name === 'path') (lists ||= [])[11] = v.data;
      else if (name === 'class' || name === 'motion' || name === 'points' || name === 'gradientTransform' || name === 'patternTransform') {
        lists ||= [];
        if (name === 'class') lists[5] = v.className;
        else if (name === 'motion') lists[6] = v;
        else if (name === 'points') lists[7] = v.points;
        else lists[8] = v.matrix;
      } else if (v.list || name === 'startOffset') {
        lists ||= [];
        const index = ['x','y','dx','dy','startOffset'].indexOf(name);
        lists[index] = v.list ? v.list.map(x => x[0]) : [v[0]];
      } else {
        const axis = name === 'r' ? undefined : /^(?:cy|y|ry|height)$/.test(name) ? 'y' : 'x';
        const scale = v[1] === '%' ? unitSize(target,'%',axis) : 0;
        const value = scale ? v[0]/scale + '%' : v[0] + 'px', tag = $.name(target);
        if (svgBoxTag.test(tag)) text += name + ':' + value + ';';
        if (!svgBoxTag.test(tag) || tag === 'svg') attr(value);
      }
    }
    const old = svgSamples.get(target);
    // The copies in a <use> follow this too.
    if (text) (lists ||= [])[12] = text;
    const positions = lists && JSON.stringify(lists);
    svgSamples.set(target,{ props, text, lists, positions });
    if (old?.text !== text || old?.positions !== positions) svgApplySample(target);
  }
  if (deadline !== svgNext) {
    if (svgTimer !== null) clearTimeout(svgTimer);
    svgNext = deadline;
    svgTimer = deadline === Infinity ? null : setTimeout(() => {
      svgNext = Infinity;
      svgTimer = null;
      K.motion();
    }, Math.min(2147483647, Math.max(1, Math.ceil(deadline*1000 - K.now()))));
  }
};
const svgTimeline = el => {
  svgReceiver(el, ['animate', 'animateMotion', 'animateTransform', 'set']);
  const root = el.ownerSVGElement;
  if (!root) fail('InvalidStateError', 'No SVG time container');
  return svgClock(root);
};
const svgDuration = el => svgSeconds($.attr(el, 'dur') || '');
// Times that script or an event adds. An end says nothing to an animation
// that is not on. Long lists lose what is oldest.
const svgAddTime = (track, begin, offset) => {
  if (!begin && offset <= 0 && !track.last?.active) return;
  const list = begin ? track.starts : track.ends;
  if (list.length >= 256) list.splice(0,128);
  list.push(svgTime(track.clock) + offset);
};
const svgTrigger = (el, begin, offset) => {
  offset = svg_finite(offset, 'offset');
  const clock = svgTimeline(el);
  svgSample(clock);
  const track = svgTracks.get(el);
  if (!track) return;
  svgAddTime(track, begin, offset);
  svgSample(clock);
};
// An event that some animation waits for has been through its path.
let svgHeardTimer = null;
const svgHeard = (ev, e, path) => {
  for (const track of svgTracks.values()) for (const l of track.plan.listen) {
    if (l.type !== e.type || l.turn !== null && ev[SVG_TIME]?.detail !== l.turn) continue;
    const base = l.id === null ? svgAnimationTarget(track.el) : $.byId(docOf(track.el), l.id);
    if (!base || !path.some((s,i) => s.at === base && (!i || !e.stop && (s.target || e.bubbles)))) continue;
    svgAddTime(track, !l.stop, l.offset);
    svgHeardTimer ??= setTimeout(() => { svgHeardTimer = null; svgSample(); }, 0);
  }
};
svgEl('SVGAnimationElement', '', SVGElement, {
  get targetElement() {
    return svgAnimationTarget(this);
  },
  getStartTime() {
    svgTimeline(this);
    const track = svgTracks.get(this);
    if (track) {
      if (!track.last) svgSample();
      else K.motionCheck();
      const sample = track.last;
      if (sample?.active) return svgFloat(sample.start);
      if (Number.isFinite(sample?.next)) return svgFloat(sample.next);
    }
    fail('InvalidStateError', 'No current interval');
  },
  getCurrentTime() { return svgTime(svgTimeline(this)); },
  getSimpleDuration() {
    svgReceiver(this, ['animate', 'animateMotion', 'animateTransform', 'set']);
    const seconds = svgDuration(this);
    if (!(seconds > 0) || !Number.isFinite(seconds)) fail('NotSupportedError', 'Indefinite duration');
    return Math.fround(seconds);
  },
  beginElement() { svgTrigger(this, true, 0); },
  beginElementAt(offset) { svgTrigger(this, true, offset); },
  endElement() { svgTrigger(this, false, 0); },
  endElementAt(offset) { svgTrigger(this, false, offset); },
});
for (const [c, t] of [['Animate', 'animate'], ['AnimateMotion', 'animateMotion'], ['AnimateTransform', 'animateTransform'], ['Set', 'set']]) svgEl(`SVG${c}Element`, t, G.SVGAnimationElement);
svgEl('SVGMPathElement', 'mpath'); svgStrings(G.SVGMPathElement, 'href');
Object.defineProperty(SVGElement.prototype, 'viewportElement', { configurable: true, enumerable: true, get() { if (!$.isNode(this) || $.ns(this) !== 1) throw new TypeError('Illegal invocation'); for (let p = this.parentElement; p && $.ns(p) === 1; p = p.parentElement) if (isViewport(p)) return p; return null; } });
Object.defineProperty(SVGElement.prototype, 'ownerSVGElement', { configurable: true, enumerable: true, get() { if (!$.isNode(this) || $.ns(this) !== 1) throw new TypeError('Illegal invocation'); return isViewport(this) && !isInnerViewport(this) ? null : this.viewportElement; } });
lazily(SVGElement, 'className', n => newPart(SVGAnimatedString, {
  get: () => $.attr(n,'class') || '', put: v => n.setAttribute('class',v),
  animated() {
    if (svgTracks.size || svgSamples.size) K.motionCheck();
    return svgSamples.get(n)?.props.get('class')?.className ?? this.get();
  }
}));
const stringList = svgList('SVGStringList', String, {
  read: (text, s) => s.attr === 'systemLanguage'
    ? text.split(',').map(part => part.trim())
    : text.trim().split(/[\t\n\r ]+/).filter(Boolean),
  text: value => value,
});
for (const C of [G.SVGGraphicsElement, G.SVGAnimationElement]) {
  for (const attr of ['requiredExtensions', 'systemLanguage']) lazily(C, attr, n => stringList(n, attr));
}
onHandlers(G.SVGAnimationElement.prototype, ['begin', 'end', 'repeat'], {begin:'beginEvent', end:'endEvent', repeat:'repeatEvent'});
class SVGUnitTypes { constructor() { illegal(); } }
constants(SVGUnitTypes, ['SVG_UNIT_TYPE_UNKNOWN', 'SVG_UNIT_TYPE_USERSPACEONUSE', 'SVG_UNIT_TYPE_OBJECTBOUNDINGBOX']);
tag(SVGUnitTypes, 'SVGUnitTypes');
Object.defineProperty(Document.prototype, 'rootElement', {
  configurable: true, enumerable: true,
  get() {
    if (!$.isNode(this) || $.kind(this) !== 9) throw new TypeError('Illegal invocation');
    const root = this.documentElement;
    return root && $.ns(root) === 1 && $.name(root) === 'svg' ? root : null;
  },
});

