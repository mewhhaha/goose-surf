// -------------------------------------------------------------- canvas
// The drawing itself is the engine's ($.draw, $.strokePath, ...). Paths are
// lists of numbers (see ks_canvas.goose), matrices [a, b, c, d, e, f].
const CV = $.symbol('canvas'), PEN = $.symbol('path'), PAINT = $.symbol('paint'), PIXELS = $.symbol('pixels'), BITMAP = $.symbol('bitmap'), OFFSCREEN = $.symbol('offscreen'), PICTURE = $.symbol('picture');
const ops = ['source-over', 'source-in', 'source-out', 'source-atop', 'destination-over', 'destination-in', 'destination-out', 'destination-atop', 'lighter', 'copy', 'xor', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light', 'soft-light', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity', 'clear'];
const times = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const undo = m => { const d = m[0] * m[3] - m[1] * m[2]; if (!d || !Number.isFinite(d)) return null; return [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d, (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d]; };
const UNIT = [1, 0, 0, 1, 0, 0];
const finite = l => l.every(Number.isFinite);
const through = (path, m) => {
  const out = [];
  for (let i = 0; i < path.length;) {
    const op = path[i++], n = op === 4 ? 0 : op === 2 ? 4 : op === 3 ? 6 : 2;
    out.push(op);
    for (let k = 0; k < n; k += 2) { const x = path[i + k], y = path[i + k + 1]; out.push(m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]); }
    i += n;
  }
  return out;
};
// (v - v is NaN for what is not finite. A call for each number costs more.)
const clampFin = v => (v - v === 0 ? v : (v < 0 ? -1e150 : 1e150));
// A path being made, in the space of its matrix.
class Pen {
  constructor() { this.list = []; this.m = UNIT; this.x = this.y = this.sx = this.sy = 0; }
  put(op, ...l) { const m = this.m; this.list.push(op); for (let i = 0; i < l.length; i += 2) this.list.push(this.x = clampFin(m[0] * l[i] + m[2] * l[i + 1] + m[4]), this.y = clampFin(m[1] * l[i] + m[3] * l[i + 1] + m[5])); }
  here() { const u = undo(this.m); return u ? [u[0] * this.x + u[2] * this.y + u[4], u[1] * this.x + u[3] * this.y + u[5]] : [this.x, this.y]; }
  move(x, y) { if (!finite([x, y])) return; this.put(0, x, y); this.sx = this.x; this.sy = this.y; }
  begin(x, y) { if (!this.list.length) this.move(x, y); }
  line(x, y) { if (!finite([x, y])) return; if (!this.list.length) this.move(x, y); else this.put(1, x, y); }
  quad(a, b, x, y) { if (!finite([a, b, x, y])) return; this.begin(a, b); this.put(2, a, b, x, y); }
  curve(a, b, c, d, x, y) { if (!finite([a, b, c, d, x, y])) return; this.begin(a, b); this.put(3, a, b, c, d, x, y); }
  close() { if (!this.list.length) return; this.list.push(4); this.x = this.sx; this.y = this.sy; }
  rect(x, y, w, h) { if (!finite([x, y, w, h])) return; this.move(x, y); this.put(1, x + w, y); this.put(1, x + w, y + h); this.put(1, x, y + h); this.close(); this.move(x, y); }
  ellipse(x, y, rx, ry, turn, from, to, back) {
    if (!finite([x, y, rx, ry, turn, from, to])) return;
    if (rx < 0 || ry < 0) fail('IndexSizeError', `The radius provided (${rx < 0 ? rx : ry}) is negative.`);
    const full = 2 * Math.PI;
    let sweep = to - from;
    if (to !== from) {
      if (!back) sweep = sweep >= full ? full : ((((sweep % full) + full) % full) || full);
      else sweep = -sweep >= full ? -full : -(((((-sweep) % full) + full) % full) || full);
    }
    // Straight into the list, with the turn and the radii in one matrix: a chart
    // draws thousands of circles, and an array for each point adds up.
    const co = Math.cos(turn), si = Math.sin(turn), m = this.m, list = this.list;
    const ax = rx * (m[0] * co + m[2] * si), ay = rx * (m[1] * co + m[3] * si), bx = ry * (m[2] * co - m[0] * si), by = ry * (m[3] * co - m[1] * si);
    const cx = m[0] * x + m[2] * y + m[4], cy = m[1] * x + m[3] * y + m[5];
    let c = Math.cos(from), s = Math.sin(from), px = clampFin(ax * c + bx * s + cx), py = clampFin(ay * c + by * s + cy);
    if (list.length) list.push(1, px, py); else { list.push(0, px, py); this.sx = px; this.sy = py; }
    if (sweep && (rx !== 0 || ry !== 0)) {
      const n = Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9), d = sweep / n, k = 4 / 3 * Math.tan(d / 4);
      for (let i = 0; i < n; i++) {
        const end = from + d * i + d, c2 = Math.cos(end), s2 = Math.sin(end);
        const u = c - k * s, v = s + k * c, p = c2 + k * s2, q = s2 - k * c2;
        px = clampFin(ax * c2 + bx * s2 + cx); py = clampFin(ay * c2 + by * s2 + cy);
        list.push(3, clampFin(ax * u + bx * v + cx), clampFin(ay * u + by * v + cy), clampFin(ax * p + bx * q + cx), clampFin(ay * p + by * q + cy), px, py);
        c = c2; s = s2;
      }
    }
    this.x = px; this.y = py;
  }
  arcTo(x1, y1, x2, y2, r) {
    if (!finite([x1, y1, x2, y2, r])) return;
    if (r < 0) fail('IndexSizeError', `The radius provided (${r}) is negative.`);
    this.begin(x1, y1);
    if (!undo(this.m)) return;
    const [x0, y0] = this.here(), ax = x0 - x1, ay = y0 - y1, bx = x2 - x1, by = y2 - y1, la = Math.hypot(ax, ay), lb = Math.hypot(bx, by), cross = ax * by - ay * bx;
    if (la < 1e-12 || lb < 1e-12 || r === 0 || Math.abs(cross) < 1e-9 * la * lb) { this.line(x1, y1); return; }
    const angle = Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by) / (la * lb)))), d = r / Math.tan(angle / 2);
    const px = x1 + ax / la * d, py = y1 + ay / la * d, qx = x1 + bx / lb * d, qy = y1 + by / lb * d;
    const mx = ax / la + bx / lb, my = ay / la + by / lb, ml = Math.hypot(mx, my), h = r / Math.sin(angle / 2), cx = x1 + mx / ml * h, cy = y1 + my / ml * h;
    this.line(px, py);
    this.ellipse(cx, cy, r, r, 0, Math.atan2(py - cy, px - cx), Math.atan2(qy - cy, qx - cx), cross > 0);
  }
  roundRect(x, y, w, h, radii) {
    const list = radii === undefined ? [0] : typeof radii === 'object' && radii !== null && typeof radii[Symbol.iterator] === 'function' ? [...radii] : [radii];
    if (list.length < 1 || list.length > 4) throw new RangeError(`Failed to execute 'roundRect' on 'CanvasPath': ${list.length} radii provided. Between one and four radii are necessary.`);
    const r = list.map(p => (typeof p === 'object' && p !== null ? { x: toDouble(p.x, 0), y: toDouble(p.y, 0) } : { x: p === undefined ? 0 : +p, y: p === undefined ? 0 : +p }));
    if (!finite([x, y, w, h, ...r.flatMap(p => [p.x, p.y])])) return;
    for (const p of r) if (p.x < 0 || p.y < 0) throw new RangeError(`Failed to execute 'roundRect' on 'CanvasPath': Radius value ${p.x < 0 ? p.x : p.y} is negative.`);
    let [a, b, c, d] = r.length === 4 ? r : r.length === 3 ? [r[0], r[1], r[2], r[1]] : r.length === 2 ? [r[0], r[1], r[0], r[1]] : [r[0], r[0], r[0], r[0]];
    if (w < 0) { [a, b, c, d] = [b, a, d, c]; }
    if (h < 0) { [a, b, c, d] = [d, c, b, a]; }
    const cw = w >= 0, ch = h >= 0;
    const W = Math.abs(w), H = Math.abs(h), k = Math.min(1, ...[[W, a.x + b.x], [W, d.x + c.x], [H, a.y + d.y], [H, b.y + c.y]].map(([s, t]) => (t > s ? s / t : 1)));
    const q = p => ({ x: p.x * k, y: p.y * k });
    a = q(a); b = q(b); c = q(c); d = q(d);
    const L = Math.min(x, x + w), T = Math.min(y, y + h), R = L + W, B = T + H, z = 0.5522847498307936;
    const go = [
      () => { this.put(1, R - b.x, T); if (b.x && b.y) this.put(3, R - b.x * (1 - z), T, R, T + b.y * (1 - z), R, T + b.y); },
      () => { this.put(1, R, B - c.y); if (c.x && c.y) this.put(3, R, B - c.y * (1 - z), R - c.x * (1 - z), B, R - c.x, B); },
      () => { this.put(1, L + d.x, B); if (d.x && d.y) this.put(3, L + d.x * (1 - z), B, L, B - d.y * (1 - z), L, B - d.y); },
      () => { this.put(1, L, T + a.y); if (a.x && a.y) this.put(3, L, T + a.y * (1 - z), L + a.x * (1 - z), T, L + a.x, T); },
    ];
    if (cw === ch) { this.move(L + a.x, T); for (const f of go) f(); } else {
      // the other way around
      this.move(L + a.x, T);
      if (a.x && a.y) this.put(3, L + a.x * (1 - z), T, L, T + a.y * (1 - z), L, T + a.y);
      this.put(1, L, B - d.y); if (d.x && d.y) this.put(3, L, B - d.y * (1 - z), L + d.x * (1 - z), B, L + d.x, B);
      this.put(1, R - c.x, B); if (c.x && c.y) this.put(3, R - c.x * (1 - z), B, R, B - c.y * (1 - z), R, B - c.y);
      this.put(1, R, T + b.y); if (b.x && b.y) this.put(3, R, T + b.y * (1 - z), R - b.x * (1 - z), T, R - b.x, T);
    }
    this.close();
    this.move(x, y);
  }
  // an SVG path's data
  svg(text) {
    const word = /\s*,?\s*([a-df-z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)/iy, flag = /\s*,?\s*([01])/y;
    let at = 0, cmd = '', x = 0, y = 0, sx = 0, sy = 0, cx = null, cy = null, qx = null, qy = null;
    const next = re => { re.lastIndex = at; const m = re.exec(text); if (!m) return null; at = re.lastIndex; return m[1]; };
    const number = () => { const keep = at, w = next(word); if (w === null || /^[a-z]/i.test(w)) { at = keep; return NaN; } return +w; };
    for (;;) {
      const keep = at, w = next(word);
      if (w === null) return;
      if (/^[a-z]/i.test(w)) { if (!cmd && !/^m$/i.test(w)) return; cmd = w; } else { if (!cmd || /^z$/i.test(cmd)) return; at = keep; if (cmd === 'M') cmd = 'L'; else if (cmd === 'm') cmd = 'l'; }
      const rel = cmd === lc(cmd), ox = rel ? x : 0, oy = rel ? y : 0, get = n => { const l = []; for (let i = 0; i < n; i++) l.push(number()); return l.some(Number.isNaN) ? null : l; };
      let l, c2 = false, q2 = false;
      switch (uc(cmd)) {
        case 'M': if (!(l = get(2))) return; this.move(x = sx = ox + l[0], y = sy = oy + l[1]); break;
        case 'L': if (!(l = get(2))) return; this.line(x = ox + l[0], y = oy + l[1]); break;
        case 'H': if (!(l = get(1))) return; this.line(x = ox + l[0], y); break;
        case 'V': if (!(l = get(1))) return; this.line(x, y = oy + l[0]); break;
        case 'C': if (!(l = get(6))) return; this.curve(ox + l[0], oy + l[1], cx = ox + l[2], cy = oy + l[3], x = ox + l[4], y = oy + l[5]); c2 = true; break;
        case 'S': if (!(l = get(4))) return; { const a = cx === null ? x : 2 * x - cx, b = cy === null ? y : 2 * y - cy; this.curve(a, b, cx = ox + l[0], cy = oy + l[1], x = ox + l[2], y = oy + l[3]); } c2 = true; break;
        case 'Q': if (!(l = get(4))) return; this.quad(qx = ox + l[0], qy = oy + l[1], x = ox + l[2], y = oy + l[3]); q2 = true; break;
        case 'T': if (!(l = get(2))) return; qx = qx === null ? x : 2 * x - qx; qy = qy === null ? y : 2 * y - qy; this.quad(qx, qy, x = ox + l[0], y = oy + l[1]); q2 = true; break;
        case 'A': {
          const h = get(3), f1 = h && next(flag), f2 = f1 && next(flag);
          if (!f2 || !(l = get(2))) return;
          const tx = ox + l[0], ty = oy + l[1];
          this.svgArc(x, y, Math.abs(h[0]), Math.abs(h[1]), h[2] * Math.PI / 180, f1 === '1', f2 === '1', tx, ty);
          x = tx; y = ty;
          break;
        }
        case 'Z': this.close(); x = sx; y = sy; break;
        default: return;
      }
      if (!c2) cx = cy = null;
      if (!q2) qx = qy = null;
    }
  }
  svgArc(x0, y0, rx, ry, turn, large, sweep, x, y) {
    if (x0 === x && y0 === y) return;
    if (!rx || !ry) { this.line(x, y); return; }
    const co = Math.cos(turn), si = Math.sin(turn), dx = (x0 - x) / 2, dy = (y0 - y) / 2, u = co * dx + si * dy, v = -si * dx + co * dy, big = u * u / (rx * rx) + v * v / (ry * ry);
    if (big > 1) { rx *= Math.sqrt(big); ry *= Math.sqrt(big); }
    const k = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, (rx * rx * ry * ry - rx * rx * v * v - ry * ry * u * u) / (rx * rx * v * v + ry * ry * u * u)));
    const a = k * rx * v / ry, b = -k * ry * u / rx, cx = co * a - si * b + (x0 + x) / 2, cy = si * a + co * b + (y0 + y) / 2;
    const from = Math.atan2((v - b) / ry, (u - a) / rx);
    let to = Math.atan2((-v - b) / ry, (-u - a) / rx);
    if (sweep && to < from) to += 2 * Math.PI; else if (!sweep && to > from) to -= 2 * Math.PI;
    this.ellipse(cx, cy, rx, ry, turn, from, to, !sweep);
  }
}
const penOf = o => { const p = o && o[PEN]; if (!p) throw new TypeError('Illegal invocation'); return p; };
// The path methods that contexts and Path2D objects share.
const pathMethods = {
  closePath() { penOf(this).close(); },
  moveTo(x, y) { need(2, arguments, "'moveTo' on 'CanvasPath'"); penOf(this).move(+x, +y); },
  lineTo(x, y) { need(2, arguments, "'lineTo' on 'CanvasPath'"); penOf(this).line(+x, +y); },
  quadraticCurveTo(cpx, cpy, x, y) { need(4, arguments, "'quadraticCurveTo' on 'CanvasPath'"); penOf(this).quad(+cpx, +cpy, +x, +y); },
  bezierCurveTo(cp1x, cp1y, cp2x, cp2y, x, y) { need(6, arguments, "'bezierCurveTo' on 'CanvasPath'"); penOf(this).curve(+cp1x, +cp1y, +cp2x, +cp2y, +x, +y); },
  arcTo(x1, y1, x2, y2, radius) { need(5, arguments, "'arcTo' on 'CanvasPath'"); penOf(this).arcTo(+x1, +y1, +x2, +y2, +radius); },
  rect(x, y, w, h) { need(4, arguments, "'rect' on 'CanvasPath'"); penOf(this).rect(+x, +y, +w, +h); },
  roundRect(x, y, w, h, radii = 0) { need(4, arguments, "'roundRect' on 'CanvasPath'"); penOf(this).roundRect(+x, +y, +w, +h, radii); },
  arc(x, y, radius, startAngle, endAngle, counterclockwise = false) { need(5, arguments, "'arc' on 'CanvasPath'"); penOf(this).ellipse(+x, +y, +radius, +radius, 0, +startAngle, +endAngle, !!counterclockwise); },
  ellipse(x, y, rx, ry, rotation, startAngle, endAngle, counterclockwise = false) { need(7, arguments, "'ellipse' on 'CanvasPath'"); penOf(this).ellipse(+x, +y, +rx, +ry, +rotation, +startAngle, +endAngle, !!counterclockwise); },
};
const mixIn = (cls, o) => { for (const k of Object.keys(o)) Object.defineProperty(cls.prototype, k, { value: o[k], writable: true, configurable: true, enumerable: true }); };
class Path2D {
  constructor(path = undefined) {
    const p = hide(this, PEN, new Pen());
    if (path === undefined) return;
    if (path instanceof Path2D) { const q = path[PEN]; Object.assign(p, q, { list: q.list.slice() }); } else p.svg(str(path));
  }
  addPath(path, transform = undefined) {
    need(1, arguments, "'addPath' on 'Path2D'");
    if (!(path instanceof Path2D)) throw new TypeError("Failed to execute 'addPath' on 'Path2D': parameter 1 is not of type 'Path2D'.");
    const m = transform === undefined ? UNIT : matrixSix(transform);
    if (!finite(m)) return;
    const p = this[PEN], list = through(path[PEN].list, m);
    for (const n of list) p.list.push(n);
    const q = path[PEN];
    if (list.length) { p.x = m[0] * q.x + m[2] * q.y + m[4]; p.y = m[1] * q.x + m[3] * q.y + m[5]; p.sx = m[0] * q.sx + m[2] * q.sy + m[4]; p.sy = m[1] * q.sx + m[3] * q.sy + m[5]; }
  }
}
mixIn(Path2D, pathMethods);
tag(Path2D, 'Path2D');
const matrixSix = init => { const { m } = matrixFromInit(init === null || init === undefined ? {} : init); return [m[0], m[1], m[4], m[5], m[12], m[13]]; };

// ------------------------------------------------------ paints and pixels
// Fast path for legacy sRGB hex / rgb() / rgba() / hsl() / hsla() strings,
// matching CSSV.readColor + CSSV.convert(..., 'srgb') exactly without tokenizing.
const FAST_HEX = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const FAST_RGB = /^rgba?\(\s*(-?(?:\d+(?:\.\d+)?|\.\d+))\s*,\s*(-?(?:\d+(?:\.\d+)?|\.\d+))\s*,\s*(-?(?:\d+(?:\.\d+)?|\.\d+))(?:\s*,\s*(-?(?:\d+(?:\.\d+)?|\.\d+)))?\s*\)$/i;
const FAST_HSL = /^hsla?\(\s*(-?(?:\d+(?:\.\d+)?|\.\d+))\s*,\s*(-?(?:\d+(?:\.\d+)?|\.\d+))%\s*,\s*(-?(?:\d+(?:\.\d+)?|\.\d+))%(?:\s*,\s*(-?(?:\d+(?:\.\d+)?|\.\d+)))?\s*\)$/i;
const fastCanvasColor = text => {
  const s = text.trim();
  if (!s) return null;
  const ch0 = s.charCodeAt(0);
  if (ch0 === 35) { // '#'
    const m = FAST_HEX.exec(s);
    if (!m) return null;
    const h = m[1];
    let r, g, b, a = 1;
    if (h.length === 3) {
      r = parseInt(h[0] + h[0], 16); g = parseInt(h[1] + h[1], 16); b = parseInt(h[2] + h[2], 16);
    } else {
      r = parseInt(h.slice(0, 2), 16); g = parseInt(h.slice(2, 4), 16); b = parseInt(h.slice(4, 6), 16);
      if (h.length === 8) a = parseInt(h.slice(6, 8), 16) / 255;
    }
    const out = [r, g, b, a];
    out.hdr = [r / 255, g / 255, b / 255, a];
    out.cssText = null;
    return out;
  }
  if (ch0 === 114 || ch0 === 82) { // 'r' / 'R'
    const m = FAST_RGB.exec(s);
    if (!m) return null;
    const r = Math.max(0, Math.min(255, +m[1])), g = Math.max(0, Math.min(255, +m[2])), b = Math.max(0, Math.min(255, +m[3]));
    const a = m[4] === undefined ? 1 : Math.max(0, Math.min(1, +m[4]));
    const out = [r, g, b, a];
    out.hdr = [r / 255, g / 255, b / 255, a];
    out.cssText = null;
    return out;
  }
  if (ch0 === 104 || ch0 === 72) { // 'h' / 'H'
    const m = FAST_HSL.exec(s);
    if (!m) return null;
    const h = ((+m[1] % 360) + 360) % 360;
    const sat = Math.max(0, Math.min(100, +m[2])) / 100;
    const lig = Math.max(0, Math.min(100, +m[3])) / 100;
    const a = m[4] === undefined ? 1 : Math.max(0, Math.min(1, +m[4]));
    const q = sat * Math.min(lig, 1 - lig);
    const k0 = (h / 30) % 12, k8 = (8 + h / 30) % 12, k4 = (4 + h / 30) % 12;
    const sr = lig - q * Math.max(-1, Math.min(k0 - 3, 9 - k0, 1));
    const sg = lig - q * Math.max(-1, Math.min(k8 - 3, 9 - k8, 1));
    const sb = lig - q * Math.max(-1, Math.min(k4 - 3, 9 - k4, 1));
    const out = [Math.max(0, Math.min(255, sr * 255)), Math.max(0, Math.min(255, sg * 255)), Math.max(0, Math.min(255, sb * 255)), a];
    out.hdr = [sr, sg, sb, a];
    out.cssText = null;
    return out;
  }
  return null;
};
// Lengths and functions that need an element to mean anything.
const NEEDS_STYLE = /[\d.](?:r?(?:em|ex|ch|ic|cap|lh)|[sld]?v(?:w|h|i|b|min|max)|cq(?:w|h|i|b|min|max))\b|\bsibling-(?:index|count)\(/i;
// What the last few hundred strings meant, the oldest first.
const remembered = () => {
  const known = new Map();
  return {
    get: text => known.get(text),
    set(text, value) {
      if (text.length > 200) return;
      if (known.size >= 256) known.delete(known.keys().next().value);
      known.set(text, value);
    },
  };
};
const knownColors = remembered(), knownFonts = remembered();
// A colour that means the same on every canvas, if it can be told quickly.
const quickColor = v => (typeof v === 'string' ? knownColors.get(v) ?? fastCanvasColor(v) : null);
const parseCanvasColor = (v, own = [0, 0, 0, 1], allowObj = false, el = null) => {
  const quick = quickColor(v);
  if (quick) return quick;
  if (allowObj && v !== null && typeof v === 'object' && !(v instanceof CanvasGradient) && !(v instanceof CanvasPattern) && !(G.CSSStyleValue && v instanceof G.CSSStyleValue)) {
    if ('r' in v && 'g' in v && 'b' in v) {
      const r = +v.r, g = +v.g, b = +v.b, a = v.a === undefined ? 1 : +v.a;
      if (!finite([r, g, b, a])) return null;
      const ca = Math.max(0, Math.min(1, a));
      const out = [Math.max(0, Math.min(255, r * 255)), Math.max(0, Math.min(255, g * 255)), Math.max(0, Math.min(255, b * 255)), ca];
      out.hdr = [r, g, b, ca];
      out.cssText = typeof CSSV !== 'undefined' ? CSSV.colText({ sp: 'srgb', c: [r, g, b], a: ca }) : null;
      return out;
    }
  }
  const text = str(v);
  if (/\brandom\(/i.test(text) || (!el && NEEDS_STYLE.test(text))) return null;
  if (typeof CSSV !== 'undefined') {
    const toks = CSSV.tokenize(text);
    if (toks.length === 1) {
      // currentColor and system colours can be others the next time
      let fixed = !NEEDS_STYLE.test(text);
      const col = CSSV.computing({
        color: () => (fixed = false, { sp: 'srgb', c: [own[0] / 255, own[1] / 255, own[2] / 255], a: own[3], old: true }),
        system: name => { fixed = false; const s = systemColor(name); return s || [0, 0, 0, 1]; },
        dark: () => false,
        ...(el && NEEDS_STYLE.test(text) ? { unit: COMPUTED.contextOf(el).unit, sibling: COMPUTED.contextOf(el).sibling, el } : {}),
      }, () => CSSV.readColor(toks[0]));
      if (col && !col.text) {
        const rgb = CSSV.convert(col, 'srgb');
        const sr = rgb[0] || 0, sg = rgb[1] || 0, sb = rgb[2] || 0;
        const ca = col.a === null ? 0 : Math.max(0, Math.min(1, col.a));
        const out = [Math.max(0, Math.min(255, sr * 255)), Math.max(0, Math.min(255, sg * 255)), Math.max(0, Math.min(255, sb * 255)), ca];
        out.hdr = [sr, sg, sb, ca];
        out.cssText = col.old || /^\s*(?:rgb|hsl|hwb)a?\(\s*(?!from\b)/i.test(text) ? null : CSSV.colText(col);
        if (fixed && typeof v === 'string') knownColors.set(text, out);
        return out;
      }
    }
  }
  return parseColor(text, own);
};
const addStop = (g, offset, color) => {
  const p = g?.[PAINT];
  if (!p?.stops || !_hasOwn.call(g, PAINT)) throw new TypeError('Illegal invocation');
  const at = Number(offset);
  if (!Number.isFinite(at)) throw new TypeError("Failed to execute 'addColorStop' on 'CanvasGradient': The provided double value is non-finite.");
  if (at < 0 || at > 1) fail('IndexSizeError', `Failed to execute 'addColorStop' on 'CanvasGradient': The provided value (${at}) is outside the range (0.0, 1.0).`);
  const c = parseCanvasColor(color, [0, 0, 0, 1], false);
  if (!c) fail('SyntaxError', `Failed to execute 'addColorStop' on 'CanvasGradient': The value provided ('${color}') could not be parsed as a color.`);
  if (c.cssText) p.oklab = true;
  let i = p.stops.length;
  while (i > 0 && p.stops[i - 1][0] > at) i--;
  p.stops.splice(i, 0, [at, c[0] / 255, c[1] / 255, c[2] / 255, c[3]]);
  if (p.oklab && typeof CSSV !== 'undefined' && p.stops.length >= 2) {
    const flat = [];
    const N = 16;
    for (let s = 0; s < p.stops.length - 1; s++) {
      const A = p.stops[s], B = p.stops[s + 1];
      const ca = { sp: 'srgb', c: [A[1], A[2], A[3]], a: A[4] }, cb = { sp: 'srgb', c: [B[1], B[2], B[3]], a: B[4] };
      if (B[0] <= A[0] + 1e-9) {
        flat.push(A[0], A[1], A[2], A[3], A[4]);
        continue;
      }
      for (let k = 0; k < N; k++) {
        const u = k / N;
        const m = CSSV.blend({ sp: 'oklab', hue: 'shorter' }, ca, cb, 1 - u);
        const rgb = CSSV.convert(m, 'srgb');
        flat.push(A[0] + (B[0] - A[0]) * u, Math.max(0, Math.min(1, rgb[0] || 0)), Math.max(0, Math.min(1, rgb[1] || 0)), Math.max(0, Math.min(1, rgb[2] || 0)), m.a === null ? 0 : Math.max(0, Math.min(1, m.a)));
      }
    }
    const last = p.stops[p.stops.length - 1];
    flat.push(last[0], last[1], last[2], last[3], last[4]);
    p.flat = flat;
  } else {
    p.flat = p.stops.flat();
  }
};
class CanvasGradient { constructor() { illegal(); } addColorStop(offset, color) { need(2, arguments, "'addColorStop' on 'CanvasGradient'"); addStop(this, offset, color); } }
tag(CanvasGradient, 'CanvasGradient');
class CanvasPattern {
  constructor() { illegal(); }
  setTransform(transform = undefined) {
    const p = this?.[PAINT];
    if (!p || p.stops || !_hasOwn.call(this, PAINT)) throw new TypeError('Illegal invocation');
    const m = matrixSix(transform);
    if (finite(m)) p.m = m;
  }
}
tag(CanvasPattern, 'CanvasPattern');
const gradient = (kind, at) => { const g = Object.create(CanvasGradient.prototype); hide(g, PAINT, { kind, at, stops: [], flat: [] }); return g; };

const SPACES = ['srgb', 'display-p3', 'srgb-linear', 'display-p3-linear'];
const parseImageDataSettings = opts => {
  if (opts === undefined || opts === null) return { colorSpace: 'srgb', pixelFormat: 'rgba-unorm8' };
  if (typeof opts !== 'object') throw new TypeError('ImageDataSettings must be an object.');
  const cs = opts.colorSpace === undefined ? 'srgb' : str(opts.colorSpace);
  if (!SPACES.includes(cs)) throw new TypeError(`The provided value '${cs}' is not a valid enum value of type PredefinedColorSpace.`);
  const pf = opts.pixelFormat === undefined ? 'rgba-unorm8' : str(opts.pixelFormat);
  if (pf !== 'rgba-unorm8' && pf !== 'rgba-float16') throw new TypeError(`The provided value '${pf}' is not a valid enum value of type ImageDataPixelFormat.`);
  return { colorSpace: cs, pixelFormat: pf };
};
class ImageData {
  constructor(a, b, c = undefined, d) {
    need(2, arguments, "construct 'ImageData'");
    let data, width, height, settings;
    const isU8 = a !== null && typeof a === 'object' && a instanceof G.Uint8ClampedArray;
    const isF16 = a !== null && typeof a === 'object' && !!(G.Float16Array && a instanceof G.Float16Array);
    if (isU8 || isF16) {
      if (typeof G.SharedArrayBuffer === 'function' && a.buffer instanceof G.SharedArrayBuffer) throw new TypeError("Failed to construct 'ImageData': SharedArrayBuffer is not supported.");
      data = a; width = toULong(b);
      const hasH = c !== undefined && (typeof c !== 'object' || c === null);
      settings = parseImageDataSettings(hasH ? d : c);
      if (isU8 && settings.pixelFormat !== 'rgba-unorm8') fail('InvalidStateError', "Failed to construct 'ImageData': Uint8ClampedArray requires 'rgba-unorm8' pixelFormat.");
      if (isF16 && settings.pixelFormat !== 'rgba-float16') fail('InvalidStateError', "Failed to construct 'ImageData': Float16Array requires 'rgba-float16' pixelFormat.");
      if (!data.length) fail('InvalidStateError', "Failed to construct 'ImageData': The input data has zero elements.");
      if (data.length % 4) fail('InvalidStateError', "Failed to construct 'ImageData': The input data length is not a multiple of 4.");
      if (!width) fail('IndexSizeError', "Failed to construct 'ImageData': The source width is zero or not a number.");
      if (data.length / 4 % width) fail('IndexSizeError', "Failed to construct 'ImageData': The input data length is not a multiple of (4 * width).");
      height = data.length / 4 / width;
      if (hasH && toULong(c) !== height) fail('IndexSizeError', "Failed to construct 'ImageData': The input data length is not equal to (4 * width * height).");
    } else {
      width = toULong(a); height = toULong(b);
      settings = parseImageDataSettings(c);
      if (!width || !height) fail('IndexSizeError', `Failed to construct 'ImageData': The source ${width ? 'height' : 'width'} is zero or not a number.`);
      const bpe = settings.pixelFormat === 'rgba-float16' ? 2 : 1;
      if (width * height * 4 * bpe > 0x7fffffff) fail('IndexSizeError', "Failed to construct 'ImageData': Requested dimensions exceed maximum size.");
      data = settings.pixelFormat === 'rgba-float16' ? new G.Float16Array(width * height * 4) : new G.Uint8ClampedArray(width * height * 4);
    }
    hide(this, PIXELS, { width, height, data, space: settings.colorSpace, format: settings.pixelFormat });
    Object.defineProperty(this, 'data', { value: data, enumerable: true, configurable: true });
  }
  get data() { return this[PIXELS].data; }
  get width() { return this[PIXELS].width; }
  get height() { return this[PIXELS].height; }
  get colorSpace() { return this[PIXELS].space; }
  get pixelFormat() { return this[PIXELS].format; }
}
tag(ImageData, 'ImageData');
CLONES.ImageData = [
  v => {
    const { width, height, data, space, format } = v[PIXELS];
    if (!data.byteLength) notCloned('Detached ImageData');
    return [width, height, $.latin1(data.buffer, data.byteOffset, data.byteLength), space, format];
  },
  ([w, h, bytes, colorSpace, pixelFormat]) => {
    const image = new ImageData(w, h, { colorSpace, pixelFormat });
    if (bytes.length !== image.data.byteLength) notCloned('ImageData size mismatch');
    $.unlatin1(bytes, image.data.buffer);
    return image;
  }
];
class ImageBitmap {
  constructor() { illegal(); }
  get width() { return this[CV].w; }
  get height() { return this[CV].h; }
  close() { Object.assign(this[CV], { id: -1, w: 0, h: 0, pixels: null }); }
}
tag(ImageBitmap, 'ImageBitmap');
const newBitmap = (id, w, h, pixels, hdr = null, space = 'srgb') => { const b = Object.create(ImageBitmap.prototype); hide(b, BITMAP, true); hide(b, CV, { id, w, h, pixels, clean: true, hdr, space }); return b; };
CLONES.ImageBitmap = [(v, transferring = false) => {
  const c = v[CV];
  if (c.id < 0) notCloned(`An ImageBitmap is detached and could not be ${transferring ? 'transferred' : 'cloned'}.`);
  if (!c.clean) notCloned(`The ImageBitmap is tainted and could not be ${transferring ? 'transferred' : 'cloned'}.`);
  const buf = $.buffer(c.w * c.h * 4, ArrayBuffer.prototype);
  $.getPixels(c.id, buf, c.w, [0, 0, 0, 0, c.w, c.h]);
  return [c.w, c.h, $.latin1(buf, 0, c.w * c.h * 4)];
}, ([w, h, d]) => {
  if (d.length !== w * h * 4) notCloned('ImageBitmap size mismatch');
  const pixels = {}, id = $.bitmap(w, h, undefined, pixels);
  const buf = $.buffer(w * h * 4, ArrayBuffer.prototype);
  $.unlatin1(d, buf);
  $.putPixels(id, buf, w, [0, 0, 0, 0, w, h]);
  return newBitmap(id, w, h, pixels);
}];
const enforceUInt = (v, what) => {
  v = +v;
  if (!Number.isFinite(v)) throw new TypeError(`${what}: value is not finite.`);
  v = Math.trunc(v);
  if (v < 0 || v > 0xffffffff) throw new TypeError(`${what}: value is outside unsigned long range.`);
  return v;
};
const graphemeRanges = text => {
  if (!text.length) return [];
  if (typeof Intl !== 'undefined' && Intl.Segmenter) {
    const seg = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    const out = [];
    for (const part of seg.segment(text)) out.push([part.index, part.index + part.segment.length]);
    return out;
  }
  const out = [];
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i), len = cp > 0xffff ? 2 : 1;
    out.push([i, i + len]);
    i += len;
  }
  return out;
};
const visualLayout = tm => {
  if (tm._vis) return tm._vis;
  const text = tm._text, families = tm._families, font = tm._font, baseRtl = tm._rtl, left = tm._left;
  const grs = graphemeRanges(text);
  const metrics = $.textPath(text, families, font, baseRtl);
  const items = [], order = [];
  let max = 0, prev = 0;
  for (const [start, end] of grs) {
    const level = metrics[3 * start + 1], edge = metrics[3 * (end - 1)];
    const glyphEnd = metrics[3 * (end - 1) + 2];
    max = Math.max(max, level);
    order.push(items.length);
    items.push({ start, end, glyphEnd, text: text.slice(start, end), level, rtl: !!(level & 1), w: edge - prev });
    prev = edge;
  }
  // UAX #9 L2, at grapheme boundaries so a surrogate pair or a
  // combining sequence cannot be torn apart by visual reordering.
  for (let level = max; level > 0; --level) {
    let i = 0;
    while (i < order.length) {
      if (items[order[i]].level < level) { ++i; continue; }
      let j = i;
      while (i < order.length && items[order[i]].level >= level) ++i;
      for (let k = i - 1; j < k; ++j, --k) {
        const a = order[j]; order[j] = order[k]; order[k] = a;
      }
    }
  }
  let pen = -left;
  for (const gi of order) {
    const it = items[gi];
    it.x = pen;
    pen += it.w;
  }
  return (tm._vis = { items, order });
};
// A ligature can span multiple graphemes. Keep their individual carets,
// but expose and redraw the joined glyph as one cluster.
const shapedClusters = tm => {
  const vis = visualLayout(tm);
  if (vis.shaped) return vis.shaped;
  const out = [];
  for (const gi of vis.order) {
    const it = vis.items[gi], last = out[out.length - 1];
    if (last && last.end === it.start && last.glyphEnd > it.start) {
      last.end = it.end;
      last.glyphEnd = it.glyphEnd;
      last.w += it.w;
      last.text += it.text;
    } else out.push({...it});
  }
  return vis.shaped = out;
};
const baselineOffset = (l, name) => ({ top: l[1], hanging: l[8], middle: (l[1] - l[2]) / 2, alphabetic: 0, ideographic: l[9], bottom: -l[2] }[name]);
class TextCluster { constructor() { illegal(); } }
for (const k of ['text', 'start', 'end', 'align', 'baseline', 'x', 'y']) Object.defineProperty(TextCluster.prototype, k, { get() { return this[CV][k]; }, enumerable: true, configurable: true });
tag(TextCluster, 'TextCluster');
class TextMetrics {
  constructor() { illegal(); }
  getSelectionRects(start, end) {
    const d = this[CV];
    if (!d) throw new TypeError('Illegal invocation');
    need(2, arguments, "'getSelectionRects' on 'TextMetrics'");
    start = enforceUInt(start, "'getSelectionRects' on 'TextMetrics'");
    end = enforceUInt(end, "'getSelectionRects' on 'TextMetrics'");
    if (start > d._text.length || end > d._text.length) fail('IndexSizeError', "Failed to execute 'getSelectionRects' on 'TextMetrics': Index out of range.");
    const top = -d.fontBoundingBoxAscent, h = d.fontBoundingBoxAscent + d.fontBoundingBoxDescent;
    // A reversed range collapses at its end. At a bidi boundary there
    // can be two distinct visual caret positions for one logical offset.
    start = Math.min(start, end);
    const vis = visualLayout(d), rects = [];
    let left, right, rtl;
    for (const gi of vis.order) {
      const it = vis.items[gi];
      if (start === end) {
        if (end < it.start || end > it.end) continue;
        if (end === it.start || end === it.end) {
          const rightEdge = it.rtl ? end === it.start : end === it.end;
          const x = it.x + (rightEdge ? it.w : 0);
          if (rtl !== it.rtl) rects.push(new DOMRectReadOnly(x, top, 0, h));
          rtl = it.rtl;
          continue;
        }
        // An offset inside a cluster selects the whole cluster.
      } else if (it.end <= start || it.start >= end) continue;
      if (left === undefined || rtl !== it.rtl) {
        if (left !== undefined) rects.push(new DOMRectReadOnly(left, top, right - left, h));
        left = it.x;
        rtl = it.rtl;
      }
      right = it.x + it.w;
    }
    if (left !== undefined) rects.push(new DOMRectReadOnly(left, top, right - left, h));
    return rects.length ? rects : [new DOMRectReadOnly(0, top, 0, h)];
  }
  getActualBoundingBox(start, end) {
    const d = this[CV];
    if (!d) throw new TypeError('Illegal invocation');
    need(2, arguments, "'getActualBoundingBox' on 'TextMetrics'");
    start = enforceUInt(start, "'getActualBoundingBox' on 'TextMetrics'");
    end = enforceUInt(end, "'getActualBoundingBox' on 'TextMetrics'");
    if (start >= d._text.length || end > d._text.length) fail('IndexSizeError', "Failed to execute 'getActualBoundingBox' on 'TextMetrics': Index out of range.");
    if (start >= end) return new DOMRectReadOnly(0, 0, 0, 0);
    // Use the ink bounds from shaping the entire run. Measuring isolated
    // graphemes loses kerning, contextual forms and ligatures.
    if (start === 0 && end === d._text.length) return new DOMRectReadOnly(
      -d.actualBoundingBoxLeft, -d.actualBoundingBoxAscent,
      d.actualBoundingBoxLeft + d.actualBoundingBoxRight,
      d.actualBoundingBoxAscent + d.actualBoundingBoxDescent);
    let firstX, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const it of shapedClusters(d)) {
      if (it.end <= start || it.start >= end) continue;
      if (firstX === undefined) firstX = it.x;
      const m = it.m || (it.m = $.textPath(it.text, d._families, d._font, null));
      if (m[5] > m[3] || m[6] > m[4]) {
        x0 = Math.min(x0, it.x + m[3]);
        x1 = Math.max(x1, it.x + m[5]);
        y0 = Math.min(y0, m[4] + d._up);
        y1 = Math.max(y1, m[6] + d._up);
      }
    }
    // A space has no ink but still has an origin within the run.
    if (!Number.isFinite(x0)) return new DOMRectReadOnly(firstX ?? 0, d._up, 0, 0);
    return new DOMRectReadOnly(x0, y0, x1 - x0, y1 - y0);
  }
  getIndexFromOffset(x) {
    const d = this[CV];
    if (!d) throw new TypeError('Illegal invocation');
    need(1, arguments, "'getIndexFromOffset' on 'TextMetrics'");
    x = +x;
    if (!Number.isFinite(x)) return 0;
    const vis = visualLayout(d);
    if (!vis.order.length) return 0;
    const first = vis.items[vis.order[0]], last = vis.items[vis.order[vis.order.length - 1]];
    if (x <= first.x) return first.rtl ? first.end : first.start;
    if (x >= last.x + last.w) return last.rtl ? last.start : last.end;
    for (const gi of vis.order) {
      const it = vis.items[gi];
      if (x >= it.x && x <= it.x + it.w) {
        const mid = it.x + it.w / 2;
        if (it.rtl) return x <= mid ? it.end : it.start;
        return x <= mid ? it.start : it.end;
      }
    }
    return d._rtl ? 0 : d._text.length;
  }
  getTextClusters(a, b, c) {
    const d = this[CV];
    if (!d) throw new TypeError('Illegal invocation');
    let start = 0, end = d._text.length, opts;
    if (arguments.length === 0) {
      opts = {};
    } else if (arguments.length === 1 && (a === undefined || a === null || typeof a === 'object')) {
      opts = a || {};
    } else {
      need(2, arguments, "'getTextClusters' on 'TextMetrics'");
      start = enforceUInt(a, "'getTextClusters' on 'TextMetrics'");
      end = enforceUInt(b, "'getTextClusters' on 'TextMetrics'");
      if (start >= d._text.length || end > d._text.length) fail('IndexSizeError', "Failed to execute 'getTextClusters' on 'TextMetrics': Index out of range.");
      opts = c || {};
    }
    const align = opts.align && ['start', 'end', 'left', 'right', 'center'].includes(opts.align) ? opts.align : d._align;
    const baseline = opts.baseline && ['top', 'hanging', 'middle', 'alphabetic', 'ideographic', 'bottom'].includes(opts.baseline) ? opts.baseline : d._baseline;
    const effAlign = align === 'start' ? (d._rtl ? 'right' : 'left') : align === 'end' ? (d._rtl ? 'left' : 'right') : align;
    const targetUp = baselineOffset(d._l, baseline);
    const cy = d._up - targetUp;
    const out = [];
    for (const it of shapedClusters(d)) {
      if (it.end <= start || it.start >= end) continue;
      const cx = effAlign === 'right' ? it.x + it.w : effAlign === 'center' ? it.x + it.w / 2 : it.x;
      const tc = Object.create(TextCluster.prototype);
      hide(tc, CV, { text: it.text, start: it.start, end: it.end, align, baseline, x: cx, y: cy, _families: d._families, _font: d._font, _rtl: d._rtl, _l: d._l });
      out.push(tc);
    }
    return out;
  }
}
for (const k of ['width', 'actualBoundingBoxLeft', 'actualBoundingBoxRight', 'fontBoundingBoxAscent', 'fontBoundingBoxDescent', 'actualBoundingBoxAscent', 'actualBoundingBoxDescent', 'emHeightAscent', 'emHeightDescent', 'hangingBaseline', 'alphabeticBaseline', 'ideographicBaseline']) Object.defineProperty(TextMetrics.prototype, k, { get() { return this[CV][k]; }, enumerable: true, configurable: true });
tag(TextMetrics, 'TextMetrics');

// The pixels behind a canvas: {id, w, h, clean, context}.
const ROOM = 100e6;
const sizedCanvas = (c, w, h) => {
  c.w = w; c.h = h; c.clean = true; c.hdr = null;
  c.pixels = {};
  c.id = w > 0 && h > 0 && w <= 32767 && h <= 32767 && w * h <= ROOM ? $.bitmap(w, h, c.id >= 0 ? c.id : undefined, c.pixels) : -1;
  if (c.el) $.showImage(c.el, c.id);
  if (c.gl2) K.resetGL2(c);
  else if (c.gl) K.resetGL(c);
  else if (c.context && !c.shows) resetContext(c.context);
  drawnOn(c);
};
const canvasNumber = (el, k, d) => { const n = countIn($.attr(el, k)); return n === null || n < 0 ? d : n; };
const canvasOf = el => {
  checkHtmlTag(el, 'canvas');
  return el[CV] || hide(el, CV, { id: -1, w: canvasNumber(el, 'width', 300), h: canvasNumber(el, 'height', 150), clean: true, context: null, el });
};
K.canvasSized = el => { const c = el[CV]; if (c?.lent) return; if (c && c.context) sizedCanvas(c, canvasNumber(el, 'width', 300), canvasNumber(el, 'height', 150)); else if (c) { c.w = canvasNumber(el, 'width', 300); c.h = canvasNumber(el, 'height', 150); } };
for (const [k, d] of [['width', 300], ['height', 150]]) Object.defineProperty(G.HTMLCanvasElement.prototype, k, { get() { return canvasNumber(this, k, d); }, set(v) { v = toULong(v); if (this[CV]?.lent) fail('InvalidStateError', `Failed to set the '${k}' property on 'HTMLCanvasElement': Cannot resize canvas after call to transferControlToOffscreen().`); this.setAttribute(k, v > 0x7fffffff ? d : v); }, enumerable: true, configurable: true });
// Shows bitmaps that are given to it whole.
class ImageBitmapRenderingContext {
  constructor() { illegal(); }
  get canvas() { return this[CV].owner; }
  transferFromImageBitmap(bitmap) {
    need(1, arguments, "execute 'transferFromImageBitmap' on 'ImageBitmapRenderingContext'");
    const c = this[CV].canvas;
    if (bitmap === null || bitmap === undefined) { sizedCanvas(c, c.owned ? c.owned[0] : c.w, c.owned ? c.owned[1] : c.h); c.owned = null; return; }
    if (!(bitmap instanceof ImageBitmap)) throw new TypeError("Failed to execute 'transferFromImageBitmap' on 'ImageBitmapRenderingContext': parameter 1 is not of type 'ImageBitmap'.");
    const b = bitmap[CV];
    if (b.id < 0) fail('InvalidStateError', "Failed to execute 'transferFromImageBitmap' on 'ImageBitmapRenderingContext': The input ImageBitmap has been detached");
    c.owned = c.owned || [c.w, c.h];
    c.id = b.id; c.pixels = b.pixels; c.w = b.w; c.h = b.h; c.clean = b.clean; c.hdr = b.hdr; c.space = b.space;
    b.id = -1; b.w = 0; b.h = 0;
    if (c.el) $.showImage(c.el, c.id);
  }
}
tag(ImageBitmapRenderingContext, 'ImageBitmapRenderingContext');
expose('ImageBitmapRenderingContext', ImageBitmapRenderingContext);
const contextOptions = o => {
  if (o === null || typeof o !== 'object' && typeof o !== 'function') o = {};
  const word = (k, all, name) => { let v = o[k]; if (v === undefined) return all[0]; v = str(v); if (!all.includes(v)) throw new TypeError(`Failed to read the '${k}' property from 'CanvasRenderingContext2DSettings': The provided value '${v}' is not a valid enum value of type ${name}.`); return v; };
  const flag = (k, other) => { const v = o[k]; return v === undefined ? other : !!v; };
  const alpha = flag('alpha', true), colorSpace = word('colorSpace', SPACES, 'PredefinedColorSpace'), colorType = word('colorType', ['unorm8', 'float16'], 'CanvasColorType');
  return { alpha, desynchronized: flag('desynchronized', false), willReadFrequently: flag('willReadFrequently', false), colorSpace, colorType };
};
const contextOf = (owner, c, kind, options) => {
  kind = str(kind);
  const gl = kind === 'webgl' || kind === 'experimental-webgl';
  if (!gl && kind !== '2d' && kind !== 'webgl2' && kind !== 'bitmaprenderer') return null;
  if (c.context) {
    // What a second call says is read, though it changes nothing.
    if (kind === '2d' && options !== undefined) contextOptions(options);
    if (c.shows || kind === 'bitmaprenderer') return c.shows && kind === 'bitmaprenderer' ? c.context : null;
    if (c.gl) return gl ? c.context : null;
    return kind === (c.gl2 ? 'webgl2' : '2d') ? c.context : null;
  }
  if (kind === 'bitmaprenderer') {
    c.context = Object.create(ImageBitmapRenderingContext.prototype);
    hide(c.context, CV, { canvas: c, owner });
    c.shows = true;
    sizedCanvas(c, c.w, c.h);
    return c.context;
  }
  if (kind === 'webgl2') {
    c.context = K.createGL2(owner, c, options);
    if (c.context) sizedCanvas(c, c.w, c.h);
    return c.context;
  }
  if (gl) {
    c.context = K.createGL(owner, c, options);
    sizedCanvas(c, c.w, c.h);
    return c.context;
  }
  const opts = contextOptions(options);
  const x = Object.create((owner instanceof OffscreenCanvas ? OffscreenCanvasRenderingContext2D : CanvasRenderingContext2D).prototype);
  hide(x, CV, { canvas: c, owner, s: null, stack: [], opts });
  hide(x, PEN, new Pen());
  c.context = x;
  sizedCanvas(c, c.w, c.h);
  return x;
};
const encoded = (c, type, quality, base64 = false) => {
  if (c.gl2) K.syncGL(c.gl2);
  const kind = type === 'image/jpeg' ? 1 : type === 'image/webp' ? 2 : 0;
  let id = c.id;
  if (id < 0) id = $.bitmap(c.w, c.h, undefined, {});
  const q = typeof quality === 'number' && quality >= 0 && quality <= 1 ? quality : 0.92;
  return [['image/png', 'image/jpeg', 'image/webp'][kind], $.encodeImage(id, kind, Math.round(q * 100), base64)];
};
const mustBeClean = (c, what) => { if (!c.clean) fail('SecurityError', `Failed to execute ${what}: Tainted canvases may not be exported.`); };
mixIn(G.HTMLCanvasElement, {
  getContext(contextId, options = undefined) { const c = canvasOf(this); need(1, arguments, "'getContext' on 'HTMLCanvasElement'"); if (c.lent) fail('InvalidStateError', "Failed to execute 'getContext' on 'HTMLCanvasElement': Cannot get context from a canvas that has transferred its control to offscreen."); return contextOf(this, c, contextId, options); },
  transferControlToOffscreen() {
    const c = canvasOf(this);
    if (c.lent) fail('InvalidStateError', "Failed to execute 'transferControlToOffscreen' on 'HTMLCanvasElement': Cannot transfer control from a canvas for more than one time.");
    if (c.context) fail('InvalidStateError', "Failed to execute 'transferControlToOffscreen' on 'HTMLCanvasElement': Cannot transfer control from a canvas that has a rendering context.");
    // Both are the same pixels, which the element goes on showing.
    const o = new OffscreenCanvas(c.w, c.h);
    c.lent = true; c.detached = false;
    hide(o, CV, c);
    return o;
  },
  toDataURL(type = undefined, quality = undefined) {
    const c = canvasOf(this);
    mustBeClean(c, "'toDataURL' on 'HTMLCanvasElement'");
    if (!c.w || !c.h || c.w * c.h > ROOM) return 'data:,';
    const [t, d] = encoded(c, lc(type === undefined ? '' : type), quality, true);
    return `data:${t};base64,${d}`;
  },
  toBlob(callback, type = undefined, quality = undefined) {
    if (typeof callback !== 'function') throw new TypeError("Failed to execute 'toBlob' on 'HTMLCanvasElement': parameter 1 is not of type 'Function'.");
    const c = canvasOf(this);
    mustBeClean(c, "'toBlob' on 'HTMLCanvasElement'");
    const r = c.w && c.h ? encoded(c, lc(type === undefined ? '' : type), quality) : null;
    setTimeout(() => { try { callback(r && makeBlob(r[1], r[0])); } catch (e) { reportOf(callback, e); } }, 0);
  },
});
// A canvas element whose drawing was handed to a worker shows the pictures
// that come back through a port. The next one waits until the last arrived.
const sendCanvas = (offscreen, c) => {
  const out = [c.w, c.h];
  if (c.el || c.sink) {
    let port = c.sink;
    if (!port) {
      const [here, there] = newPorts(), { el } = c;
      const state = undock(here);
      state.pump = pumpPort;
      state.inner = record => {
        if (record.root[0] === 'moved') { K.canvasMoved(c, record.root[1]); return; }
        const [w, h, pixels] = record.root;
        const id = c.id = w && h ? $.bitmap(w, h, c.id >= 0 ? c.id : undefined, c.pixels = {}) : -1;
        c.w = w; c.h = h;
        if (id >= 0) { const b = $.buffer(pixels.length, ArrayBuffer.prototype); $.unlatin1(pixels, b); $.putPixels(id, b, w, [0, 0, 0, 0, w, h]); }
        c.clean = record.list[0];
        $.showImage(el, id);
        toOther(state, { root: null, list: [], ports: [] });
      };
      state.on = true;
      port = undock(there);
    } else port.inner = null;
    port.on = false;
    out.push(port, ...inheritedText(c), c.elements?.mark ?? elementsOf(c).mark);
  }
  hide(offscreen, CV, { id: -1, w: 0, h: 0, clean: true, context: null, el: null, detached: true });
  return out;
};
const toOther = (state, record) => {
  const target = state.other ? sharedPorts().get(state.other) : null;
  if (target) toPort(target, record);
  else if (state.other) $.post('port', JSON.stringify({ to: state.other, data: wire(record) }));
};
const landCanvas = e => {
  const o = new OffscreenCanvas(e[1], e[2]);
  if (e[3]) {
    const c = o[CV], port = c.sink = e[3];
    c.inherits = [e[4], e[5]];
    elementsOf(c).mark = e[6];
    port.pump = pumpPort;
    port.inner = () => { c.waiting = false; if (c.drawn) { c.drawn = false; drawnOn(c); } };
    port.obj ??= o;
    port.on = true;
  }
  return o;
};
const drawnOn = c => {
  if (!c.sink || c.drawn) return;
  c.drawn = true;
  if (c.waiting) return;
  queueTask(() => {
    if (!c.sink || !c.drawn || c.waiting) return;
    c.drawn = false; c.waiting = true;
    if (c.gl2) K.syncGL(c.gl2);
    let pixels = '';
    if (c.id >= 0) { const b = $.buffer(c.w * c.h * 4, ArrayBuffer.prototype); $.getPixels(c.id, b, c.w, [0, 0, 0, 0, c.w, c.h]); pixels = $.latin1(b, 0, c.w * c.h * 4); }
    toOther(c.sink, { root: [c.id >= 0 ? c.w : 0, c.id >= 0 ? c.h : 0, pixels], list: [c.clean], ports: [] });
  });
};
const offscreenSide = v => {
  v = Number(v);
  if (!Number.isFinite(v)) throw new TypeError('Value is not a finite number.');
  v = Math.trunc(v);
  if (v < 0 || v > Number.MAX_SAFE_INTEGER) throw new TypeError("Value is outside the 'unsigned long long' value range.");
  return v || 0;
};
class OffscreenCanvas extends EventTarget {
  constructor(width, height) { need(2, arguments, "construct 'OffscreenCanvas'"); super(); hide(this, OFFSCREEN, true); hide(this, CV, { id: -1, w: offscreenSide(width), h: offscreenSide(height), clean: true, context: null, el: null, detached: false }); }
  get width() { return this[CV].w; } set width(v) { const c = this[CV]; v = offscreenSide(v); if (c.detached) fail('InvalidStateError', 'Cannot resize a detached OffscreenCanvas.'); c.w = v; if (c.context) sizedCanvas(c, c.w, c.h); }
  get height() { return this[CV].h; } set height(v) { const c = this[CV]; v = offscreenSide(v); if (c.detached) fail('InvalidStateError', 'Cannot resize a detached OffscreenCanvas.'); c.h = v; if (c.context) sizedCanvas(c, c.w, c.h); }
  getContext(contextId, options = undefined) { need(1, arguments, "'getContext' on 'OffscreenCanvas'"); if (this[CV].detached) fail('InvalidStateError', 'Cannot get context from a detached OffscreenCanvas.'); contextId = str(contextId); if (!['2d', 'webgl', 'webgl2', 'bitmaprenderer', 'webgpu'].includes(contextId)) throw new TypeError(`Failed to execute 'getContext' on 'OffscreenCanvas': The provided value '${contextId}' is not a valid enum value of type OffscreenRenderingContextType.`); return contextOf(this, this[CV], contextId, options); }
  async convertToBlob(o = {}) {
    if (!_hasOwn.call(this, OFFSCREEN)) throw new TypeError('Illegal invocation');
    const c = this[CV];
    if (c.detached) throw makeError('InvalidStateError', 'OffscreenCanvas object is detached.');
    if (!c.clean) throw makeError('SecurityError', 'Tainted "OffscreenCanvas" may not be exported.');
    if (!c.w || !c.h) throw makeError('IndexSizeError', 'The size of "OffscreenCanvas" is zero.');
    const [t, d] = encoded(c, lc(o.type === undefined ? '' : o.type), o.quality);
    return makeBlob(d, t);
  }
  transferToImageBitmap() { const c = this[CV]; if (!c.context) fail('InvalidStateError', 'Cannot transfer an ImageBitmap from an OffscreenCanvas with no context'); if (c.gl2) K.syncGL(c.gl2); const b = newBitmap(c.id, c.w, c.h, c.pixels); c.id = -1; sizedCanvas(c, c.w, c.h); return b; }
}
onHandlers(OffscreenCanvas.prototype, ['contextlost', 'contextrestored']);
tag(OffscreenCanvas, 'OffscreenCanvas');

const rasterSource = (canvas, id, pixels, w, h, clean) => {
  const o = pixels?.[3];
  if (o && clean && canvas instanceof HTMLElement && G.getComputedStyle(canvas).imageOrientation === 'none') {
    id = $.rawImage(id);
    if (o >= 5) [w, h] = [h, w];
  }
  return { id, pixels, w, h, clean };
};
// A drawing has no pixels of its own: `raster(across, down)` makes them, that
// many for each unit of its size. `w` and `h` of what it answers count them.
const drawnSource = (svg, frag, w, h, clean) => {
  let last = null;
  const raster = (across = 1, down = 1) => {
    const side = (n, k) => Math.max(1, Math.min(4096, Math.ceil(n * k)));
    const W = side(w, across), H = side(h, down);
    if (last?.w === W && last.h === H) return last;
    const pixels = {}, id = $.bitmap(W, H, undefined, pixels);
    $.drawingBitmap(id, svg, w, h, frag || null);
    return last = { id, pixels, w: W, h: H, clean };
  };
  return { w, h, clean, raster, get id() { return raster().id; }, get pixels() { return raster().pixels; } };
};
// What the image of an element shows.
const loadedSource = (i, canvas) => {
  const svg = i.image >= 0 ? null : i.svg;
  if (!i.w || !i.h || !svg && !(i.image >= 0)) return null;
  let clean = i.cors || /^data:/.test(i.url);
  try { clean = clean || new URL(i.url).origin === K.originHere() && !i.opaque; } catch {}
  return svg ? drawnSource(svg, i.frag, i.w, i.h, clean) : rasterSource(canvas, i.image, i.pixels, i.w, i.h, clean);
};
// What an image source shows: {id, w, h, clean}; null when it is not there yet.
const sourceOf = (image, what, canvas) => {
  if (image?.[MEDIA_DATA]?.name === 'VideoFrame') {
    const ignore = canvas instanceof HTMLElement && G.getComputedStyle(canvas).imageOrientation === 'none';
    return videoFrames.source(image,ignore);
  }
  if (G.HTMLImageElement && image instanceof G.HTMLImageElement) {
    const i = image[imageInfo];
    if (!i) return null;
    if (!i.done) return null;
    if (!i.ok) fail('InvalidStateError', `${what}: The HTMLImageElement provided is in the 'broken' state.`);
    return loadedSource(i, canvas);
  }
  if ((G.HTMLCanvasElement && image instanceof G.HTMLCanvasElement) || image instanceof OffscreenCanvas) {
    const c = image instanceof OffscreenCanvas ? image[CV] : canvasOf(image);
    if (!c.w || !c.h) fail('InvalidStateError', `${what}: The image argument is a canvas element with a width or height of 0.`);
    if (c.gl2) K.syncGL(c.gl2);
    if (c.id < 0 && c.w <= 32767 && c.h <= 32767 && c.w * c.h <= ROOM) c.id = $.bitmap(c.w, c.h, undefined, c.pixels = {});
    return c;
  }
  if (image instanceof ImageBitmap) { if (image[CV].id < 0) fail('InvalidStateError', `${what}: The image source is detached.`);
    const c = image[CV], r = c.turned && rasterSource(canvas, ...c.turned, c.clean);
    return r && r.id !== c.turned[0] ? r : c;
  }
  if ($.isNode(image) && $.kind(image) === 1 && $.ns(image) === 1 && $.name(image) === 'image') {
    const i = image[imageInfo];
    if (!i || !i.done) return null;
    if (!i.ok) fail('InvalidStateError', `${what}: The SVGImageElement provided is in the 'broken' state.`);
    return loadedSource(i, canvas);
  }
  if (G.HTMLVideoElement && image instanceof G.HTMLVideoElement) {
    const s = image[MOVIE];
    if (!s?.movie || !s.pixels || s.ready < 2) return null;
    return {id:s.pixels[0], pixels:s.pixels, w:s.movie.w, h:s.movie.h, clean:s.clean,
      timestamp:Math.round(s.movie.times[s.index]*1e6)};
  }
  const url = K.cssImageURL?.(image);
  if (url) {
    const r = imageLoadOf('no-cors\0' + url)?.result;
    if (!r?.image) return null;
    const [id, w, h] = r.image;
    return rasterSource(canvas, id, r.image, w, h, !r.opaque);
  }
  throw new TypeError(`${what}: The provided value is not of type '(CSSImageValue or HTMLCanvasElement or HTMLImageElement or HTMLVideoElement or ImageBitmap or OffscreenCanvas or SVGImageElement or VideoFrame)'.`);
};
const nextTask = () => new Promise(done => setTimeout(done, 0));
expose('createImageBitmap', async function createImageBitmap(image, ...l) {
  checkWindow(this);
  need(1, arguments, "'createImageBitmap' on 'Window'");
  let part = null, opts = l.length === 1 || l.length === 5 ? l[l.length - 1] : undefined;
  // What can be told at once is told at once, a bitmap comes in a task of its own.
  if (opts?.resizeWidth !== undefined && !toULong(opts.resizeWidth) || opts?.resizeHeight !== undefined && !toULong(opts.resizeHeight)) fail('InvalidStateError', 'The resize width or height is equal to 0.');
  if (l.length >= 4) { part = l.slice(0, 4).map(toLong); if (!part[2] || !part[3]) throw new RangeError(`The crop rect ${part[2] ? 'height' : 'width'} is 0.`); }
  let s;
  if (isWebBlob(image)) {
    await nextTask();
    const d = $.decodeImage(image[BLOB_BYTES], -1);
    if (!d) fail('InvalidStateError', 'The source image could not be decoded.');
    if (!part && !opts) return newBitmap(d[0], d[1], d[2], d);
    s = { id: d[0], w: d[1], h: d[2], clean: true };
  } else if (image instanceof ImageData) {
    s = { id: $.bitmap(image.width, image.height, undefined, {}), w: image.width, h: image.height, clean: true, hdr: null, space: image.colorSpace };
    // Keep out-of-sRGB colors for float canvases. Converting the preview
    // bitmap to bytes first would permanently clip saturated P3 colors.
    if (image.pixelFormat === 'rgba-float16' || image.colorSpace !== 'srgb') {
      const scale = image.pixelFormat === 'rgba-float16' ? 1 : 1/255;
      const data = image.data;
      s.hdr = new G.Float32Array(data.length);
      for (let i = 0; i < data.length; i++) s.hdr[i] = data[i]*scale;
    }
    putPixels(s.id, image, 0, 0, 0, 0, s.w, s.h);
  } else { s = sourceOf(image, "Failed to execute 'createImageBitmap' on 'Window'"); if (!s) fail('InvalidStateError', 'The source image is not available.'); }
  let [x, y, w, h] = part || [0, 0, s.w, s.h];
  if (w < 0) { x += w; w = -w; }
  if (h < 0) { y += h; h = -h; }
  const W = (opts && toULong(opts.resizeWidth)) || (opts && opts.resizeHeight ? Math.ceil(w * toULong(opts.resizeHeight) / h) : w), H = (opts && toULong(opts.resizeHeight)) || (opts && opts.resizeWidth ? Math.ceil(h * toULong(opts.resizeWidth) / w) : h);
  if (W * H > ROOM) fail('InvalidStateError', 'The ImageBitmap could not be allocated.');
  if (s.raster) {
    const r = s.raster(W / w, H / h), rx = r.w / s.w, ry = r.h / s.h;
    x *= rx; w *= rx; y *= ry; h *= ry;
    s = r;
  }
  if (s.id < 0) fail('InvalidStateError', 'The source image could not be allocated.');
  const pixels = {}, id = $.bitmap(W, H, undefined, pixels), flip = opts && opts.imageOrientation === 'flipY';
  const box = [0, 0, 0, 1, W, 0, 1, W, H, 1, 0, H, 4];
  $.draw(id, box, [4, 1, 9, 0, w / W, 0, 0, (flip ? -h : h) / H, x, flip ? y + h : y, s.id, 0, 0, W === w && H === h ? 0 : 1, 0, 0, s.w, s.h, 0], [], [], []);
  let bhdr = null;
  if (s.hdr && W === s.w && H === s.h && x === 0 && y === 0 && !flip) bhdr = new G.Float32Array(s.hdr);
  const b = newBitmap(id, W, H, pixels, bhdr, s.space || 'srgb');
  b[CV].clean = s.clean;
  // A copy of a whole picture still knows how that was turned.
  if (s.pixels?.[3] && !part && !flip && W === s.w && H === s.h) b[CV].turned = [s.id, s.pixels, s.w, s.h];
  if (!isWebBlob(image)) await nextTask();
  return b;
});
const convertSpace = (r, g, b, from, to) => {
  if (from === to || typeof CSSV === 'undefined') return [r, g, b];
  return CSSV.convert({ sp: from, c: [r, g, b] }, to);
};
// The byte surface stores sRGB. Reuse the last conversion for runs of
// solid pixels when reading a canvas or a frame in another color space.
const canvasColorBytes = space => {
  let prev = -1, result;
  const clamp = v => Math.max(0,Math.min(255,Math.round(v)));
  return (red,green,blue) => {
    const r = clamp(red), g = clamp(green), b = clamp(blue);
    const key = r*65536 + g*256 + b;
    if (key !== prev) {
      result = convertSpace(r/255,g/255,b/255,'srgb',space).map(v => clamp(v*255));
      prev = key;
    }
    return result;
  };
};
const putPixels = (id, image, dx, dy, x, y, w, h) => {
  const d = image.data;
  if (image.pixelFormat === 'rgba-float16' || image.colorSpace !== 'srgb') {
    const scale = image.pixelFormat === 'rgba-float16' ? 1 : 1/255;
    const tmp = new G.Uint8ClampedArray(image.width * image.height * 4);
    for (let i = 0; i < d.length; i += 4) {
      const [r, g, b] = convertSpace(d[i]*scale, d[i + 1]*scale, d[i + 2]*scale, image.colorSpace, 'srgb');
      tmp[i] = Math.round(Math.max(0, Math.min(1, r)) * 255);
      tmp[i + 1] = Math.round(Math.max(0, Math.min(1, g)) * 255);
      tmp[i + 2] = Math.round(Math.max(0, Math.min(1, b)) * 255);
      tmp[i + 3] = Math.round(Math.max(0, Math.min(1, d[i + 3]*scale)) * 255);
    }
    $.putPixels(id, tmp.buffer, image.width, [dx, dy, x, y, w, h]);
    return;
  }
  $.putPixels(id, d.byteOffset ? d.slice().buffer : d.buffer, image.width, [dx, dy, x, y, w, h]);
};

// ------------------------------------------------------------ the context
// The clips of a state: the last one and those before it. States share what is
// before, so that a clip in each of many saved ones takes no more memory
// than the clip. A rectangle of whole pixels in another one makes one clip.
const wholeRect = p => {
  if (p.length !== 17 || p[1] !== 0 || p[4] !== 1 || p[7] !== 1 || p[10] !== 1 || p[13] !== 4) return null;
  const l = p[2], t = p[3], r = p[8], b = p[9];
  if (p[5] !== r || p[6] !== t || p[11] !== l || p[12] !== b || !(r > l && b > t && l > -1e6 && t > -1e6 && r < 1e6 && b < 1e6)) return null;
  return Number.isInteger(l) && Number.isInteger(t) && Number.isInteger(r) && Number.isInteger(b) ? [l, t, r, b] : null;
};
const clippedBy = (up, path) => {
  // (Most states have one clip. Its list is made here, as each draw takes it.)
  if (!up) return { path, up: null, rect: undefined, all: [path] };
  const n = wholeRect(path), o = n && (up.rect === undefined ? (up.rect = wholeRect(up.path)) : up.rect);
  if (!o) return { path, up, rect: n, all: null };
  const l = Math.max(o[0], n[0]), t = Math.max(o[1], n[1]), r = Math.max(l, Math.min(o[2], n[2])), b = Math.max(t, Math.min(o[3], n[3]));
  path = [0, 0, l, t, 1, r, t, 1, r, b, 1, l, b, 4, 0, l, t];
  return { path, up: up.up, rect: [l, t, r, b], all: up.up ? null : [path] };
};
// As the list that the engine takes. Of longer ones only the last is kept.
const NO_CLIPS = [];
const clipsOf = c => {
  const top = c.s.clips;
  if (!top) return NO_CLIPS;
  if (top.all) return top.all;
  if (c.clipTop !== top) {
    const all = [];
    for (let k = top; k; k = k.up) all.push(k.path);
    c.clipTop = top; c.clipList = all.reverse();
  }
  return c.clipList;
};
const freshState = () => ({
  m: UNIT, clips: null, fill: [0, 0, 0, 1], stroke: [0, 0, 0, 1], width: 1, cap: 'butt', join: 'miter', miter: 10, dash: [], offset: 0, alpha: 1, op: 'source-over', shadow: [0, 0, 0, 0], blur: 0, sx: 0, sy: 0, filter: 'none',
  font: parseFont('10px sans-serif'), px: 10, align: 'start', baseline: 'alphabetic', direction: 'inherit', lang: 'inherit', letter: '0px', word: '0px', kerning: 'auto', stretch: 'normal', caps: 'normal', rendering: 'auto', smooth: true, quality: 'low', filters: null,
});
const resetContext = x => { const c = x[CV]; c.s = freshState(); c.stack = []; Object.assign(x[PEN], new Pen()); if (!c.opts.alpha && c.canvas.id >= 0) $.draw(c.canvas.id, [0, 0, 0, 1, c.canvas.w, 0, 1, c.canvas.w, c.canvas.h, 1, 0, c.canvas.h, 4], [0, 1, 0, 0, ...UNIT, 0, 0, 0, 1], [], [], []); };
const ctxOf = x => { const c = x && x[CV]; if (!c?.s || c.canvas.context !== x) throw new TypeError('Illegal invocation'); return c; };
// [paint, stops] of a fill or stroke style, or null when there is nothing to paint.
const paintFor = (c, style, m = c.s.m) => {
  const s = c.s, head = kind => [kind, s.alpha, ops.indexOf(s.op), 0];
  if (Array.isArray(style)) return [[...head(0), ...UNIT, Math.min(1, style[0] / 255), Math.min(1, style[1] / 255), Math.min(1, style[2] / 255), style[3]], []];
  const p = style[PAINT];
  if (p.source !== undefined) {
    const u = undo(times(m, p.m));
    return u && [[...head(4), ...u, p.source, p.x, p.y, s.smooth ? 1 : 0, 0, 0, 0, 0, 0], []];
  }
  const u = undo(m);
  return u && p.flat.length ? [[...head(p.kind), ...u, ...p.at], p.flat] : null;
};
const shadowOf = s => (s.shadow[3] > 0 && (s.blur || s.sx || s.sy) ? [s.sx, s.sy, s.blur / 2, s.shadow[0] / 255, s.shadow[1] / 255, s.shadow[2] / 255, s.shadow[3]] : []);
// The float surface stores straight RGB. Use the rasterizer's coverage,
// clips and compositing for it too, including paths, text and clears.
const floatSurface = c => {
  const dst = c.canvas;
  if (!dst.hdr) {
    dst.space = c.opts.colorSpace;
    dst.hdr = new G.Float32Array(dst.w * dst.h * 4);
    if (!c.opts.alpha) for (let i = 3; i < dst.hdr.length; i += 4) dst.hdr[i] = 1;
  }
  return dst.hdr;
};
// What is drawn goes through the filters before anything else is done with it.
const FILTER_LENGTH = /(-?(?:\d+\.?\d*|\.\d+))(r?(?:em|ex|ch|ic|cap|lh)|[sld]?v(?:w|h|i|b|min|max))\b/gi;
const drawFiltered = (c, path, paint, stops, shadow) => {
  const s = c.s, dst = c.canvas, el = styledOwner(c);
  const list = s.filters.replace(/url\([^)]*\)|[^u]+|u/gi, t => (/^url\(/i.test(t) ? t : t.replace(FILTER_LENGTH, (_, n, u) => inPixels([+n, lc(u)], s.px) + 'px')));
  // Blurs and shadows can bring in what is drawn beside the canvas.
  let pad = 0;
  if (!/url\(/i.test(list)) for (const m of list.matchAll(/(blur|drop-shadow)\(((?:[^()]|\([^()]*\))*)\)/gi)) for (const n of m[2].matchAll(/-?[\d.]+(?=px)/g)) pad += Math.abs(+n[0]) * 3;
  // An element's filter can move things in from anywhere in its region.
  else pad = Math.min(300, Math.max(dst.w, dst.h));
  pad = Math.min(Math.ceil(pad), 600);
  const w = dst.w + pad * 2, h = dst.h + pad * 2, hold = {}, id = $.bitmap(w, h, undefined, hold);
  const move = [1, 0, 0, 1, pad, pad];
  paint[2] = 0;
  // the paint is found with the inverse of its matrix
  const back = times(paint.slice(4, 10), [1, 0, 0, 1, -pad, -pad]);
  for (let i = 0; i < 6; i++) paint[4 + i] = back[i];
  $.draw(id, pad ? through(path, move) : path, paint, stops, [], []);
  const scope = el ?? G.document?.documentElement ?? null;
  if (/url\(/i.test(list) && scope) {
    if (tellsOfVisits(list, scope)) dst.clean = false;
  }
  if (scope) $.style(scope, 'color'); // its style must be there
  $.filterBitmap(id, scope, list, [pad, pad, dst.w, dst.h, dst.clean && !s.fill[PAINT]?.tainted && !s.stroke[PAINT]?.tainted ? 0 : 1]);
  drawUnfiltered(c, [0, 0, 0, 1, dst.w, 0, 1, dst.w, dst.h, 1, 0, dst.h, 4], [4, 1, ops.indexOf(s.op), 0, 1, 0, 0, 1, pad, pad, id, 0, 0, 0, 0, 0, w, h, 1], [], shadow);
};
// Would a filter show whether a link was visited? Colours of parts inside a
// link that differ for visited ones say so, whichever kind this link is.
const COLOURED_PARTS = { feFlood: 'flood-color', feDropShadow: 'flood-color', feDiffuseLighting: 'lighting-color', feSpecularLighting: 'lighting-color' };
const tellsOfVisits = (list, scope) => {
  for (const m of list.matchAll(/url\(\s*["']?#([^"')]*)["']?\s*\)/gi)) {
    const f = $.byId(G.document, m[1]);
    if (!f) continue;
    let link = f;
    while (link && !($.kind(link) === 1 && /^(?:a|area)$/.test($.name(link)) && ($.attr(link, 'href') !== null))) link = $.parent(link);
    if (!link) continue;
    const colours = () => $.kids(f).map(n => ($.kind(n) === 1 && COLOURED_PARTS[$.name(n)] ? COMPUTED.get(n, COLOURED_PARTS[$.name(n)], '') : '')).join('|');
    const plain = colours(), was = $.forcePseudo(link, 8), visited = colours();
    $.forcePseudo(link, was);
    if (plain !== visited) return true;
  }
  return false;
};
const drawCanvas = (c, path, paint, stops, shadow, source, color) => (c.s.filters ? drawFiltered(c, path, paint, stops, shadow) : drawUnfiltered(c, path, paint, stops, shadow, source, color));
const isWide = c => c.opts.colorType === 'float16' || c.opts.colorSpace !== 'srgb';
// These can take away what is there. A canvas without alpha has black behind it.
const TAKES = new Set(['source-in', 'source-out', 'destination-in', 'destination-out', 'destination-atop', 'copy', 'xor'].map(o => ops.indexOf(o)));
const drawUnfiltered = (c, path, paint, stops, shadow, source, color) => {
  const dst = c.canvas;
  if (dst.sink) drawnOn(dst);
  paintOn(c, path, paint, stops, shadow, source, color);
  if (!c.opts.alpha && TAKES.has(paint[2])) paintOn({ ...c, s: { ...c.s, clips: null } }, [0, 0, 0, 1, dst.w, 0, 1, dst.w, dst.h, 1, 0, dst.h, 4], [0, 1, ops.indexOf('destination-over'), 0, ...UNIT, 0, 0, 0, 1], [], []);
};
const paintOn = (c, path, paint, stops, shadow, source, color) => {
  const dst = c.canvas;
  if (!isWide(c)) return $.draw(dst.id, path, paint, stops, clipsOf(c), shadow);
  const surface = floatSurface(c);
  if (color) paint.push(...convertSpace(color[0], color[1], color[2], 'srgb', dst.space));
  let pixels = source && source.hdr;
  if (pixels && source.space !== dst.space) {
    const converted = new G.Float32Array(pixels.length);
    for (let i = 0; i < pixels.length; i += 4) {
      converted.set(convertSpace(pixels[i], pixels[i + 1], pixels[i + 2], source.space, dst.space), i);
      converted[i + 3] = pixels[i + 3];
    }
    pixels = converted;
  } else if (pixels === surface) pixels = surface.slice();
  const hue = c.s.shadow.hdr;
  if (shadow.length && hue) shadow.push(...convertSpace(hue[0], hue[1], hue[2], 'srgb', dst.space));
  $.draw(dst.id, path, paint, stops, clipsOf(c), shadow, surface.buffer, pixels?.buffer, SPACES.indexOf(dst.space));
};
const paintPath = (c, list, style, evenodd) => {
  if (c.canvas.id < 0) return;
  const p = paintFor(c, style);
  if (!p) return;
  if (!Array.isArray(style) && style[PAINT].tainted) c.canvas.clean = false;
  p[0][3] = evenodd ? 1 : 0;
  if (p[0][0] === 4 && p[0][10] === c.canvas.id) p[0][10] = $.copyBitmap(c.canvas.id, {});
  drawCanvas(c, list, p[0], p[1], shadowOf(c.s), null, style.hdr);
};
const outline = (c, list) => {
  const s = c.s;
  return $.strokePath(list, [s.width, ['butt', 'round', 'square'].indexOf(s.cap), ['miter', 'round', 'bevel'].indexOf(s.join), s.miter, ...s.m], s.dash.length ? [s.offset, ...s.dash] : []);
};
const box = (m, x, y, w, h) => (m === UNIT || (m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 1 && m[4] === 0 && m[5] === 0))
  ? [0, x, y, 1, x + w, y, 1, x + w, y + h, 1, x, y + h, 4]
  : through([0, x, y, 1, x + w, y, 1, x + w, y + h, 1, x, y + h, 4], m);
const ruleOf = (v, what) => { if (v === undefined || v === 'nonzero') return false; if (str(v) === 'evenodd') return true; if (str(v) === 'nonzero') return false; throw new TypeError(`${what}: The provided value '${v}' is not a valid enum value of type CanvasFillRule.`); };
// (path?, rule?) as [list in device space, rule]
const pathArgs = (x, a, b, what) => { const c = ctxOf(x); if (a instanceof Path2D) return [through(a[PEN].list, c.s.m), ruleOf(b, what)]; if (a !== null && typeof a === 'object') throw new TypeError(`${what}: parameter 1 is not of type 'Path2D'.`); return [x[PEN].list, ruleOf(a, what)]; };
const styleValue = (x, v, old) => {
  if (v instanceof CanvasGradient || v instanceof CanvasPattern) return v;
  return quickColor(v) || parseCanvasColor(v, ownColor(x), true, styledOwner(ctxOf(x))) || old;
};
const styledOwner = c => (c.owner instanceof HTMLElement && $.connected(c.owner) ? c.owner : null);
const ownColor = x => { const o = ctxOf(x).owner; if (!(o instanceof HTMLElement) || !$.connected(o)) return [0, 0, 0, 1]; return parseColor($.style(o, 'color')) || [0, 0, 0, 1]; };
// A pattern of what another site drew taints the canvas as soon as it is its style.
const taintedBy = (x, v) => { if (!Array.isArray(v) && v[PAINT].tainted) ctxOf(x).canvas.clean = false; };
const styleText = v => (Array.isArray(v) ? (v.cssText || colorText(v)) : v);
const UNITS = { px: 1, pt: 4 / 3, pc: 16, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, q: 96 / 101.6, rem: 16, rlh: 19.2, ric: 16, rcap: 11.2, rex: 8, rch: 8 };
const inPixels = ([n, u], em, lh = em * 1.2) => (u === 'em' || u === 'ic' ? n * em : u === 'lh' ? n * lh : u === '%' ? n * em / 100 : u === 'ex' || u === 'ch' ? n * em / 2 : u === 'cap' ? n * em * 0.7 : u === 'vw' || u === 'svw' || u === 'lvw' || u === 'dvw' || u === 'vi' ? n * vp()[0] / 100 : u === 'vh' || u === 'svh' || u === 'lvh' || u === 'dvh' || u === 'vb' ? n * vp()[1] / 100 : u === 'vmin' ? n * Math.min(vp()[0], vp()[1]) / 100 : u === 'vmax' ? n * Math.max(vp()[0], vp()[1]) / 100 : n * (UNITS[u] || 1));
const quoteFamily = (n, q) => (!q && /^-?[a-z_][\w-]*( -?[a-z_][\w-]*)*$/i.test(n) ? n : `"${n.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`);
const fontText = s => {
  const f = s.font, w = f.weight;
  return [f.style === 'normal' ? '' : f.style, f.caps === 'normal' ? '' : f.caps, w === 400 ? '' : w === 700 ? 'bold' : String(w), f.stretch === 'normal' ? '' : f.stretch, `${+s.px.toFixed(4)}px`, f.families.map((n, i) => quoteFamily(n, f.quoted && f.quoted[i])).join(', ')].filter(Boolean).join(' ');
};
const effectiveLang = c => {
  if (c.s.lang && c.s.lang !== 'inherit') return lc(c.s.lang);
  if (c.canvas.inherits) return c.canvas.inherits[1];
  return langOf(c.canvas.el ?? c.owner);
};
const langOf = e => {
  // One that no element shows is in the language of the document.
  if (e instanceof OffscreenCanvas) e = G.document?.documentElement;
  while (e && $.isNode(e) && $.kind(e) === 1) {
    const l = $.attr(e, 'lang');
    if (l !== null && l !== '') return lc(l);
    e = $.parent(e);
  }
  return '';
};
// Without a style there is still what the attributes of it and its ancestors say.
const directionOf = el => {
  if (!(el instanceof HTMLElement)) return 'ltr';
  if ($.connected(el)) return $.style(el, 'direction');
  for (let e = el; e && $.kind(e) === 1; e = $.parent(e)) { const d = lc($.attr(e, 'dir') ?? ''); if (d === 'rtl' || d === 'ltr') return d; }
  return 'ltr';
};
const inheritedText = c => c.inherits ?? [directionOf(c.el), langOf(c.el)];
const textSetup = (c, text) => {
  const s = c.s, gap = t => { const m = /^(-?[\d.]+)([a-z]+)$/.exec(t); return m ? inPixels([+m[1], m[2]], s.px) : 0; };
  const caps = s.caps === 'all-small-caps' || s.caps === 'all-petite-caps' ? 2 : (s.caps === 'small-caps' || s.caps === 'petite-caps' || s.font.caps === 'small-caps') ? 1 : 0;
  const lang = effectiveLang(c);
  const noLig = /^(tr|az|crh|tt|ba)(?:-|$)/.test(lang);
  const rtl = s.direction === 'rtl' || (s.direction === 'inherit' && (c.canvas.inherits ? c.canvas.inherits[0] : directionOf(c.canvas.el ?? c.owner)) === 'rtl');
  const font = [s.px, s.font.weight, fontSlant(s.font.style), gap(s.letter), gap(s.word), s.kerning === 'none' ? 1 : 0, caps, noLig ? 1 : 0, rtl ? 1 : 0, FONT_WIDTHS[s.stretch === 'normal' ? s.font.stretch : s.stretch] ?? 100], families = s.font.families.map((n, i) => (s.font.quoted && s.font.quoted[i] ? `"${n}"` : n)).join(',');
  text = str(text).replace(/[\t\n\v\f\r]/g, ' ').replace(/\0/g, '');
  let l = $.textPath(text, families, font, null);
  // Shaping selects the faces needed by these characters. If a face was
  // already cached, shape again with it before returning metrics or drawing.
  // It may lack a character, which then asks for the next one.
  while (K.fontsNow(false, true)) l = $.textPath(text, families, font, null);
  const align = s.align === 'start' ? (rtl ? 'right' : 'left') : s.align === 'end' ? (rtl ? 'left' : 'right') : s.align;
  const left = align === 'right' ? l[0] : align === 'center' ? l[0] / 2 : 0;
  const up = baselineOffset(l, s.baseline);
  return { text, families, font, l, left, up, rtl };
};
const paintText = (c, text, families, font, matrix, stroked) => {
  const images = [], path = $.textPath(text, families, font, matrix, images, !stroked && !c.s.filters);
  if (path.length || !images.length) paintPath(c, stroked ? outline(c, path) : path, stroked ? c.s.stroke : c.s.fill, false);
  if (c.canvas.id < 0) return;
  // Draw color glyphs through the normal clipped image compositor, with
  // the text transform (including maxWidth), opacity and shadows intact.
  for (let i=0; i<images.length; i+=6) {
    const id = images[i], w = images[i+1], h = images[i+2], scale = images[i+5];
    const m = times(matrix, [scale,0,0,scale,images[i+3],images[i+4]]);
    const inv = undo(m);
    if (!inv) continue;
    drawCanvas(c, box(m,0,0,w,h), [4,c.s.alpha,ops.indexOf(c.s.op),0,...inv,id,0,0,1,0,0,w,h,1], [], shadowOf(c.s));
  }
};
const drawText = (x, text, px, py, room, stroked) => {
  const c = ctxOf(x), s = c.s;
  px = +px; py = +py;
  if (!finite([px, py]) || (room !== undefined && !Number.isFinite(room = +room))) return;
  if (room !== undefined && room <= 0) return;
  const t = textSetup(c, text), k = room !== undefined && t.l[0] > room ? room / t.l[0] : 1;
  paintText(c, t.text, t.families, t.font, times(s.m, [k, 0, 0, 1, px - t.left * k, py + t.up]), stroked);
};
const drawTextCluster = (x, cluster, px, py, opts, stroked) => {
  const c = ctxOf(x), s = c.s;
  if (!cluster || !(cluster instanceof TextCluster)) throw new TypeError(`Failed to execute '${stroked ? 'strokeTextCluster' : 'fillTextCluster'}' on 'CanvasRenderingContext2D': parameter 1 is not of type 'TextCluster'.`);
  px = +px; py = +py;
  if (!finite([px, py])) return;
  const d = cluster[CV], o = opts && typeof opts === 'object' ? opts : {};
  const cx = o.x !== undefined ? +o.x : d.x, cy = o.y !== undefined ? +o.y : d.y;
  if (!finite([cx, cy])) return;
  const align = o.align !== undefined ? str(o.align) : d.align;
  const baseline = o.baseline !== undefined ? str(o.baseline) : d.baseline;
  const m = $.textPath(d.text, d._families, d._font, null);
  const effAlign = align === 'start' ? (d._rtl ? 'right' : 'left') : align === 'end' ? (d._rtl ? 'left' : 'right') : align;
  const left = effAlign === 'right' ? m[0] : effAlign === 'center' ? m[0] / 2 : 0;
  const up = baselineOffset(m, baseline);
  paintText(c, d.text, d._families, d._font, times(s.m, [1, 0, 0, 1, px + cx - left, py + cy + up]), stroked);
};
const choice = (key, values) => ({ get() { return ctxOf(this).s[key]; }, set(v) { const ctx = ctxOf(this); v = str(v); if (values.includes(v)) ctx.s[key] = v; } });
const numeric = (key, ok) => ({ get() { return ctxOf(this).s[key]; }, set(v) { const ctx = ctxOf(this); v = Number(v); if (Number.isFinite(v) && ok(v)) ctx.s[key] = v; } });
const length = key => ({ get() { return ctxOf(this).s[key]; }, set(v) { const ctx = ctxOf(this); v = lc(str(v)).trim(); const m = /^(-?(?:\d+\.?\d*|\.\d+))(px|r?em|r?ex|r?ch|r?ic|r?cap|r?lh|pt|pc|in|cm|mm|q|v[whib]|vmin|vmax|[sld]v[whib])$/.exec(v); if (m) ctx.s[key] = String(+m[1]) + m[2]; else if (v === '0') ctx.s[key] = '0px'; } });
const attributes = {
  globalAlpha: numeric('alpha', v => v >= 0 && v <= 1),
  globalCompositeOperation: choice('op', ops),
  lineWidth: numeric('width', v => v > 0), miterLimit: numeric('miter', v => v > 0), lineDashOffset: numeric('offset', () => true),
  lineCap: choice('cap', ['butt', 'round', 'square']), lineJoin: choice('join', ['miter', 'round', 'bevel']),
  shadowBlur: numeric('blur', v => v >= 0), shadowOffsetX: numeric('sx', () => true), shadowOffsetY: numeric('sy', () => true),
  shadowColor: { get() { return styleText(ctxOf(this).s.shadow); }, set(v) { const c = quickColor(v) || parseCanvasColor(v, ownColor(this), false, styledOwner(ctxOf(this))); if (c) ctxOf(this).s.shadow = c; } },
  fillStyle: { get() { return styleText(ctxOf(this).s.fill); }, set(v) { const s = ctxOf(this).s; s.fill = styleValue(this, v, s.fill); taintedBy(this, s.fill); } },
  strokeStyle: { get() { return styleText(ctxOf(this).s.stroke); }, set(v) { const s = ctxOf(this).s; s.stroke = styleValue(this, v, s.stroke); taintedBy(this, s.stroke); } },
  imageSmoothingEnabled: { get() { return ctxOf(this).s.smooth; }, set(v) { ctxOf(this).s.smooth = !!v; } },
  imageSmoothingQuality: choice('quality', ['low', 'medium', 'high']),
  textAlign: choice('align', ['start', 'end', 'left', 'right', 'center']),
  textBaseline: choice('baseline', ['top', 'hanging', 'middle', 'alphabetic', 'ideographic', 'bottom']),
  direction: choice('direction', ['ltr', 'rtl', 'inherit']),
  lang: { get() { return ctxOf(this).s.lang; }, set(v) { ctxOf(this).s.lang = str(v); } },
  letterSpacing: length('letter'), wordSpacing: length('word'),
  fontKerning: choice('kerning', ['auto', 'normal', 'none']), fontStretch: choice('stretch', ['ultra-condensed', 'extra-condensed', 'condensed', 'semi-condensed', 'normal', 'semi-expanded', 'expanded', 'extra-expanded', 'ultra-expanded']),
  fontVariantCaps: choice('caps', ['normal', 'small-caps', 'all-small-caps', 'petite-caps', 'all-petite-caps', 'unicase', 'titling-caps']), textRendering: choice('rendering', ['auto', 'optimizeSpeed', 'optimizeLegibility', 'geometricPrecision']),
  filter: {
    get() { return ctxOf(this).s.filter; },
    set(v) {
      const c = ctxOf(this), t = str(v);
      if (t === c.s.filter || /^\s*(?:inherit|initial|unset|revert|revert-layer)\s*$/i.test(t) || /\b(?:var|env|attr)\(/i.test(t) || !CSSP.parse('filter', t)) return;
      c.s.filter = t;
      c.s.filters = /^\s*none\s*$/i.test(t) ? null : t;
    },
  },
  font: {
    get() { return fontText(ctxOf(this).s); },
    set(v) {
      const c = ctxOf(this), text = str(v);
      let f = knownFonts.get(text);
      if (!f) {
        f = parseFont(text);
        if (!f) return;
        knownFonts.set(text, f);
      }
      const connected = c.owner instanceof HTMLElement && $.connected(c.owner);
      const em = connected ? parseFloat($.style(c.owner, 'font-size')) || 10 : 10;
      const lhRaw = connected ? $.style(c.owner, 'line-height') : '';
      const lh = lhRaw && lhRaw !== 'normal' ? parseFloat(lhRaw) || em * 1.2 : em * 1.2;
      c.s.font = f; c.s.px = f.size[1] === 'math' ? (connected ? em : 16) : inPixels(f.size, em, lh);
      c.s.caps = 'normal';
    },
  },
};
const transformed = (x, m) => { const c = ctxOf(x); c.s.m = m; x[PEN].m = m; };
const methods = {
  save() { const c = ctxOf(this); c.stack.push({ ...c.s }); },
  restore() { const c = ctxOf(this); if (!c.stack.length) return; c.s = c.stack.pop(); this[PEN].m = c.s.m; },
  reset() { const c = ctxOf(this); if (c.canvas.id >= 0) sizedCanvas(c.canvas, c.canvas.w, c.canvas.h); else resetContext(this); },
  isContextLost() { ctxOf(this); return false; },
  getContextAttributes() { return { ...ctxOf(this).opts }; },
  scale(x, y) { need(2, arguments, "'scale' on 'CanvasRenderingContext2D'"); x = +x; y = +y; if (finite([x, y])) transformed(this, times(ctxOf(this).s.m, [x, 0, 0, y, 0, 0])); },
  rotate(angle) { need(1, arguments, "'rotate' on 'CanvasRenderingContext2D'"); angle = +angle; if (finite([angle])) { const c = Math.cos(angle), s = Math.sin(angle); transformed(this, times(ctxOf(this).s.m, [c, s, -s, c, 0, 0])); } },
  translate(x, y) { need(2, arguments, "'translate' on 'CanvasRenderingContext2D'"); x = +x; y = +y; if (finite([x, y])) transformed(this, times(ctxOf(this).s.m, [1, 0, 0, 1, x, y])); },
  transform(a, b, c, d, e, f) { need(6, arguments, "'transform' on 'CanvasRenderingContext2D'"); const m = [a, b, c, d, e, f].map(Number); if (finite(m)) transformed(this, times(ctxOf(this).s.m, m)); },
  setTransform(a = undefined, b, c, d, e, f) {
    ctxOf(this);
    if (arguments.length <= 1) { const m = matrixSix(a); if (finite(m)) transformed(this, m); return; }
    need(6, arguments, "'setTransform' on 'CanvasRenderingContext2D'");
    const m = [a, b, c, d, e, f].map(Number);
    if (finite(m)) transformed(this, m);
  },
  getTransform() { return new DOMMatrix(ctxOf(this).s.m); },
  resetTransform() { transformed(this, UNIT); },
  beginPath() { ctxOf(this); const p = this[PEN]; p.list = []; p.x = p.y = p.sx = p.sy = 0; },
  fill(a = undefined, b) { const [list, odd] = pathArgs(this, a, b, "Failed to execute 'fill' on 'CanvasRenderingContext2D'"), c = ctxOf(this); paintPath(c, list, c.s.fill, odd); },
  stroke(path = undefined) { const [list] = pathArgs(this, path, undefined, "Failed to execute 'stroke' on 'CanvasRenderingContext2D'"), c = ctxOf(this); paintPath(c, outline(c, list), c.s.stroke, false); },
  clip(a = undefined, b) { const [list, odd] = pathArgs(this, a, b, "Failed to execute 'clip' on 'CanvasRenderingContext2D'"), c = ctxOf(this); c.s.clips = clippedBy(c.s.clips, [odd ? 1 : 0, ...list]); },
  isPointInPath(a, b, d = undefined, e) {
    need(2, arguments, "'isPointInPath' on 'CanvasRenderingContext2D'");
    const own = !(a instanceof Path2D), [list, odd] = pathArgs(this, own ? d : a, own ? undefined : e, "Failed to execute 'isPointInPath' on 'CanvasRenderingContext2D'"), [x, y] = own ? [+a, +b] : [+b, +d];
    return finite([x, y]) && $.inPath(list, odd, x, y);
  },
  isPointInStroke(a, b, d = undefined) {
    need(2, arguments, "'isPointInStroke' on 'CanvasRenderingContext2D'");
    const own = !(a instanceof Path2D), [list] = pathArgs(this, own ? undefined : a, undefined, "Failed to execute 'isPointInStroke' on 'CanvasRenderingContext2D'"), [x, y] = own ? [+a, +b] : [+b, +d];
    return finite([x, y]) && $.inPath(outline(ctxOf(this), list), false, x, y);
  },
  clearRect(x, y, w, h) {
    need(4, arguments, "'clearRect' on 'CanvasRenderingContext2D'");
    const c = ctxOf(this);
    x = +x; y = +y; w = +w; h = +h;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h) || c.canvas.id < 0) return;
    drawUnfiltered(c, box(c.s.m, x, y, w, h), c.opts.alpha ? [0, 1, 6, 0, ...UNIT, 0, 0, 0, 1] : [0, 1, 0, 0, ...UNIT, 0, 0, 0, 1], [], []);
  },
  fillRect(x, y, w, h) {
    need(4, arguments, "'fillRect' on 'CanvasRenderingContext2D'");
    const c = ctxOf(this);
    x = +x; y = +y; w = +w; h = +h;
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(w) && Number.isFinite(h) && w && h) {
      paintPath(c, box(c.s.m, x, y, w, h), c.s.fill, false);
    }
  },
  strokeRect(x, y, w, h) {
    need(4, arguments, "'strokeRect' on 'CanvasRenderingContext2D'");
    const c = ctxOf(this);
    [x, y, w, h] = [x, y, w, h].map(Number);
    if (!finite([x, y, w, h]) || (!w && !h)) return;
    paintPath(c, outline(c, w && h ? box(c.s.m, x, y, w, h) : through([0, x, y, 1, x + w, y + h, 4], c.s.m)), c.s.stroke, false);
  },
  setLineDash(segments) {
    need(1, arguments, "'setLineDash' on 'CanvasRenderingContext2D'");
    const c = ctxOf(this);
    if (segments === null || (typeof segments !== 'object' && typeof segments !== 'function')) throw new TypeError("Failed to execute 'setLineDash' on 'CanvasRenderingContext2D': The provided value cannot be converted to a sequence.");
    const itFn = $.pageGet(segments, Symbol.iterator);
    if (typeof itFn !== 'function') throw new TypeError("Failed to execute 'setLineDash' on 'CanvasRenderingContext2D': The provided value cannot be converted to a sequence.");
    const iter = itFn.call(segments), next = $.pageGet(iter, 'next'), l = [];
    for (;;) {
      const step = $.pageCall(next, undefined, iter);
      if (step.done) break;
      Object.defineProperty(l, l.length, { value: Number(step.value), writable: true, enumerable: true, configurable: true });
    }
    for (let i = 0; i < l.length; i++) if (!Number.isFinite(l[i]) || l[i] < 0) return;
    if (l.length % 2) {
      const n = l.length;
      for (let i = 0; i < n; i++) Object.defineProperty(l, l.length, { value: l[i], writable: true, enumerable: true, configurable: true });
    }
    c.s.dash = l;
  },
  getLineDash() {
    const d = ctxOf(this).s.dash, out = [];
    for (let i = 0; i < d.length; i++) Object.defineProperty(out, i, { value: d[i], writable: true, enumerable: true, configurable: true });
    return out;
  },
  fillText(text, x, y, maxWidth = undefined) { need(3, arguments, "'fillText' on 'CanvasRenderingContext2D'"); drawText(this, text, x, y, maxWidth, false); },
  strokeText(text, x, y, maxWidth = undefined) { need(3, arguments, "'strokeText' on 'CanvasRenderingContext2D'"); drawText(this, text, x, y, maxWidth, true); },
  fillTextCluster(cluster, x, y, options) { need(3, arguments, "'fillTextCluster' on 'CanvasRenderingContext2D'"); drawTextCluster(this, cluster, x, y, options, false); },
  strokeTextCluster(cluster, x, y, options) { need(3, arguments, "'strokeTextCluster' on 'CanvasRenderingContext2D'"); drawTextCluster(this, cluster, x, y, options, true); },
  measureText(text) {
    need(1, arguments, "'measureText' on 'CanvasRenderingContext2D'");
    const c = ctxOf(this), t0 = textSetup(c, text), { l, left, up, rtl, families, font } = t0, t = Object.create(TextMetrics.prototype);
    hide(t, CV, { width: l[0], actualBoundingBoxLeft: left - l[3], actualBoundingBoxRight: l[5] - left, fontBoundingBoxAscent: l[1] - up, fontBoundingBoxDescent: l[2] + up, actualBoundingBoxAscent: -l[4] - up, actualBoundingBoxDescent: l[6] + up, emHeightAscent: l[1] / (l[1] + l[2]) * c.s.px - up, emHeightDescent: l[2] / (l[1] + l[2]) * c.s.px + up, hangingBaseline: l[8] - up, alphabeticBaseline: -up || 0, ideographicBaseline: l[9] - up, _text: t0.text, _families: families, _font: font, _l: l, _left: left, _up: up, _rtl: rtl, _align: c.s.align, _baseline: c.s.baseline });
    return t;
  },
  createLinearGradient(x0, y0, x1, y1) { ctxOf(this); need(4, arguments, "'createLinearGradient' on 'CanvasRenderingContext2D'"); return gradient(1, gradientNumbers('createLinearGradient', [x0, y0, x1, y1])); },
  createRadialGradient(x0, y0, r0, x1, y1, r1) {
    ctxOf(this); need(6, arguments, "'createRadialGradient' on 'CanvasRenderingContext2D'");
    const l = gradientNumbers('createRadialGradient', [x0, y0, r0, x1, y1, r1]);
    for (const r of [l[2], l[5]]) if (r < 0) fail('IndexSizeError', `Failed to execute 'createRadialGradient' on 'CanvasRenderingContext2D': The r${r === l[2] ? 0 : 1} provided is less than 0.`);
    return gradient(2, l);
  },
  createConicGradient(startAngle, x, y) { ctxOf(this); need(3, arguments, "'createConicGradient' on 'CanvasRenderingContext2D'"); return gradient(3, gradientNumbers('createConicGradient', [startAngle, x, y])); },
  createPattern(image, repetition) {
    need(2, arguments, "'createPattern' on 'CanvasRenderingContext2D'");
    const what = "Failed to execute 'createPattern' on 'CanvasRenderingContext2D'", s = sourceOf(image, what, ctxOf(this).owner);
    const r = repetition === null ? '' : str(repetition);
    if (!['', 'repeat', 'repeat-x', 'repeat-y', 'no-repeat'].includes(r)) fail('SyntaxError', `${what}: The provided type ('${r}') is not one of 'repeat', 'no-repeat', 'repeat-x', or 'repeat-y'.`);
    if (!s) return null;
    const p = Object.create(CanvasPattern.prototype);
    hide(p, PAINT, { pixels: G.HTMLImageElement && image instanceof G.HTMLImageElement ? s.pixels : null, source: G.HTMLImageElement && image instanceof G.HTMLImageElement ? s.id : $.copyBitmap(s.id, p), x: r === '' || r === 'repeat' || r === 'repeat-x' ? 1 : 0, y: r === '' || r === 'repeat' || r === 'repeat-y' ? 1 : 0, m: UNIT, tainted: !s.clean });
    return p;
  },
  drawImage(image, ...l) {
    const what = "Failed to execute 'drawImage' on 'CanvasRenderingContext2D'", c = ctxOf(this);
    need(3, arguments, "'drawImage' on 'CanvasRenderingContext2D'");
    if (l.length !== 2 && l.length !== 4 && l.length < 8) throw new TypeError(`${what}: Valid arities are: [3, 5, 9], but ${l.length + 1} arguments provided.`);
    let s = sourceOf(image, what, c.owner);
    const n = l.map(Number);
    if (!s || !finite(n)) return;
    let [sx, sy, sw, sh, dx, dy, dw, dh] = l.length >= 8 ? n : l.length === 4 ? [0, 0, s.w, s.h, ...n] : [0, 0, s.w, s.h, ...n, s.w, s.h];
    if (sw < 0) { sx += sw; sw = -sw; }
    if (sh < 0) { sy += sh; sh = -sh; }
    if (dw < 0) { dx += dw; dw = -dw; }
    if (dh < 0) { dy += dh; dh = -dh; }
    if (!sw || !sh || !dw || !dh) return;
    // only what lies inside the source is drawn
    let kx = dw / sw, ky = dh / sh, x0 = Math.max(0, sx), y0 = Math.max(0, sy), x1 = Math.min(s.w, sx + sw), y1 = Math.min(s.h, sy + sh);
    if (x1 <= x0 || y1 <= y0) return;
    dx += (x0 - sx) * kx; dy += (y0 - sy) * ky; dw = (x1 - x0) * kx; dh = (y1 - y0) * ky;
    const u = undo(c.s.m);
    if (!u || c.canvas.id < 0 || !s.raster && s.id < 0) return;
    if (!s.clean) c.canvas.clean = false;
    if (s.raster) {
      const m = c.s.m, r = s.raster(kx * Math.hypot(m[0], m[1]), ky * Math.hypot(m[2], m[3])), rx = r.w / s.w, ry = r.h / s.h;
      x0 *= rx; x1 *= rx; y0 *= ry; y1 *= ry; kx /= rx; ky /= ry;
      s = r;
    }
    const id = s.id === c.canvas.id ? $.copyBitmap(s.id, {}) : s.id;
    drawCanvas(c, box(c.s.m, dx, dy, dw, dh), [4, c.s.alpha, ops.indexOf(c.s.op), 0, ...times([1 / kx, 0, 0, 1 / ky, x0 - dx / kx, y0 - dy / ky], u), id, 0, 0, c.s.smooth ? 1 : 0, Math.floor(x0), Math.floor(y0), Math.ceil(x1) - Math.floor(x0), Math.ceil(y1) - Math.floor(y0), 1], [], shadowOf(c.s), s);
  },
  createImageData(a, b = undefined, settings) {
    const w = peerRealm(this); if (w) return w.CanvasRenderingContext2D.prototype.createImageData.apply(this, arguments);
    need(1, arguments, "'createImageData' on 'CanvasRenderingContext2D'");
    ctxOf(this);
    if (arguments.length === 1) { if (!(a instanceof ImageData)) throw new TypeError("Failed to execute 'createImageData' on 'CanvasRenderingContext2D': parameter 1 is not of type 'ImageData'."); return new ImageData(a.width, a.height, { colorSpace: a.colorSpace, pixelFormat: a.pixelFormat }); }
    return new ImageData(...imageSize('createImageData', a, b), { colorSpace: settings?.colorSpace ?? ctxOf(this).opts.colorSpace, pixelFormat: settings?.pixelFormat });
  },
  getImageData(sx, sy, sw, sh, settings = undefined) {
    const pw = peerRealm(this); if (pw) return pw.CanvasRenderingContext2D.prototype.getImageData.apply(this, arguments);
    need(4, arguments, "'getImageData' on 'CanvasRenderingContext2D'");
    const c = ctxOf(this);
    let x = enforcedLong(sx, 'getImageData'), y = enforcedLong(sy, 'getImageData');
    const raw = [enforcedLong(sw, 'getImageData'), enforcedLong(sh, 'getImageData')];
    if (!c.canvas.clean) fail('SecurityError', "Failed to execute 'getImageData' on 'CanvasRenderingContext2D': The canvas has been tainted by cross-origin data.");
    const [w, h] = imageSize('getImageData', ...raw);
    if (raw[0] < 0) x += raw[0];
    if (raw[1] < 0) y += raw[1];
    if (c.opts.colorSpace !== 'srgb' && settings?.colorSpace === undefined)
      settings = {colorSpace:c.opts.colorSpace,pixelFormat:settings?.pixelFormat};
    const d = new ImageData(w, h, settings);
    if (d.pixelFormat === 'rgba-float16' || c.canvas.hdr) {
      if (c.canvas.hdr) {
        const srcSpace = c.opts.colorSpace, dstSpace = d.colorSpace;
        const scale = d.pixelFormat === 'rgba-float16' ? 1 : 255;
        for (let py = 0; py < h; py++) {
          const cy = y + py;
          if (cy < 0 || cy >= c.canvas.h) continue;
          for (let px = 0; px < w; px++) {
            const cx = x + px;
            if (cx < 0 || cx >= c.canvas.w) continue;
            const si = (cy * c.canvas.w + cx) * 4, di = (py * w + px) * 4;
            const [r, g, b] = convertSpace(c.canvas.hdr[si], c.canvas.hdr[si + 1], c.canvas.hdr[si + 2], srcSpace, dstSpace);
            d.data[di] = r*scale; d.data[di + 1] = g*scale; d.data[di + 2] = b*scale;
            d.data[di + 3] = c.canvas.hdr[si + 3]*scale;
          }
        }
      } else if (c.canvas.id >= 0) {
        const tmp = new G.Uint8ClampedArray(w * h * 4);
        $.getPixels(c.canvas.id, tmp.buffer, w, [x, y, 0, 0, w, h]);
        for (let i = 0; i < tmp.length; i += 4) {
          const [r, g, b] = convertSpace(tmp[i] / 255, tmp[i + 1] / 255, tmp[i + 2] / 255, 'srgb', d.colorSpace);
          d.data[i] = r; d.data[i + 1] = g; d.data[i + 2] = b; d.data[i + 3] = tmp[i + 3] / 255;
        }
      }
      return d;
    }
    if (c.canvas.id >= 0) {
      const data = d.data;
      $.getPixels(c.canvas.id, data.buffer, w, [x, y, 0, 0, w, h]);
      if (d.colorSpace !== 'srgb') {
        const convert = canvasColorBytes(d.colorSpace);
        for (let i=0; i<data.length; i+=4) {
          const rgb = convert(data[i],data[i+1],data[i+2]);
          data[i] = rgb[0]; data[i+1] = rgb[1]; data[i+2] = rgb[2];
        }
      }
    }
    return d;
  },
  putImageData(image, dx, dy, x = undefined, y, w, h) {
    need(3, arguments, "'putImageData' on 'CanvasRenderingContext2D'");
    const c = ctxOf(this);
    if (!(image instanceof ImageData)) throw new TypeError("Failed to execute 'putImageData' on 'CanvasRenderingContext2D': parameter 1 is not of type 'ImageData'.");
    dx = enforcedLong(dx, 'putImageData'); dy = enforcedLong(dy, 'putImageData');
    if (arguments.length > 3) { need(7, arguments, "'putImageData' on 'CanvasRenderingContext2D'"); [x, y, w, h] = [x, y, w, h].map(v => enforcedLong(v, 'putImageData')); } else { x = y = 0; w = image.width; h = image.height; }
    if (w < 0) { x += w; w = -w; }
    if (h < 0) { y += h; h = -h; }
    if (x < 0) { w += x; x = 0; }
    if (y < 0) { h += y; y = 0; }
    w = Math.min(w, image.width - x); h = Math.min(h, image.height - y);
    if (w <= 0 || h <= 0 || c.canvas.id < 0) return;
    putPixels(c.canvas.id, image, dx, dy, x, y, w, h);
    drawnOn(c.canvas);
    if (isWide(c) && c.canvas.w > 0 && c.canvas.h > 0) {
      floatSurface(c);
      const isF16 = image.pixelFormat === 'rgba-float16', srcSpace = image.colorSpace, dstSpace = c.opts.colorSpace;
      const kept = c.opts.colorType === 'float16' ? v => v : v => Math.round(Math.max(0, Math.min(1, v)) * 255) / 255;
      for (let py = 0; py < h; py++) {
        const cy = dy + y + py;
        if (cy < 0 || cy >= c.canvas.h) continue;
        for (let px = 0; px < w; px++) {
          const cx = dx + x + px;
          if (cx < 0 || cx >= c.canvas.w) continue;
          const si = ((y + py) * image.width + (x + px)) * 4, di = (cy * c.canvas.w + cx) * 4;
          const sr = isF16 ? image.data[si] : image.data[si] / 255;
          const sg = isF16 ? image.data[si + 1] : image.data[si + 1] / 255;
          const sb = isF16 ? image.data[si + 2] : image.data[si + 2] / 255;
          const sa = isF16 ? image.data[si + 3] : image.data[si + 3] / 255;
          const [r, g, b] = convertSpace(sr, sg, sb, srcSpace, dstSpace);
          c.canvas.hdr[di] = kept(r); c.canvas.hdr[di + 1] = kept(g); c.canvas.hdr[di + 2] = kept(b); c.canvas.hdr[di + 3] = kept(sa);
        }
      }
    }
  },
  drawFocusIfNeeded(a, b = undefined) {
    const what = "'drawFocusIfNeeded' on 'CanvasRenderingContext2D'";
    need(1, arguments, what);
    const own = arguments.length < 2, el = own ? a : b, c = ctxOf(this);
    if (!own && !(a instanceof Path2D)) throw new TypeError(`Failed to execute ${what}: parameter 1 is not of type 'Path2D'.`);
    if (!(el instanceof G.Element)) throw new TypeError(`Failed to execute ${what}: parameter ${own ? 1 : 2} is not of type 'Element'.`);
    if (!(c.owner instanceof HTMLElement) || c.canvas.id < 0 || G.document.activeElement !== el || !$.contains(c.owner, el)) return;
    const [list] = pathArgs(this, own ? undefined : a, undefined, what);
    const ring = (width, color) => $.draw(c.canvas.id, $.strokePath(list, [width, 1, 1, 10, ...c.s.m], []), [0, 1, 0, 0, ...UNIT, ...color, 1], [], clipsOf(c), []);
    ring(3, [1, 1, 1]);
    ring(2, [16 / 255, 16 / 255, 16 / 255]);
  },
};
const enforcedLong = (v, what) => {
  v = +v;
  if (!Number.isFinite(v)) throw new TypeError(`Failed to execute '${what}' on 'CanvasRenderingContext2D': The provided long value is non-finite.`);
  v = Math.trunc(v);
  if (v < -2147483648 || v > 2147483647) throw new TypeError(`Failed to execute '${what}' on 'CanvasRenderingContext2D': Value is outside the 'long' value range.`);
  return v;
};
const imageSize = (what, w, h) => {
  w = Math.abs(enforcedLong(w, what)); h = Math.abs(enforcedLong(h, what));
  if (!w || !h) fail('IndexSizeError', `Failed to execute '${what}' on 'CanvasRenderingContext2D': The source ${w ? 'height' : 'width'} is 0.`);
  if (w * h * 4 > 0x7fffffff) throw new RangeError(`Failed to execute '${what}' on 'CanvasRenderingContext2D': Out of memory at ImageData creation`);
  return [w, h];
};
const gradientNumbers = (what, l) => { l = l.map(Number); if (!finite(l)) throw new TypeError(`Failed to execute '${what}' on 'CanvasRenderingContext2D': The provided double value is non-finite.`); return l; };
// The shortest drawImage overload takes an image and two coordinates.
Object.defineProperty(methods.drawImage, 'length', { value: 3, configurable: true });
class CanvasRenderingContext2D { constructor() { illegal(); } get canvas() { return ctxOf(this).owner; } }
class OffscreenCanvasRenderingContext2D { constructor() { illegal(); } get canvas() { return ctxOf(this).owner; } }
for (const cls of [CanvasRenderingContext2D, OffscreenCanvasRenderingContext2D]) {
  mixIn(cls, pathMethods);
  mixIn(cls, methods);
  for (const k in attributes) mixMember(cls, k, { ...attributes[k], configurable: true, enumerable: true });
  tag(cls, cls === CanvasRenderingContext2D ? 'CanvasRenderingContext2D' : 'OffscreenCanvasRenderingContext2D');
}
