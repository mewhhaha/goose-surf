// -------------------------------------------------------------- controls
const resolveRefTarget = (el, pred) => {
  if (!el) return null;
  let cur = el;
  const seen = new Set();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    if (pred(cur)) return el;
    const s = K.shadows && $.kind(cur) === 1 ? $.shadow(cur, false) : null;
    const rt = s?.referenceTarget;
    if (!rt) break;
    cur = $.byId(s, rt);
  }
  return null;
};
const resolveRefFinal = el => {
  let cur = el;
  const seen = new Set();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const s = K.shadows && $.kind(cur) === 1 ? $.shadow(cur, false) : null;
    const rt = s?.referenceTarget;
    if (rt == null) break;
    if (rt === '') return null;
    cur = $.byId(s, rt);
  }
  return cur;
};
const isFormEl = f => $.name(f) === 'form' && $.ns(f) === 0;
const isDatalistEl = d => $.name(d) === 'datalist' && $.ns(d) === 0;
const formOf = n => {
  const id = $.connected(n) ? $.attr(n, 'form') : null;
  if (id !== null) { const f = id && $.byId($.root(n), id); return resolveRefTarget(f, isFormEl); }
  return $.parserForm(n) || $.closest(n, 'form');
};
const labelControl = l => {
  const f = $.attr(l, 'for'), root = $.root(l), any = 'button,input,meter,output,progress,select,textarea,*';
  if (f !== null) { const c = f ? $.byId(root, f) : null; return resolveRefTarget(c, labelable); }
  return $.query(l, any, true).find(labelable) || null;
};
const labelable = c => $.ns(c) === 0 && (LABELABLE.includes($.name(c)) ? $.name(c) !== 'input' || c.type !== 'hidden' : !!(watchCustom() && formAssociated(c)));
const formAssociated = c => !!(c[UP] || c[CE_UPGRADING])?.formAssociated;
// The labels below a root by their for attribute, each list in tree order.
// Controls are not kept, since upgrades and reference targets can change what a
// label's control is without a new version.
const labelsFor = (root, id) => {
  const kept = cached(root, 'labels for', () => ({ seen: -1 }));
  if (kept.seen !== $.version()) {
    kept.seen = $.version(); kept.ids = new Map();
    const labels = $.query(root, 'label', true);
    if ($.kind(root) === 1 && $.name(root) === 'label') labels.unshift(root);
    for (const l of labels) {
      const f = $.ns(l) === 0 ? $.attr(l, 'for') : null;
      if (f === null) continue;
      const same = kept.ids.get(f);
      if (same) same.push(l); else kept.ids.set(f, [l]);
    }
  }
  return kept.ids.get(id) || [];
};
const labelsOf = n => (labelable(n) ? cached(n, 'labels', () => liveList(NodeList.prototype, () => {
  if (!labelable(n)) return [];
  // A label names its control by id, or holds it.
  const id = $.attr(n, 'id', true), named = id ? labelsFor($.root(n), id) : [], around = [];
  for (let l = $.closest(n, 'label'); l; l = $.parent(l) && $.closest($.parent(l), 'label')) if ($.ns(l) === 0 && $.attr(l, 'for') === null) around.push(l);
  const out = [...named, ...around].filter(l => labelControl(l) === n);
  if (around.length) out.sort($.order);
  if (K.shadows) {
    let cur = n;
    while (cur) {
      const r = $.root(cur);
      if ($.kind(r) !== 11 || !$.hostOf(r)) break;
      const host = $.hostOf(r);
      const hid = $.attr(host, 'id');
      if (hid && resolveRefFinal(host) === n) {
        for (const l of $.query($.root(host), 'label', true)) {
          if ($.ns(l) === 0 && $.attr(l, 'for') === hid && !out.includes(l)) out.push(l);
        }
      }
      cur = host;
    }
  }
  return out;
})) : null);
const LABELABLE = ['button', 'input', 'meter', 'output', 'progress', 'select', 'textarea'];
const SELR = $.symbol('selection range'), FOCUSV = $.symbol('value at focus'), VALID = $.symbol('custom validity'), FILES = $.symbol('files'), DIRTY = $.symbol('dirty'), BYUSER = $.symbol('last changed by the user');
const TEXTY = ['text', 'search', 'url', 'tel', 'password'];
const DATED = ['date', 'month', 'week', 'time', 'datetime-local'];
const NUMERIC = [...DATED, 'number', 'range'];
const TYPED = [...TEXTY, 'email', 'number', 'date', 'time', 'datetime-local', 'month', 'week'];
const INPUT_TYPES = [...TYPED, 'hidden', 'color', 'range', 'checkbox', 'radio', 'file', 'submit', 'image', 'reset', 'button'];
// What `value` is of an input: its own value, the attribute, or files.
const valueMode = t => (TYPED.includes(t) || t === 'range' || t === 'color' ? 'value' : t === 'checkbox' || t === 'radio' ? 'on' : t === 'file' ? 'filename' : 'default');
const inputType = v => { const t = lc(v || ''); return INPUT_TYPES.includes(t) ? t : 'text'; };
// What an enumerated attribute is.
const enumAttr = (C, prop, attr, words, missing, invalid = missing) => Object.defineProperty(C.prototype, prop, { configurable: true, enumerable: true, get() { const v = $.attr(this, attr); if (v === null) return missing; const l = lc(v); return words.includes(l) ? l : invalid; }, set(v) { this.setAttribute(attr, v); } });
const leadingInt = (s, limit = 2147483647) => {
  if (s === null) return null;
  const m = /^[\t\n\f\r ]*([-+]?\d+)/.exec(s);
  if (!m) return null;
  const n = +m[1];
  if (Math.abs(n) > limit) return null;
  return n;
};
// An attribute that is a count, or -1.
const countAttr = (C, prop, other) => Object.defineProperty(C.prototype, prop, {
  configurable: true, enumerable: true,
  get() { const n = leadingInt($.attr(this, prop.toLowerCase())); return n === null || n < 0 ? -1 : n + 0; },
  set(v) { v = toLong(v); const o = this[other]; if (v < 0) fail('IndexSizeError', `Failed to set the '${prop}' property on '${C.name}': The value provided (${v}) is negative.`); if (o >= 0 && (prop === 'maxLength' ? v < o : v > o)) fail('IndexSizeError', `Failed to set the '${prop}' property on '${C.name}': The ${prop} provided (${v}) is ${prop === 'maxLength' ? 'less than the minimum' : 'greater than the maximum'} bound (${o}).`); this.setAttribute(prop.toLowerCase(), v); },
});
const sizeAttr = (C, tag, prop, base) => Object.defineProperty(C.prototype, prop, {
  configurable: true, enumerable: true,
  get() {
    checkTextReceiver(this, tag);
    const n = leadingInt($.attr(this, prop));
    if (n === null || n <= 0) return base;
    return n;
  },
  set(v) {
    checkTextReceiver(this, tag);
    v = toULong(v);
    if (v === 0 && tag === 'input') fail('IndexSizeError', "Failed to set the 'size' property on 'HTMLInputElement': The value provided is 0, which is an invalid size.");
    if (v === 0 || v > 2147483647) v = base;
    this.setAttribute(prop, v);
  },
});

// ------------------------------------------------------- dates and numbers
const FLOAT = /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][-+]?\d+)?$/;
const floatOf = s => { if (s === null || s === undefined || !FLOAT.test(s)) return NaN; const x = +s; return Number.isFinite(x) ? x : NaN; };
const DAY = 86400000, LAST_DAY = 8.64e15;
const daysIn = (y, m) => new Date(Date.UTC(2000 + (y % 400), m, 0)).getUTCDate();
const utc = (y, m, d) => { const t = new Date(0); t.setUTCFullYear(y, m - 1, d); return t.getTime(); };
const readDay = s => { const m = /^(\d{4,})-(\d\d)-(\d\d)$/.exec(s); if (!m) return NaN; const [y, mo, d] = [+m[1], +m[2], +m[3]]; if (y < 1 || mo < 1 || mo > 12 || d < 1 || d > daysIn(y, mo)) return NaN; const t = utc(y, mo, d); return Math.abs(t) <= LAST_DAY ? t : NaN; };
const readClock = s => { const m = /^(\d\d):(\d\d)(?::(\d\d)(?:\.(\d{1,3}))?)?$/.exec(s); if (!m || +m[1] > 23 || +m[2] > 59 || +(m[3] || 0) > 59) return NaN; return ((+m[1] * 60 + +m[2]) * 60 + +(m[3] || 0)) * 1000 + +(m[4] || '').padEnd(3, '0'); };
// The Monday week 1 of a year starts on.
const weekOne = y => { const t = utc(y, 1, 4); return t - ((new Date(t).getUTCDay() + 6) % 7) * DAY; };
const READ = {
  date: readDay,
  month: s => { const m = /^(\d{4,})-(\d\d)$/.exec(s); return m && +m[1] >= 1 && +m[2] >= 1 && +m[2] <= 12 && !(utc(+m[1], +m[2], 1) > LAST_DAY) ? (+m[1] - 1970) * 12 + +m[2] - 1 : NaN; },
  week: s => { const m = /^(\d{4,})-W(\d\d)$/.exec(s); if (!m || +m[1] < 1 || +m[2] < 1) return NaN; const t = weekOne(+m[1]) + (+m[2] - 1) * 7 * DAY; return t < weekOne(+m[1] + 1) && t <= LAST_DAY ? t : NaN; },
  time: readClock,
  'datetime-local': s => { const i = s.search(/[T ]/); if (i < 0) return NaN; const d = readDay(s.slice(0, i)), c = readClock(s.slice(i + 1)); return d + c; },
  number: floatOf, range: floatOf,
};
const two = n => String(n).padStart(2, '0'), four = n => String(n).padStart(4, '0');
const dayText = t => { const d = new Date(t); return `${four(d.getUTCFullYear())}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}`; };
const clockText = t => { const s = Math.floor(t / 1000) % 60, ms = t % 1000; return `${two(Math.floor(t / 3600000))}:${two(Math.floor(t / 60000) % 60)}${s || ms ? ':' + two(s) : ''}${ms ? '.' + String(ms).padStart(3, '0').replace(/0+$/, '') : ''}`; };
const inDay = t => ((t % DAY) + DAY) % DAY;
const WRITE = {
  date: t => (Math.abs(t) <= LAST_DAY && new Date(t).getUTCFullYear() >= 1 ? dayText(t) : ''),
  month: n => { n = Math.floor(n); const y = 1970 + Math.floor(n / 12); return y < 1 ? '' : `${four(y)}-${two(n - Math.floor(n / 12) * 12 + 1)}`; },
  week: t => { if (Math.abs(t) > LAST_DAY) return ''; const thu = t - ((new Date(t).getUTCDay() + 6) % 7) * DAY + 3 * DAY, y = new Date(thu).getUTCFullYear(); return y < 1 ? '' : `${four(y)}-W${two(Math.round((thu - 3 * DAY - weekOne(y)) / (7 * DAY)) + 1)}`; },
  time: t => clockText(inDay(Math.round(t))),
  'datetime-local': t => (Math.abs(t) <= LAST_DAY && new Date(t).getUTCFullYear() >= 1 ? dayText(t) + 'T' + clockText(inDay(t)) : ''),
  number: x => String(x), range: x => String(x),
};
const STEP = { date: [1, DAY], month: [1, 1], week: [1, 7 * DAY], time: [60, 1000], 'datetime-local': [60, 1000], number: [1, 1], range: [1, 1] };
const limitOf = (n, k, t = n.type) => { const v = $.attr(n, k); return v === null ? NaN : READ[t](v); };
const minOf = n => { const v = limitOf(n, 'min'); return Number.isNaN(v) && n.type === 'range' ? 0 : v; };
const maxOf = n => { const v = limitOf(n, 'max'); return Number.isNaN(v) && n.type === 'range' ? 100 : v; };
// How far apart a control's values are; null when they may be anything.
const stepOf = n => { const t = n.type, [base, scale] = STEP[t], a = $.attr(n, 'step'); if (a === null) return base * scale; if (lc(a) === 'any') return null; let x = floatOf(a); if (!(x > 0)) x = base; else if (t === 'date' || t === 'month' || t === 'week') x = Math.max(1, Math.round(x)); return x * scale; };
const stepBase = n => { const t = n.type, lo = limitOf(n, 'min'); if (!Number.isNaN(lo)) return lo; const a = $.attr(n, 'value'), v = a === null ? NaN : READ[t](a); if (!Number.isNaN(v)) return v; return t === 'week' ? -259200000 : 0; };
const decimals = x => { const m = /^-?\d*(?:\.(\d+))?(?:e([-+]?\d+))?$/.exec(String(x)); return m ? Math.max(0, (m[1] || '').length - +(m[2] || 0)) : 0; };
// The value k steps along from base.
const atStep = (base, step, k) => { const d = Math.min(20, Math.max(decimals(base), decimals(step))); return +(base + step * k).toFixed(d); };
// The digits of a number, and the power of ten they are multiplied by.
const decimal = v => { const [d, e = 0] = String(v).split('e'), at = d.indexOf('.'); return [BigInt(d.replace('.', '')), +e - (at < 0 ? 0 : d.length - at - 1)]; };
// Counted in decimals, as people write them. Differences a float couldn't show don't matter, as in Chromium.
const misaligned = (v, base, step) => {
  const q = (v - base) / step;
  if (!(Math.abs(q) < 2 ** 53) || Number.isInteger(v) && Number.isInteger(base) && step === 1) return false;
  const all = [v, base, step].map(decimal), low = Math.min(...all.map(x => x[1]));
  const [a, b, s] = all.map(x => x[0] * 10n ** BigInt(x[1] - low));
  const left = (a - b) % s, off = left < 0n ? -left : left, least = s >> 24n;
  return off > least && off < s - least;
};
const sanitize = (n, v, t = n.type) => {
  v = v === null || v === undefined ? '' : str(v);
  switch (t) {
    case 'text': case 'search': case 'tel': case 'password': return v.replace(/[\r\n]/g, '');
    case 'url': return v.replace(/[\r\n]/g, '').replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '');
    case 'email': { const one = s => s.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, ''); return $.attr(n, 'multiple') !== null ? v.split(',').map(one).join(',') : one(v.replace(/[\r\n]/g, '')); }
    case 'number': return Number.isNaN(floatOf(v)) ? '' : v;
    case 'date': case 'month': case 'week': case 'time': return Number.isNaN(READ[t](v)) ? '' : v;
    case 'datetime-local': { const x = READ[t](v); return Number.isNaN(x) ? '' : WRITE[t](x); }
    case 'color': { const c = parseColor(v.trim()); if (!c) return '#000000'; return '#' + c.slice(0, 3).map(x => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, '0')).join(''); }
    case 'range': {
      const lo = minOf(n), hi = maxOf(n), was = floatOf(v);
      let x = Number.isNaN(was) ? (hi < lo ? lo : lo + (hi - lo) / 2) : was;
      if (x > hi) x = hi;
      if (x < lo) x = lo;
      const step = stepOf(n);
      if (step !== null && hi >= lo) {
        const base = stepBase(n);
        if (misaligned(x, base, step)) {
          let k = Math.floor((x - base) / step + 0.5);
          if (atStep(base, step, k) > hi) k--;
          if (atStep(base, step, k) < lo) k++;
          const y = atStep(base, step, k);
          if (y >= lo && y <= hi) x = y;
        }
      }
      return x === was ? v : String(x);
    }
  }
  return v;
};
const noState = (what, t) => fail('InvalidStateError', `Failed to ${what}: This input element does not support ${t}.`);
const stepBy = (n, by, name) => {
  const t = n.type;
  if (!STEP[t]) fail('InvalidStateError', `Failed to execute '${name}' on 'HTMLInputElement': This form element is not steppable.`);
  const step = stepOf(n);
  if (step === null) fail('InvalidStateError', `Failed to execute '${name}' on 'HTMLInputElement': This form element does not have an allowed value step.`);
  const v = steppedTo(n, by, step);
  if (v !== null) setInputValue(n, v);
};
// What a control's value is some steps further, or null if it can't go there.
const steppedTo = (n, by, step = stepOf(n) ?? 1) => {
  const t = n.type, lo = minOf(n), hi = maxOf(n), base = stepBase(n);
  if (lo > hi) return null;
  // is there any value to step to?
  const first = Number.isNaN(lo) ? NaN : atStep(base, step, Math.ceil((lo - base) / step - 1e-9)), last = Number.isNaN(hi) ? NaN : atStep(base, step, Math.floor((hi - base) / step + 1e-9));
  if (first > hi || first > last) return null;
  let x = READ[t](n.value);
  if (Number.isNaN(x)) x = 0;
  const before = x, q = (x - base) / step;
  if (misaligned(x, base, step)) x = atStep(base, step, by < 0 ? Math.floor(q) : Math.ceil(q));
  else x = atStep(base, step, Math.round(q) + by);
  if (x < lo) x = first;
  if (x > hi) x = last;
  if (n.value !== '' && (by < 0 ? x > before : x < before)) return null;
  return WRITE[t](x);
};

// -------------------------------------------------------------- validity
// Checked radio buttons came into a tree: the last of each group stays so.
const oneOfEach = came => {
  const winners = new Map();
  for (const n of came) {
    const name = $.attr(n, 'name');
    if (!name) continue;
    if (!winners.has(name)) winners.set(name, new Map());
    const form = formOf(n);
    // Outside of the document only a form keeps to one of each.
    if (form || $.connected(n)) winners.get(name).set(form, n);
  }
  if (!winners.size) return;
  const root = $.root(came[0]);
  for (const n of [...isRadio(root) ? [root] : [], ...$.query(root, 'input[type="radio" i]:checked', true)]) {
    const to = winners.get($.attr(n, 'name'))?.get(formOf(n));
    if (to && to !== n) $.setState(n, $.state(n) & ~1);
  }
};
const radioGroup = n => {
  const name = $.attr(n, 'name');
  if (!name) return [n];
  // Only formOf follows reference targets.
  if (!K.retargets) return $.radioGroup(n);
  const f = formOf(n), r = $.root(n), all = $.first(r) ? $.query(r, `input[type="radio" i][name="${CSS.escape(name)}"]`, true) : [];
  // A radio button can be the root of a tree itself.
  if (isRadio(r) && $.attr(r, 'name') === name) all.unshift(r);
  return all.filter(x => formOf(x) === f);
};
// The checked ones among them: at most one or two, however large the group is.
const chosenRadios = n => K.retargets ? radioGroup(n).filter(r => $.state(r) & 1) : $.radioGroup(n, true);
const uncheckOthers = n => { for (const r of chosenRadios(n)) if (r !== n) $.setState(r, $.state(r) & ~1); };
// A checked radio button came into another group, which only keeps that one.
K.radioRegrouped = n => { if ($.state(n) & 1 && isRadio(n)) uncheckOthers(n); };
const EMAIL = /^[a-zA-Z0-9.!#$%&'*+\/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;
const FLAWS = ['valueMissing', 'typeMismatch', 'patternMismatch', 'tooLong', 'tooShort', 'rangeUnderflow', 'rangeOverflow', 'stepMismatch', 'badInput', 'customError'];
// Is a control's validity looked at?
const validates = n => {
  if (n[INTERNALS]) return !$.disabled(n) && $.attr(n, 'readonly') === null && !$.closest(n, 'datalist');
  const k = $.name(n), t = n.type;
  if (k === 'input') { if (t === 'hidden' || t === 'button' || t === 'reset') return false; } else if (k === 'button') { if (t !== 'submit') return false; } else if (k !== 'select' && k !== 'textarea') return false;
  if ((k === 'input' || k === 'textarea') && $.attr(n, 'readonly') !== null) return false;
  return !$.disabled(n) && !$.closest(n, 'datalist');
};
const flawsOf = n => {
  const s = {}, k = $.name(n);
  for (const f of FLAWS) s[f] = false;
  s.customError = !!n[VALID];
  if (n[INTERNALS]) { Object.assign(s, n[INTERNALS].flags); return s; }
  if (k !== 'input' && k !== 'select' && k !== 'textarea') return s;
  const t = n.type, on = !$.disabled(n) && (k === 'select' || $.attr(n, 'readonly') === null), v = n.value;
  if (k === 'input' && t === 'number' && v === '' && n[BYUSER]) s.badInput = rawValue(n) !== '';
  if ($.attr(n, 'required') !== null) {
    if (k === 'select') s.valueMissing = !selectedOptions(n).some(o => !(o === placeholderOf(n)));
    else if (k === 'textarea') { if (on) s.valueMissing = v === ''; }
    else if (t === 'checkbox') s.valueMissing = !n.checked;
    else if (t === 'file') { const f = filesOf(n); s.valueMissing = !(f && f.length); }
    else if (TYPED.includes(t)) { if (on) s.valueMissing = v === ''; }
  }
  // Radios with no non-empty name do not participate in group validation.
  if (k === 'input' && t === 'radio' && $.attr(n, 'name')) { const g = radioGroup(n); s.valueMissing = g.some(r => $.attr(r, 'required') !== null) && !g.some(r => r.checked); }
  if (k === 'select' || v === '') return s;
  if (k === 'textarea' || TEXTY.includes(t) || t === 'email') {
    if (n[DIRTY]) { const mx = n.maxLength, mn = n.minLength, l = n[BYUSER] ? v.length : -1; if (l >= 0) { s.tooLong = mx >= 0 && l > mx; s.tooShort = mn >= 0 && l < mn; } }
  }
  if (k === 'textarea') return s;
  const many = t === 'email' && $.attr(n, 'multiple') !== null;
  if (t === 'email') s.typeMismatch = !(many ? v.split(',') : [v]).every(x => EMAIL.test(x));
  if (t === 'url') try { new URL(v); } catch { s.typeMismatch = true; }
  const p = $.attr(n, 'pattern');
  if (p !== null && (TEXTY.includes(t) || t === 'email')) try { new RegExp(p, 'v'); const r = new RegExp(`^(?:${p})$`, 'v'); s.patternMismatch = !(many ? v.split(',') : [v]).every(x => r.test(x)); } catch {}
  if (READ[t]) {
    const x = READ[t](v), lo = limitOf(n, 'min'), hi = limitOf(n, 'max');
    if (!Number.isNaN(x)) {
      if (t === 'time' && lo > hi) { if (x < lo && x > hi) s.rangeUnderflow = s.rangeOverflow = true; }
      else { s.rangeUnderflow = x < lo; s.rangeOverflow = x > hi; }
      const step = stepOf(n);
      if (step !== null && t !== 'range') s.stepMismatch = misaligned(x, stepBase(n), step);
    }
  }
  return s;
};
// The option that only says what to choose from.
const placeholderOf = s => { if (s.multiple || isList(s)) return null; const o = optionsOf(s)[0]; return o && !grouped(o) && o.value === '' ? o : null; };
// A field that needs no value and takes any. Keep any_value_fits in
// ks_web.goose in sync.
const ANY_VALUE = ['text', 'search', 'tel', 'password', 'hidden', 'checkbox', 'submit', 'reset', 'button'];
const anyValueFits = n => !n[VALID] && !n[INTERNALS] && !n[BYUSER] && $.ns(n) === 0 && $.attr(n, 'required') === null &&
  ($.name(n) === 'textarea' || $.name(n) === 'input' && $.attr(n, 'pattern') === null && ANY_VALUE.includes(n.type));
const isValid = n => { if (anyValueFits(n)) return true; const s = flawsOf(n); return !FLAWS.some(f => s[f]); };
// Share constraint results with native selectors without calling page
// JavaScript in the middle of a style pass. User interaction survives
// programmatic edits, but form reset clears it.
const USER_VALIDITY = 1024, CONSTRAINTS = 2048, INVALID_CONTROL = 4096;
const syncControl = (n, interacted = false) => {
  const old = $.state(n);
  const flags = (old | CONSTRAINTS | (interacted ? USER_VALIDITY : 0)) & ~INVALID_CONTROL;
  // Required radio groups are resolved against the live tree by selectors.
  const valid = isRadio(n) ? !n[VALID] : isValid(n);
  const state = valid ? flags : flags | INVALID_CONTROL;
  if (state !== old) $.setState(n, state);
};
K.constraintChanged = syncControl;
// Selectors can tell on their own whether a value is there and in its range, but not
// whether it fits its pattern or type.
K.checkParsed = n => {
  if ($.attr(n, 'value') && !($.state(n) & CONSTRAINTS) && $.ns(n) === 0 && ($.attr(n, 'pattern') !== null || [...DATED, 'number', 'email', 'url'].includes(n.type))) syncControl(n);
};
// What is wrong with the first address that isn't one.
const emailMessage = (v, many) => {
  const s = (many ? v.split(',') : [v]).find(x => !EMAIL.test(x)) || '', at = s.indexOf('@');
  if (!s) return 'Please enter a non-empty email address.';
  if (at < 0) return `Please include an '@' in the email address. '${s}' is missing an '@'.`;
  const name = s.slice(0, at), host = s.slice(at + 1);
  if (!name) return `Please enter a part followed by '@'. '${s}' is incomplete.`;
  if (!host) return `Please enter a part following '@'. '${s}' is incomplete.`;
  const c = /[^a-zA-Z0-9.!#$%&'*+\/=?^_`{|}~-]/u.exec(name), d = /[^a-zA-Z0-9.-]/u.exec(host);
  if (c) return `A part followed by '@' should not contain the symbol '${c[0]}'.`;
  if (d) return `A part following '@' should not contain the symbol '${d[0]}'.`;
  if (/^\.|\.$|\.\./.test(host)) return `'.' is used at a wrong position in '${host}'.`;
  return 'Please enter an email address.';
};
const messageOf = n => {
  if (!validates(n)) return '';
  if (n[INTERNALS]) return n[INTERNALS].message;
  const s = flawsOf(n), k = $.name(n), t = n.type, v = n.value;
  if (s.customError) return n[VALID];
  if (s.badInput) return 'Please enter a number.';
  if (s.valueMissing) return t === 'checkbox' ? 'Please check this box if you want to proceed.' : t === 'radio' ? 'Please select one of these options.' : k === 'select' ? 'Please select an item in the list.' : t === 'file' ? 'Please select a file.' : 'Please fill out this field.';
  if (s.typeMismatch) return t === 'url' ? 'Please enter a URL.' : emailMessage(v, $.attr(n, 'multiple') !== null);
  if (s.patternMismatch) return 'Please match the requested format.';
  if (s.tooLong) return `Please shorten this text to ${n.maxLength} characters or less (you are currently using ${v.length} characters).`;
  if (s.tooShort) return `Please lengthen this text to ${n.minLength} characters or more (you are currently using ${v.length} characters).`;
  if (s.rangeUnderflow) return `Value must be ${t === 'number' || t === 'range' ? 'greater than or equal to' : ''} ${$.attr(n, 'min')}${t === 'number' || t === 'range' ? '' : ' or later'}.`.replace('be  ', 'be ');
  if (s.rangeOverflow) return `Value must be ${t === 'number' || t === 'range' ? 'less than or equal to' : ''} ${$.attr(n, 'max')}${t === 'number' || t === 'range' ? '' : ' or earlier'}.`.replace('be  ', 'be ');
  if (s.stepMismatch) {
    if (t !== 'number') return 'Please enter a valid value.';
    const x = floatOf(v), step = stepOf(n), base = stepBase(n), k = Math.floor((x - base) / step), lo = minOf(n), hi = maxOf(n);
    const near = [atStep(base, step, k), atStep(base, step, k + 1)].filter(y => !(y < lo) && !(y > hi));
    return 'Please enter a valid value.' + (near.length === 2 && near[0] !== near[1] ? ` The two nearest valid values are ${near[0]} and ${near[1]}.` : near.length ? ` The nearest valid value is ${near[0]}.` : '');
  }
  return '';
};
const INTERNALS = $.symbol('element internals'), CONTROL = $.symbol('control');
class ValidityState {
  constructor() { illegal(); }
  get valid() { if (!this || !this[CONTROL]) throw new TypeError('Illegal invocation'); return isValid(this[CONTROL]); }
}
for (const f of FLAWS) Object.defineProperty(ValidityState.prototype, f, { configurable: true, enumerable: true, get() { if (!this || !this[CONTROL]) throw new TypeError('Illegal invocation'); return flawsOf(this[CONTROL])[f]; } });
tag(ValidityState, 'ValidityState');
const validityOf = n => cached(n, 'validity', () => {
  const v = Object.create(ValidityState.prototype);
  hide(v, CONTROL, n);
  return v;
});
// Canceling an invalid event suppresses reporting for that control. It
// still fails validation, and all other controls must get their events.
const checkValid = (n, unhandled) => {
  if (!validates(n) || isValid(n)) return true;
  if (fireSimple(n, 'invalid', false, true) && unhandled) unhandled.push(n);
  return false;
};
const validateControls = (controls, report = false) => {
  const unhandled = report ? [] : null;
  let valid = true;
  for (const c of controls) if (!checkValid(c, unhandled)) valid = false;
  // Listeners may have removed or disabled the first candidate.
  if (unhandled) for (const c of unhandled) {
    const target = c[INTERNALS]?.anchor || c;
    if (delegates(target) ? focusDelegate(target, false) : focusable(target, true)) {
      K.focus(target);
      break;
    }
  }
  return valid;
};
const makeControl = tag => ({
  get form() { checkHtmlTag(this, tag); return formOf(this); },
  get labels() { checkHtmlTag(this, tag); return labelsOf(this); },
  get name() { checkHtmlTag(this, tag); return $.attr(this, 'name') || ''; }, set name(v) { checkHtmlTag(this, tag); this.setAttribute('name', v); },
  get disabled() { checkHtmlTag(this, tag); return $.attr(this, 'disabled') !== null; }, set disabled(v) { checkHtmlTag(this, tag); this.toggleAttribute('disabled', !!v); },
  get willValidate() { checkHtmlTag(this, tag); return validates(this); },
  get validity() { checkHtmlTag(this, tag); return validityOf(this); },
  get validationMessage() { checkHtmlTag(this, tag); return messageOf(this); },
  setCustomValidity(m) { checkHtmlTag(this, tag); need(1, arguments, `'setCustomValidity' on '${this.constructor.name}'`); hide(this, VALID, str(m).replace(/\r\n?/g, '\n')); syncControl(this); },
  checkValidity() { checkHtmlTag(this, tag); return checkValid(this); },
  reportValidity() { checkHtmlTag(this, tag); return validateControls([this], true); },
});

// ------------------------------------------------------- selected text
const rawValue = K.rawValue = n => {
  if ($.name(n) === 'input') {
    const t = n.type, v = t === 'email' || t === 'number' ? $.value(n) : null;
    if (v !== null) return v;
    if (t === 'email') return ($.attr(n, 'value') || '').replace(/[\r\n]/g, '');
  }
  return n.value;
};
// What a number field takes of a text typed between left and right, as Chromium has it.
const numberChars = (left, text, right) => {
  let out = '';
  for (const c of text.normalize('NFKC')) {
    const before = left + out, all = before + right, e = before.search(/e/i);
    if (/[0-9.]/.test(c)) {
      if (!before && /^[-+]/.test(right) || c === '.' && (all.includes('.') || e >= 0)) continue;
    } else if (c === 'e' || c === 'E') {
      if (/e/i.test(all) || right.includes('.')) continue;
    } else if (c === '-' || c === '+') {
      if (/^[-+]/.test(right) || all.replace(/[^-+]/g, '').length > 1) continue;
      if (e >= 0 ? !/e$/i.test(before) : /e/i.test(right) && (before || c === '+')) continue;
    } else continue;
    out += c;
  }
  return out;
};
// The number a number field with this text has as its value, or ''.
const typedNumber = v => { v = v.replace(/^\+(?=[\d.])/, '').replace(/^(-?\d+)\.$/, '$1'); return Number.isNaN(floatOf(v)) ? '' : v; };
// An address with the name of its server as it goes over the wire.
const wireEmail = (v, many) => /[^\0-\x7f]/.test(v) ? (many ? v.split(',') : [v]).map(s => {
  const i = s.lastIndexOf('@'), host = i < 0 ? '' : s.slice(i + 1), a = /[^\0-\x7f]/.test(host) ? toASCII(host) : null;
  return a ? s.slice(0, i + 1) + a : s;
}).join(',') : v;
// Before the user's first change since the last change event: what that compares with.
const userEdits = n => { if (!n[EDITED]) hide(n, FOCUSV, n.value); hide(n, DIRTY, true); hide(n, EDITED, true); hide(n, BYUSER, true); };
const selects = n => $.name(n) === 'textarea' || TEXTY.includes(n.type);
const selRange = n => { if (!selects(n)) return null; const len = n.value.length; let r = n[SELR]; if (!r) r = hide(n, SELR, { start: 0, end: 0, dir: 'none' }); if (r.start > len) r.start = len; if (r.end > len) r.end = len; return r; };
const SELECTING = $.symbol('select event');
const setSelRange = (n, s, e, dir) => {
  const len = rawValue(n).length, was = n[SELR] || { start: 0, end: 0, dir: 'none' };
  e = Math.min(e, len); s = Math.min(s, e);
  if (dir !== 'forward' && dir !== 'backward') dir = 'none';
  hide(n, SELR, { start: s, end: e, dir });
  if (s < e) K.lastSelControl = n;
  else if (K.lastSelControl === n) K.lastSelControl = null;
  $.touch(n);
  if (was.start === s && was.end === e && was.dir === dir) return;
  selectLater(n);
};
const selectLater = n => { if (n[SELECTING]) return; hide(n, SELECTING, true); queueTask(() => { hide(n, SELECTING, false); fireSimple(n, 'select', true); fire(n, new Event('selectionchange', { bubbles: true, composed: true })); }); };
const mustSelect = (n, what) => { if (!selects(n)) fail('InvalidStateError', `Failed to ${what} on '${n.constructor.name}': The input element's type ('${n.type}') does not support selection.`); };
const checkTextReceiver = (el, tag) => {
  checkElementReceiver(el);
  if ($.ns(el) !== 0 || $.name(el) !== tag) throw new TypeError('Illegal invocation');
};
const textEditing = (tag, iface) => ({
  createValueRange(start, end) {
    checkTextReceiver(this, tag);
    need(2, arguments, "'createValueRange' on '" + iface + "'");
    start = toULong(start);
    end = toULong(end);
    if (!selects(this)) fail('NotSupportedError', 'This control does not support value ranges.');
    const len = this.value.length;
    if (start > len || end > len) fail('IndexSizeError', 'The offset exceeds the length of the control value.');
    const range = Object.create(OpaqueRange.prototype);
    const record = {control: this, whole: true, so: start, eo: Math.max(start, end)};
    hide(range, R, record);
    ranges.push(record);
    return range;
  },
  get selectionStart() { checkTextReceiver(this, tag); return selects(this) ? selRange(this).start : null; },
  set selectionStart(v) { checkTextReceiver(this, tag); v = toULong(v); mustSelect(this, "set the 'selectionStart' property"); const r = selRange(this); setSelRange(this, v, Math.max(v, r.end), r.dir); },
  get selectionEnd() { checkTextReceiver(this, tag); return selects(this) ? selRange(this).end : null; },
  set selectionEnd(v) { checkTextReceiver(this, tag); v = toULong(v); mustSelect(this, "set the 'selectionEnd' property"); const r = selRange(this); setSelRange(this, r.start, v, r.dir); },
  get selectionDirection() { checkTextReceiver(this, tag); return selects(this) ? selRange(this).dir : null; },
  set selectionDirection(v) { checkTextReceiver(this, tag); v = str(v); mustSelect(this, "set the 'selectionDirection' property"); const r = selRange(this); setSelRange(this, r.start, r.end, v); },
  setSelectionRange(s, e, dir = 'none') {
    checkTextReceiver(this, tag);
    need(2, arguments, "'setSelectionRange' on '" + iface + "'");
    s = toULong(s); e = toULong(e); dir = str(dir);
    mustSelect(this, "execute 'setSelectionRange'");
    selRange(this);
    setSelRange(this, s, e, dir);
  },
  select() { checkTextReceiver(this, tag); if (!isEditable(this)) return; if ($.connected(this)) K.focus(this, { preventScroll: true }); if (selects(this)) selRange(this); setSelRange(this, 0, rawValue(this).length, 'none'); },
  setRangeText(text, s = undefined, e, mode = 'preserve') {
    checkTextReceiver(this, tag);
    need(1, arguments, "'setRangeText' on '" + iface + "'");
    if (arguments.length === 2) throw new TypeError(`Failed to execute 'setRangeText' on '${iface}': 2 arguments required, but only 1 present.`);
    // Web IDL conversion can change the type, selection or value. Inspect
    // the control only after converting every supplied argument in order.
    text = str(text);
    if (arguments.length >= 3) { s = toULong(s); e = toULong(e); }
    mode = str(mode);
    if (!['select', 'start', 'end', 'preserve'].includes(mode)) throw new TypeError(`Failed to execute 'setRangeText' on '${iface}': The provided value '${mode}' is not a valid enum value of type SelectionMode.`);
    mustSelect(this, "execute 'setRangeText'");
    // Textarea offsets and exposed values use newline-normalized API text.
    if (tag === 'textarea') text = text.replace(/\r\n?/g, '\n');
    const r = { ...selRange(this) };
    if (arguments.length === 1) { s = r.start; e = r.end; }
    if (s > e) fail('IndexSizeError', `Failed to execute 'setRangeText' on '${iface}': The provided start value (${s}) is larger than the provided end value (${e}).`);
    const v = this.value, len = v.length;
    s = Math.min(s, len); e = Math.min(e, len);
    let a = r.start, b = r.end;
    // Input sanitization applies to the whole value (URL edge spaces
    // included). Selection modes use the requested replacement length,
    // then clamp to the resulting value. Live ranges track actual edits.
    const next = v.slice(0, s) + text + v.slice(e);
    const value = tag === 'input' ? sanitize(this, next, inputType($.attr(this, 'type'))) : next;
    $.setValue(this, value); hide(this, DIRTY, true);
    if (K.clearControlUndo) K.clearControlUndo(this);
    // Removing a URL prefix or suffix can expose whitespace that was
    // previously internal. Include the trimmed edge in the deletion.
    const prefix = Math.min(s, value.length);
    const suffix = Math.min(len - e, value.length - prefix);
    editValueRanges(this, prefix, len - suffix, value.length - prefix - suffix);
    syncControl(this);
    const end = s + text.length;
    if (mode === 'select') { a = s; b = end; } else if (mode === 'start') a = b = s; else if (mode === 'end') a = b = end;
    else {
      const by = text.length - (e - s);
      a = a > e ? a + by : a > s ? s : a;
      b = b > e ? b + by : b > s ? end : b;
    }
    setSelRange(this, a, b, mode === 'preserve' ? r.dir : 'none');
  },
});
// A new value, set by script or the form's data: the caret goes to its end.
const setValue = (n, v) => { editValueRanges(n, 0, Infinity, 0); $.setValue(n, v); const r = n[SELR]; hide(n, SELR, { start: v.length, end: v.length, dir: 'none' }); if (r && (r.start !== v.length || r.end !== v.length)) selectLater(n); };
// An input's type has become another.
K.typeChanged = (n, old, now) => {
  const a = inputType(old), b = inputType(now);
  if (a === b) return;
  if (K.clearControlUndo) K.clearControlUndo(n);
  if (ranges.length) {
    for (const r of ranges) if (r.control === n) disconnectValueRange(r);
  }
  const was = valueMode(a), is = valueMode(b);
  if (was === 'value' && is !== 'value') {
    const v = $.value(n), held = v !== null ? v : '';
    if (held !== '' && is !== 'filename') $.setAttr(n, 'value', held);
    $.setValue(n, null);
  }
  else if (is === 'value' && was !== 'value') { $.setValue(n, null); hide(n, DIRTY, false); }
  if (was === 'filename' || is === 'filename') hide(n, FILES, []);
  if (is === 'value') { const v = $.value(n); if (v !== null) { const w = sanitize(n, v, b); if (w !== v) $.setValue(n, w); } }
  if (!TEXTY.includes(a) && TEXTY.includes(b)) hide(n, SELR, { start: 0, end: 0, dir: 'none' });
  if (b === 'radio' && n.checked) n.checked = true;
  if (TEXTY.includes(b) && $.focus() === n && !$.matches(n, ':focus-visible')) $.focus(n, true);
};

K.multipleChanged = n => { const v = $.value(n); if (v !== null && n.type === 'email') $.setValue(n, sanitize(n, v, 'email')); };
K.textareaChildrenChanged = n => {
  if ($.value(n) !== null || !n[SELR]) return;
  const r = n[SELR], l = n.value.length;
  hide(n, SELR, { start: Math.min(r.start, l), end: Math.min(r.end, l), dir: r.dir });
};

// ------------------------------------------------------------- elements
const checkInputReceiver = el => checkTextReceiver(el, 'input');
const setInputValue = (n, v) => {
  v = v === null ? '' : str(v);
  const t = inputType($.attr(n, 'type')), m = valueMode(t);
  if (m === 'filename') { if (v === '') { hide(n, FILES, []); syncControl(n); } else fail('InvalidStateError', "Failed to set the 'value' property on 'HTMLInputElement': This input element accepts a filename, which may only be programmatically set to the empty string."); return; }
  if (m !== 'value') { n.setAttribute('value', v); return; }
  const old = rawValue(n), nv = sanitize(n, v, t);
  hide(n, DIRTY, true); if (n[BYUSER]) hide(n, BYUSER, false);
  if (K.clearControlUndo) K.clearControlUndo(n);
  if (nv !== old) setValue(n, nv); else $.setValue(n, nv);
  syncControl(n);
};
el('HTMLInputElement', 'input', 'accept alt autocomplete formTarget:s:formtarget formNoValidate:b max min step pattern placeholder readOnly:b required:b multiple:b src:u dirName defaultChecked:b:checked capture align useMap:s:usemap alpha:b webkitdirectory:b', {
  get type() { checkInputReceiver(this); return inputType($.attr(this, 'type')); }, set type(v) { checkInputReceiver(this); this.setAttribute('type', v); },
  get value() {
    checkInputReceiver(this);
    const t = this.type, m = valueMode(t);
    if (m === 'filename') { const f = filesOf(this); return f && f.length ? 'C:\\fakepath\\' + f[0][FILE_META].name : ''; }
    if (m === 'on') { const v = $.attr(this, 'value'); return v === null ? 'on' : v; }
    if (m === 'default') return $.attr(this, 'value') || '';
    const v = $.value(this);
    if (v !== null) {
      if (t === 'number') return this[BYUSER] ? typedNumber(v) : v;
      if (t !== 'email') return v;
      const s = sanitize(this, v, t);
      return this[BYUSER] ? wireEmail(s, $.attr(this, 'multiple') !== null) : s;
    }
    const s = sanitize(this, $.attr(this, 'value') || '', t);
    return t === 'email' ? wireEmail(s, $.attr(this, 'multiple') !== null) : s;
  },
  set value(v) { checkInputReceiver(this); setInputValue(this, v); },
  get defaultValue() { checkInputReceiver(this); return $.attr(this, 'value') || ''; }, set defaultValue(v) { checkInputReceiver(this); this.setAttribute('value', v); },
  get checked() { checkInputReceiver(this); return !!($.state(this) & 1); },
  set checked(v) { checkInputReceiver(this); if (!v && this.checked && this.type === 'radio') forgetRadios(this); let s = $.state(this) | 2; s = v ? s | 1 : s & ~1; $.setState(this, s); if (v && this.type === 'radio') uncheckOthers(this); syncControl(this); },
  get indeterminate() { checkInputReceiver(this); return !!($.state(this) & 32); }, set indeterminate(v) { checkInputReceiver(this); const s = $.state(this); $.setState(this, v ? s | 32 : s & ~32); },
  get valueAsNumber() { checkInputReceiver(this); const t = this.type; return READ[t] ? READ[t](this.value) : NaN; },
  set valueAsNumber(v) { checkInputReceiver(this); const t = this.type; v = +v; if (v === Infinity || v === -Infinity) throw new TypeError("Failed to set the 'valueAsNumber' property on 'HTMLInputElement': The value provided is infinite."); if (!READ[t]) noState("set the 'valueAsNumber' property on 'HTMLInputElement'", 'Number values'); setInputValue(this, Number.isNaN(v) ? '' : WRITE[t](v)); },
  get valueAsDate() { checkInputReceiver(this); const t = this.type; if (!DATED.includes(t) || t === 'datetime-local') return null; const x = READ[t](this.value); if (Number.isNaN(x)) return null; return new Date(t === 'month' ? utc(1970 + Math.floor(x / 12), x - Math.floor(x / 12) * 12 + 1, 1) : x); },
  set valueAsDate(v) {
    checkInputReceiver(this);
    const t = this.type;
    if (v !== null && v !== undefined && Object.prototype.toString.call(v) !== '[object Date]') throw new TypeError("Failed to set the 'valueAsDate' property on 'HTMLInputElement': The provided value is not a Date.");
    if (!DATED.includes(t) || t === 'datetime-local') noState("set the 'valueAsDate' property on 'HTMLInputElement'", 'Date values');
    const x = v === null || v === undefined ? NaN : Date.prototype.getTime.call(v);
    if (Number.isNaN(x)) { setInputValue(this, ''); return; }
    const d = new Date(x);
    setInputValue(this, t === 'month' ? WRITE.month((d.getUTCFullYear() - 1970) * 12 + d.getUTCMonth()) : WRITE[t](x));
  },
  get files() {
    checkInputReceiver(this);
    if (this.type !== 'file') return null;
    const f = this[FILES] || hide(this, FILES, []);
    if (isFileList(f)) return f;
    const w = peerRealm(this), k = w && keeperOf(w);
    return (k && k.fileList ? k.fileList : fileList)(f);
  },
  set files(v) {
    checkInputReceiver(this);
    if (v !== null && v !== undefined && !isFileList(v)) throw new TypeError("Failed to set the 'files' property on 'HTMLInputElement': Failed to convert value to 'FileList'.");
    if (this.type !== 'file' || v === null || v === undefined) return;
    hide(this, FILES, v);
    syncControl(this);
  },
  get list() { checkInputReceiver(this); const t = this.type; if (['hidden', 'password', 'checkbox', 'radio', 'file', 'submit', 'image', 'reset', 'button'].includes(t)) return null; const id = $.attr(this, 'list'), d = id ? $.byId($.root(this), id) : null; return resolveRefTarget(d, isDatalistEl); },
  get width() { checkInputReceiver(this); return this.type === 'image' ? imgBoxDim(this, true) : 0; }, set width(v) { checkInputReceiver(this); v = toULong(v); this.setAttribute('width', v > 2147483647 ? 0 : v); },
  get height() { checkInputReceiver(this); return this.type === 'image' ? imgBoxDim(this, false) : 0; }, set height(v) { checkInputReceiver(this); v = toULong(v); this.setAttribute('height', v > 2147483647 ? 0 : v); },
  get willValidate() { checkInputReceiver(this); return validates(this); },
  stepUp(n = 1) { checkInputReceiver(this); stepBy(this, toLong(n), 'stepUp'); }, stepDown(n = 1) { checkInputReceiver(this); stepBy(this, -toLong(n), 'stepDown'); }, showPicker() { checkInputReceiver(this); const t = this.type; checkPicker(this, t !== 'file' && t !== 'color', $.attr(this, 'readonly') !== null && WITH_READONLY.has(t)); if (t === 'file') $.fileChooser(this, $.attr(this, 'multiple') !== null); },
});
// A list of files; the same one while the files are.
// FileList instances can cross same-origin frames, so brand them with a
// shared private symbol holding the immutable backing list like Blob and File.
const FILE_LIST = $.symbol('file list');
const isFileList = v => v !== null && typeof v === 'object' && !$.isProxy(v) && _hasOwn.call(v, FILE_LIST);
const filesOf = n => { const f = n[FILES]; return !f ? null : isFileList(f) ? f[FILE_LIST] : f; };
const fileList = f => {
  if (isFileList(f)) return f;
  if (f[ELEMENT]) return f[ELEMENT];
  const items = [];
  const l = Object.create(FileList.prototype);
  for (let i = 0; i < f.length; i++) {
    items.push(f[i]);
    _defProp(l, i, { value: f[i], writable: false, enumerable: true, configurable: false });
  }
  hide(l, FILE_LIST, items);
  Reflect.defineProperty(f, ELEMENT, { value: l, configurable: true });
  return l;
};
K.fileList = fileList;
class FileList {
  constructor() { illegal(); }
  get length() { if (!isFileList(this)) throw new TypeError('Illegal invocation'); return this[FILE_LIST].length; }
  item(i) {
    if (!isFileList(this)) throw new TypeError('Illegal invocation');
    need(1, arguments, "'item' on 'FileList'");
    const items = this[FILE_LIST], idx = toULong(i);
    return idx < items.length ? items[idx] : null;
  }
}
hide(FileList.prototype, Symbol.iterator, Array.prototype[Symbol.iterator]);
tag(FileList, 'FileList');
// What a control may be filled in with, as the page put it, or '' where that says nothing.
const FILL_KINDS = new Set('name honorific-prefix given-name additional-name family-name honorific-suffix nickname username new-password current-password one-time-code organization-title organization street-address address-line1 address-line2 address-line3 address-level4 address-level3 address-level2 address-level1 country country-name postal-code cc-name cc-given-name cc-additional-name cc-family-name cc-number cc-exp cc-exp-month cc-exp-year cc-csc cc-type transaction-currency transaction-amount language bday bday-day bday-month bday-year sex url photo'.split(' '));
const FILL_CONTACT = new Set('tel tel-country-code tel-national tel-area-code tel-local tel-local-prefix tel-local-suffix tel-extension email impp'.split(' '));
const fillText = n => {
  const words = lc($.attr(n, 'autocomplete') || '').split(/[\t\n\f\r ]+/).filter(Boolean), out = [];
  if (!words.length) return '';
  if (words[words.length - 1] === 'webauthn') { out.unshift(words.pop()); if (!words.length) return 'webauthn'; }
  const field = words.pop();
  if (field === 'on' || field === 'off') return words.length || out.length || $.name(n) === 'input' && n.type === 'hidden' ? '' : field;
  const contact = FILL_CONTACT.has(field);
  if (!contact && !FILL_KINDS.has(field)) return '';
  out.unshift(field);
  if (contact && /^(home|work|mobile|fax|pager)$/.test(words[words.length - 1])) out.unshift(words.pop());
  if (/^(shipping|billing)$/.test(words[words.length - 1])) out.unshift(words.pop());
  if (/^section-/.test(words[words.length - 1])) out.unshift(words.pop());
  return words.length ? '' : out.join(' ');
};
enumAttr(G.HTMLInputElement, 'colorSpace', 'colorspace', ['limited-srgb', 'display-p3'], 'limited-srgb');
enumAttr(G.HTMLInputElement, 'popoverTargetAction', 'popovertargetaction', ['toggle', 'show', 'hide'], 'toggle');
for (const [a, b] of [['maxLength', 'minLength'], ['minLength', 'maxLength']]) { countAttr(G.HTMLInputElement, a, b); }
sizeAttr(G.HTMLInputElement, 'input', 'size', 20);
el('HTMLTextAreaElement', 'textarea', 'placeholder readOnly:b required:b autocomplete wrap dirName', {
  get type() { checkHtmlTag(this, 'textarea'); return 'textarea'; },
  get value() { checkHtmlTag(this, 'textarea'); const v = $.value(this); if (v !== null) return v; const f = $.first(this); return !f ? '' : (!$.next(f) && $.kind(f) === 3 ? $.data(f) : this.defaultValue).replace(/\r\n?/g, '\n'); },
  set value(v) { checkHtmlTag(this, 'textarea'); v = v === null ? '' : str(v).replace(/\r\n?/g, '\n'); const old = this.value; hide(this, DIRTY, true); if (this[BYUSER]) hide(this, BYUSER, false); if (K.clearControlUndo) K.clearControlUndo(this); if (v !== old) setValue(this, v); else $.setValue(this, v); syncControl(this); },
  get defaultValue() { checkHtmlTag(this, 'textarea'); let s = ''; for (const c of $.kids(this, false)) if ($.kind(c) === 3 || $.kind(c) === 4) s += $.data(c); return s; },
  set defaultValue(v) { checkHtmlTag(this, 'textarea'); const was = this.value; this.textContent = v; if ($.value(this) === null && this.value !== was && this[SELR]) { const r = this[SELR], l = this.value.length; hide(this, SELR, { start: Math.min(r.start, l), end: Math.min(r.end, l), dir: r.dir }); } },
  get textLength() { checkHtmlTag(this, 'textarea'); return this.value.length; },
});
for (const [a, b] of [['maxLength', 'minLength'], ['minLength', 'maxLength']]) countAttr(G.HTMLTextAreaElement, a, b);
sizeAttr(G.HTMLTextAreaElement, 'textarea', 'rows', 2);
sizeAttr(G.HTMLTextAreaElement, 'textarea', 'cols', 20);
el('HTMLButtonElement', 'button', 'value formTarget:s:formtarget formNoValidate:b');
enumAttr(G.HTMLButtonElement, 'type', 'type', ['submit', 'reset', 'button'], 'submit');
Object.defineProperty(G.HTMLButtonElement.prototype, 'type', { get() { const t = lc($.attr(this, 'type') || ''); if (t === 'button' || t === 'reset' || t === 'submit') return t; const p = $.parent(this); if (p && $.kind(p) === 1 && $.ns(p) === 0 && $.name(p) === 'select') return 'button'; return $.attr(this, 'command') !== null || $.attr(this, 'commandfor') !== null ? 'button' : 'submit'; } });
const COMMANDS = ['toggle-popover', 'show-popover', 'hide-popover', 'close', 'request-close', 'show-modal'];
Object.defineProperty(G.HTMLButtonElement.prototype, 'command', { configurable: true, enumerable: true, get() { const v = $.attr(this, 'command') || '', l = lc(v); return v.startsWith('--') ? v : COMMANDS.includes(l) ? l : ''; }, set(v) { this.setAttribute('command', v); } });
enumAttr(G.HTMLButtonElement, 'popoverTargetAction', 'popovertargetaction', ['toggle', 'show', 'hide'], 'toggle');
for (const c of ['HTMLInputElement', 'HTMLButtonElement']) {
  Object.defineProperty(G[c].prototype, 'formAction', { configurable: true, enumerable: true, get() { const v = $.attr(this, 'formaction'); return v === null || v === '' ? docOf(this).URL : resolved(v) ?? v; }, set(v) { this.setAttribute('formaction', v); } });
  enumAttr(G[c], 'formMethod', 'formmethod', ['get', 'post', 'dialog'], '', 'get');
  enumAttr(G[c], 'formEnctype', 'formenctype', ['application/x-www-form-urlencoded', 'multipart/form-data', 'text/plain'], '', 'application/x-www-form-urlencoded');
}

// --------------------------------------------------------- select, option
// The select an option belongs to. One inside another option, a rule, a
// datalist or a group within a group belongs to none.
const selectOf = o => $.selectOf(o);
const grouped = o => { for (let p = $.parent(o); p && $.name(p) !== 'select'; p = $.parent(p)) if ($.name(p) === 'optgroup') return true; return false; };
const optionText = n => { let s = ''; for (const c of $.kids(n, false)) { if ($.kind(c) === 3 || $.kind(c) === 4) s += $.data(c); else if ($.kind(c) === 1 && !($.name(c) === 'script' && ($.ns(c) === 0 || $.ns(c) === 1))) s += optionText(c); } return s; };
el('HTMLOptionElement', 'option', 'disabled:b', {
  get value() { checkHtmlTag(this, 'option'); const v = $.attr(this, 'value', true); return v !== null ? v : this.text; }, set value(v) { checkHtmlTag(this, 'option'); this.setAttribute('value', v); },
  get text() { checkHtmlTag(this, 'option'); return optionText(this).replace(/[ \t\n\f\r]+/g, ' ').replace(/^ | $/g, ''); }, set text(v) { checkHtmlTag(this, 'option'); this.textContent = v; },
  get label() { checkHtmlTag(this, 'option'); const l = $.attr(this, 'label', true); return l !== null ? l : this.text; }, set label(v) { checkHtmlTag(this, 'option'); this.setAttribute('label', v); },
  get selected() { checkHtmlTag(this, 'option'); const s = selectOf(this); return s && !s.multiple ? choiceNow(s) === this : !!($.state(this) & 4); },
  set selected(v) { checkHtmlTag(this, 'option'); v = !!v; const s = selectOf(this); if (this.selected === v) { if (v || !s) $.setState(this, $.state(this) | (v ? 12 : 8)); return; } if (v && s && !s.multiple) $.choose(s, this, true); const st = $.state(this); $.setState(this, v ? st | 12 : st & ~4 | 8); if (s) { unclear(s); if (!v && !s.multiple && choiceNow(s) === this) $.setState(this, (st | 4) & ~8); syncControl(s); choiceChanged(s); } },
  get defaultSelected() { checkHtmlTag(this, 'option'); return $.attr(this, 'selected') !== null; }, set defaultSelected(v) { checkHtmlTag(this, 'option'); this.toggleAttribute('selected', !!v); },
  get index() { checkHtmlTag(this, 'option'); const s = selectOf(this); return s ? optionsOf(s).indexOf(this) : 0; }, get form() { checkHtmlTag(this, 'option'); const s = selectOf(this); return s ? s.form : null; },
});
el('HTMLOptGroupElement', 'optgroup', 'label disabled:b');
const selectedOptions = s => {
  if (s.multiple) return optionsOf(s).filter(o => $.state(o) & 4);
  const o = choiceNow(s);
  return o ? [o] : [];
};
// The one option selected in a select that takes one, or null.
// Asked of every option in turn, it is looked for once.
const lastNow = { select: null, version: -1, none: false, option: null };
const choiceNow = s => {
  if (s.multiple) return null;
  const version = $.version(), none = isList(s) || !!($.state(s) & CLEARED);
  if (lastNow.select !== s || lastNow.version !== version || lastNow.none !== none) {
    lastNow.option = $.choice(s, false, none);
    lastNow.select = s;
    lastNow.version = version;
    lastNow.none = none;
  }
  return lastNow.option;
};
// On a select: a script took the choice away, so nothing is shown.
const CLEARED = 4;
const unclear = s => { const st = $.state(s); if (st & CLEARED) $.setState(s, st & ~CLEARED); };
// An option that was selected for want of another stays so when it moves.
const keepChoice = o => { const s = !($.state(o) & 4) && selectOf(o); if (s && !s.multiple && choiceNow(s) === o) $.setState(o, $.state(o) | 4); };
// Before an attribute changes that says what can be selected for want of
// another: what is selected now stays.
const holdChoice = (n, attr) => {
  if (attr !== 'disabled' && attr !== 'size') return;
  const t = $.name(n);
  if (attr === 'size' ? t !== 'select' : t !== 'option' && t !== 'optgroup') return;
  const s = t === 'select' ? n : selectOf(n);
  if (!s || s.multiple || $.ns(s) !== 0) return;
  const o = choiceNow(s);
  if (o) { if (!($.state(o) & 4)) $.setState(o, $.state(o) | 4); }
};
// Options came or went. What came last and says that it is selected wins.
K.optionsChanged = (parent, added) => {
  const s = $.name(parent) === 'select' ? parent : selectOf(parent);
  if (!s || $.ns(s) !== 0) return;
  unclear(s);
  if (added && !s.multiple) {
    let won = null;
    for (const c of added) if ($.kind(c) === 1) for (const o of [c, ...($.first(c) ? $.query(c, 'option', true) : [])])
      if ($.name(o) === 'option' && $.state(o) & 4 && selectOf(o) === s) won = o;
    if (won) onlySelected(s, won);
  }
  if ($.attr(s, 'required') !== null) syncControl(s);
  if (!added) queueChoice(s);
};
const onlySelected = (s, o) => $.choose(s, o, false);
K.optionMarked = o => { const s = selectOf(o); if (s) { unclear(s); if ($.state(o) & 4 && !s.multiple) onlySelected(s, o); choiceChanged(s); } };
K.optionEnabled = o => { const s = selectOf(o); if (s) { unclear(s); choiceChanged(s); } };
// It takes several from now on. Of the options that are marked only the last one was selected.
K.selectWidened = s => { const o = $.choice(s, false, true); if (o) onlySelected(s, o); };
K.selectChanged = (s, was) => { if (was && !s.multiple) { const o = optionsOf(s).find(x => $.state(x) & 4); if (o) onlySelected(s, o); } if (isList(s)) closeSelect(s, false); if (was) showChoice(s); else if (!s.multiple) { unclear(s); choiceChanged(s); } };
// ---------------------------------------------------------- selectedcontent
// Every <selectedcontent> of a select holds a copy of what is in the selected
// option. It is made when the choice changes, not when the option does.
const shownChoice = new WeakMap(), choiceQueue = new Set(); // select => the option last copied, and when
const choices = { made: 0 };
const lastChoice = s => shownChoice.get(s)?.option || null;
const NOT_COPIED = 'script,frame,iframe,embed,object';
const dropUncopied = root => {
  for (const n of $.query(root, NOT_COPIED, true)) if ($.parent(n)) $.remove(n);
  if (K.shadows) for (const n of $.query(root, '*', true)) { const s = $.shadow(n, false); if (s) dropUncopied(s); }
};
const showChoice = s => {
  const list = $.contents(s);
  if (!list) return;
  choiceQueue.delete(s);
  const o = choiceNow(s);
  shownChoice.set(s, { option: o, at: ++choices.made });
  for (const c of list) {
    if (!$.contains(s, c)) continue;
    const copy = $.create(11);
    if (o) for (const k of $.kids(o, false)) rawInsert(copy, cloneNode(k, true, docOf(c)), null);
    dropUncopied(copy);
    replaceAll(c, $.first(copy) ? copy : null);
  }
};
const choiceChanged = s => { if ($.contents() && (choiceQueue.has(s) || lastChoice(s) !== choiceNow(s))) showChoice(s); };
const queueChoice = (s, force) => {
  if (!$.contents() || choiceQueue.has(s) || !force && lastChoice(s) === choiceNow(s)) return;
  choiceQueue.add(s);
  queueMicrotask(() => { if (choiceQueue.delete(s) && !s.multiple) showChoice(s); });
};
const contentOwner = c => { for (let p = $.parent(c); p; p = $.parent(p)) if ($.name(p) === 'select' && $.ns(p) === 0) { const l = $.contents(p); return l && l.includes(c) ? p : null; } return null; };
// Can an option that is new in a select, or complete now, have changed the choice?
const choiceKept = (s, n) => {
  const last = lastChoice(s);
  if (!last || choiceQueue.has(s) || $.state(n) & 4 || selectOf(last) !== s || s.multiple) return false;
  return !!($.state(last) & 4) || !($.state(s) & CLEARED) && $.choice(s, true, false) === last;
};
// `since`: how many copies had been made when what `n` is part of went in.
K.choiceInserted = (n, moving, since, list) => {
  const content = $.name(n) === 'selectedcontent', s = content ? contentOwner(n) : selectOf(n);
  if (!s) return;
  if (moving) queueChoice(s, content && !list.some(r => $.contains(r, s)));
  else if (content) { if (!s.multiple && !(shownChoice.get(s)?.at > since)) showChoice(s); }
  else if (!choiceKept(s, n)) choiceChanged(s);
};
// What a string was parsed into can have choices to show already.
K.showChoices = root => { if ($.contents()) for (const s of $.query(root, 'select', true)) if ($.contents(s)?.length) showChoice(s); };
// The parser starts an option, and comes back once all of it is there.
K.choiceParsed = n => {
  if ($.name(n) === 'selectedcontent') { K.choiceInserted(n, false, choices.made); return; }
  const s = selectOf(n);
  if (!s || lastChoice(s) !== n && choiceKept(s, n)) return;
  if ($.first(n) && (s.multiple || choiceNow(s) === n)) showChoice(s);
  else choiceChanged(s);
};
el('HTMLSelectedContentElement', 'selectedcontent', '');
const WITH_READONLY = new Set(['text', 'search', 'url', 'tel', 'email', 'password', 'date', 'month', 'week', 'time', 'datetime-local', 'number']);
// The pickers of inputs aren't shown, but a page can tell when it may ask for
// one, and a client hears of a file picker.
const checkPicker = (n, sameOrigin, readonly) => {
  const no = (name, why) => fail(name, `Failed to execute 'showPicker' on '${n.constructor.name}': ${why}`);
  if ($.disabled(n) || readonly) no('InvalidStateError', 'The control is not mutable.');
  if (sameOrigin) for (let w = K; w.inFrame; w = w.frameParent)
    if (!w.frameParent || w.frameParent.originHere() !== K.originHere()) no('SecurityError', 'It was called from a cross-origin frame.');
  if (!G.navigator.userActivation.isActive) no('NotAllowedError', 'It needs a user gesture.');
  K.consumeActivation();
};
const optionsOf = s => $.options(s);
const setOptionCount = (s, n) => { const o = optionsOf(s); n = toULong(n); for (let i = o.length - 1; i >= n; i--) removeNode(o[i]); if (n > o.length && n <= 100000) { const all = $.create(11); for (let i = o.length; i < n; i++) $.insert(all, htmlIn(s, 'option'), null); insertNode(s, all, null); } };
const setOption = (s, i, v) => { const o = optionsOf(s); if (v === null || v === undefined) { if (o[i]) removeNode(o[i]); return; } if (!(v instanceof G.HTMLOptionElement)) throw new TypeError("Failed to set an indexed property on 'HTMLOptionsCollection': parameter 2 is not of type 'HTMLOptionElement'."); if (i < o.length) replaceNode($.parent(o[i]), v, o[i]); else { setOptionCount(s, i); insertNode(s, v, null); } };
const addOption = (s, o, before) => {
  if (!(o instanceof G.HTMLOptionElement || o instanceof G.HTMLOptGroupElement)) throw new TypeError("Failed to execute 'add' on 'HTMLSelectElement': The provided value is not of type '(HTMLOptionElement or HTMLOptGroupElement)'.");
  if ($.contains(o, s)) hierarchy('The new child element contains the parent.');
  if ($.isNode(before)) { if (!$.contains(s, before) || before === s) fail('NotFoundError', 'The node before which the new node is to be inserted is not a child of this node.'); if (before === o) return; insertNode($.parent(before), o, before); return; }
  const ref = before === null || before === undefined ? null : optionsOf(s)[toLong(before)] || null;
  insertNode(ref ? $.parent(ref) : s, o, ref);
};
class HTMLOptionsCollection extends HTMLCollection {
  get length() { return itemsOf(this).length; }
  set length(n) { setOptionCount(this[ELEMENT], n); }
  add(o, before = null) { need(1, arguments, "'add' on 'HTMLOptionsCollection'"); addOption(this[ELEMENT], o, before); }
  remove(i) { need(1, arguments, "'remove' on 'HTMLOptionsCollection'"); const o = itemsOf(this)[toLong(i)]; if (o) removeNode(o); }
  get selectedIndex() { return this[ELEMENT].selectedIndex; }
  set selectedIndex(v) { this[ELEMENT].selectedIndex = v; }
}
tag(HTMLOptionsCollection, 'HTMLOptionsCollection');
const pickOption = (s, o) => { $.choose(s, o || null, true); $.setState(s, o ? $.state(s) & ~CLEARED : $.state(s) | CLEARED); syncControl(s); showChoice(s); };
el('HTMLSelectElement', 'select', 'multiple:b required:b autocomplete', {
  get type() { checkHtmlTag(this, 'select'); return this.multiple ? 'select-multiple' : 'select-one'; },
  get options() { checkHtmlTag(this, 'select'); return cached(this, 'options', () => { const s = this, items = () => optionsOf(s); const l = liveList(HTMLOptionsCollection.prototype, items, { get: k => byName(items(), k), all: () => namesIn(items()), set: (i, v) => { setOption(s, +i, v); return true; } }); Reflect.defineProperty(l, ELEMENT, { value: s, configurable: true }); return l; }); },
  get length() { checkHtmlTag(this, 'select'); return optionsOf(this).length; }, set length(n) { checkHtmlTag(this, 'select'); setOptionCount(this, n); },
  get selectedOptions() { checkHtmlTag(this, 'select'); return liveOf(this, 'selectedOptions', () => selectedOptions(this)); },
  get selectedIndex() { checkHtmlTag(this, 'select'); const s = selectedOptions(this)[0]; return s ? optionsOf(this).indexOf(s) : -1; },
  set selectedIndex(i) { checkHtmlTag(this, 'select'); pickOption(this, optionsOf(this)[toLong(i)]); },
  get value() { checkHtmlTag(this, 'select'); const s = selectedOptions(this)[0]; return s ? s.value : ''; },
  set value(v) { checkHtmlTag(this, 'select'); v = str(v); pickOption(this, optionsOf(this).find(x => x.value === v)); },
  showPicker() { checkHtmlTag(this, 'select'); checkPicker(this, true, false); if (!seenBox(this)) fail('NotSupportedError', "Failed to execute 'showPicker' on 'HTMLSelectElement': The element is not rendered."); openSelect(this); },
  add(o, before = null) { checkHtmlTag(this, 'select'); need(1, arguments, "'add' on 'HTMLSelectElement'"); addOption(this, o, before); }, remove(i = undefined) { checkHtmlTag(this, 'select'); if (!arguments.length) removeNode(this); else { const o = optionsOf(this)[toLong(i)]; if (o) removeNode(o); } }, item(i) { checkHtmlTag(this, 'select'); need(1, arguments, "'item' on 'HTMLSelectElement'"); return this.options[toULong(i)] || null; }, namedItem(n) { checkHtmlTag(this, 'select'); need(1, arguments, "'namedItem' on 'HTMLSelectElement'"); return this.options.namedItem(n); },
  [Symbol.iterator]() { checkHtmlTag(this, 'select'); return this.options[Symbol.iterator](); },
});
sizeAttr(G.HTMLSelectElement, 'select', 'size', 0);

for (const c of ['HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement']) Object.defineProperty(G[c].prototype, 'autocomplete', { configurable: true, enumerable: true, get() { checkElementReceiver(this); return fillText(this); }, set(v) { this.setAttribute('autocomplete', v); } });

// ---------------------------------------------------------------- others
const listedIn = n => $.query(n, 'button,fieldset,input,object,output,select,textarea' + (watchCustom() ? ',*' : ''), true).filter(c => isListed(c));
const isListed = c => $.ns(c) === 0 && (['button', 'fieldset', 'input', 'object', 'output', 'select', 'textarea'].includes($.name(c)) || !!(watchCustom() && c[UP]?.formAssociated));
el('HTMLFieldSetElement', 'fieldset', '', { get elements() { checkHtmlTag(this, 'fieldset'); return liveOf(this, 'elements', () => listedIn(this)); }, get type() { checkHtmlTag(this, 'fieldset'); return 'fieldset'; } });
el('HTMLLegendElement', 'legend', 'align', { get form() { checkHtmlTag(this, 'legend'); const p = $.parent(this); return p && $.kind(p) === 1 && $.name(p) === 'fieldset' ? formOf(p) : null; } });
const OUTV = $.symbol('default output');
el('HTMLOutputElement', 'output', '', {
  get type() { checkHtmlTag(this, 'output'); return 'output'; }, get value() { checkHtmlTag(this, 'output'); return $.text(this); }, set value(v) { checkHtmlTag(this, 'output'); v = str(v); if (this[OUTV] === undefined || this[OUTV] === null) hide(this, OUTV, $.text(this)); this.textContent = v; },
  get defaultValue() { checkHtmlTag(this, 'output'); const d = this[OUTV]; return d !== undefined && d !== null ? d : $.text(this); }, set defaultValue(v) { checkHtmlTag(this, 'output'); v = str(v); if (this[OUTV] !== undefined && this[OUTV] !== null) hide(this, OUTV, v); else this.textContent = v; },
});
tokens(G.HTMLOutputElement, 'htmlFor', 'for');
el('HTMLLabelElement', 'label', 'htmlFor:s:for', { get control() { checkHtmlTag(this, 'label'); return labelControl(this); }, get form() { checkHtmlTag(this, 'label'); const c = this.control; return c && (formAssociated(c) || isListed(c)) ? formOf(c) : null; } });
const numberAttr = (n, k, other) => { const m = /^[\t\n\f\r ]*([-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?)/i.exec($.attr(n, k) || ''); return m && Number.isFinite(+m[1]) ? +m[1] : other; };
const putNumber = (n, k, v, C) => { v = +v; if (!Number.isFinite(v)) throw new TypeError(`Failed to set the '${k}' property on '${C}': The provided double value is non-finite.`); n.setAttribute(k, v); };
const meter = { get min() { return numberAttr(this, 'min', 0); }, get max() { return Math.max(this.min, numberAttr(this, 'max', 1)); }, get value() { return Math.min(this.max, Math.max(this.min, numberAttr(this, 'value', 0))); }, get low() { return Math.min(this.max, Math.max(this.min, numberAttr(this, 'low', this.min))); }, get high() { return Math.min(this.max, Math.max(this.low, numberAttr(this, 'high', this.max))); }, get optimum() { return Math.min(this.max, Math.max(this.min, numberAttr(this, 'optimum', (this.min + this.max) / 2))); } };
for (const [k, d] of Object.entries(Object.getOwnPropertyDescriptors(meter))) Object.defineProperty(meter, k, { ...d, set(v) { putNumber(this, k, v, 'HTMLMeterElement'); } });
Object.defineProperty(meter, 'labels', { configurable: true, enumerable: true, get() { return labelsOf(this); } });
el('HTMLMeterElement', 'meter', '', meter);
el('HTMLProgressElement', 'progress', '', {
  get value() { const v = numberAttr(this, 'value', 0); return Math.min(Math.max(0, v), this.max); }, set value(v) { putNumber(this, 'value', v, 'HTMLProgressElement'); },
  get max() { const m = numberAttr(this, 'max', 1); return m > 0 ? m : 1; }, set max(v) { if (+v > 0 || !Number.isFinite(+v)) putNumber(this, 'max', v, 'HTMLProgressElement'); },
  get position() { return $.attr(this, 'value') === null ? -1 : this.value / this.max; },
  get labels() { return labelsOf(this); },
});
el('HTMLDataListElement', 'datalist', '', { get options() { checkHtmlTag(this, 'datalist'); return liveOf(this, 'options', () => $.query(this, 'option', true).filter(o => $.ns(o) === 0)); } });
for (const [c, t] of [['HTMLInputElement', 'input'], ['HTMLTextAreaElement', 'textarea'], ['HTMLSelectElement', 'select'], ['HTMLButtonElement', 'button'], ['HTMLFieldSetElement', 'fieldset'], ['HTMLOutputElement', 'output'], ['HTMLObjectElement', 'object']]) {
  const ctl = makeControl(t);
  for (const [k, d] of Object.entries(Object.getOwnPropertyDescriptors(ctl))) {
    if (k === 'labels' && (c === 'HTMLFieldSetElement' || c === 'HTMLObjectElement')) continue;
    if (k === 'disabled' && (c === 'HTMLOutputElement' || c === 'HTMLObjectElement')) continue;
    if (!Object.hasOwn(G[c].prototype, k)) mixMember(G[c], k, d);
  }
}
mixin(G.HTMLInputElement, textEditing('input', 'HTMLInputElement'));
mixin(G.HTMLTextAreaElement, textEditing('textarea', 'HTMLTextAreaElement'));

const formControls = f => controlsOf(f).all;
const isImageInput = c => $.name(c) === 'input' && inputType($.attr(c, 'type')) === 'image';
const addTo = (lists, k, c) => { const l = lists.get(k); if (l) l.push(c); else lists.set(k, [c]); };
const byNames = list => {
  const names = new Map();
  for (const c of list) {
    const id = $.attr(c, 'id'), name = $.attr(c, 'name');
    if (id !== null) addTo(names, id, c);
    if (name !== null && name !== id) addTo(names, name, c);
  }
  return names;
};
const byForms = list => { const forms = new Map(); for (const c of list) addTo(forms, formOf(c), c); return forms; };
// A form's controls, in tree order, kept until the tree or an attribute that says
// which they are changes: all of them, those in its elements, and these by id and name.
const formLists = f => cached($.root(f), 'form controls', () => ({ seen: -1 }));
const controlsOf = (f, kept = formLists(f), version = $.formVersion()) => {
  if (kept.seen !== version) {
    kept.lists = byForms(listedIn($.root(f))); kept.images = null; kept.forms = new Map(); kept.seen = version;
  }
  let own = kept.forms.get(f);
  if (!own) {
    const all = kept.lists.get(f) || [];
    kept.forms.set(f, own = { all, shown: all.filter(c => !isImageInput(c)), names: null, images: null });
  }
  return own;
};
const shownControls = f => controlsOf(f).shown;
const controlsNamed = (f, k, kept, version) => { const own = controlsOf(f, kept, version); return (own.names ||= byNames(own.shown)).get(k) || []; };
// Images only count when no control has the name.
const imagesNamed = (f, k) => {
  const own = controlsOf(f);
  if (!own.images) {
    const kept = formLists(f);
    kept.images ||= byForms($.query($.root(f), 'img', true).filter(c => $.ns(c) === 0));
    own.images = byNames(kept.images.get(f) || []);
  }
  return own.images.get(k) || [];
};
// Building those lists takes long, so the first few lookups after a change go
// through the page once instead. True for more than one, null for none, and
// undefined when only the lists can tell.
const QUICK_LOOKUPS = 8;
const soleNamed = (f, k, images, kept, version) => {
  if (kept.asked !== version) { kept.asked = version; kept.lookups = 0; }
  if (kept.lookups++ >= QUICK_LOOKUPS) return undefined;
  const found = $.formNamed(f, k, images);
  return found === null ? undefined : found || null;
};
class RadioNodeList extends NodeList {
  get value() { for (const c of itemsOf(this)) if (c.type === 'radio' && c.checked) return c.value; return ''; }
  set value(v) { v = str(v); for (const c of itemsOf(this)) if (c.type === 'radio' && c.value === v) { c.checked = true; return; } }
}
tag(RadioNodeList, 'RadioNodeList');
const radioList = (f, k) => cached(f, 'radio ' + k, () => liveList(RadioNodeList.prototype, () => controlsNamed(f, k)));
class HTMLFormControlsCollection extends HTMLCollection { namedItem(n) { need(1, arguments, "'namedItem' on 'HTMLFormControlsCollection'"); return this[NAMES].get(str(n)); } }
tag(HTMLFormControlsCollection, 'HTMLFormControlsCollection');
const resetControl = c => {
  const n = $.name(c);
  if (n === 'input' || n === 'textarea') {
    const old = $.value(c);
    editValueRanges(c, 0, Infinity, 0);
    $.setValue(c, null);
    hide(c, DIRTY, false);
    hide(c, EDITED, false);
    hide(c, BYUSER, false);
    if (K.clearControlUndo) K.clearControlUndo(c);
    // Resetting to the same value preserves the range and its direction.
    if (old !== null && c[SELR]) {
      const restored = rawValue(c);
      if (restored !== old) {
        hide(c, SELR, { start: restored.length, end: restored.length, dir: 'none' });
        if (K.lastSelControl === c) K.lastSelControl = null;
      }
    }
    if (n === 'input') {
      hide(c, FILES, []);
      $.setState(c, $.attr(c, 'checked') !== null ? 1 : 0);
    }
  }
  else if (n === 'select') { unclear(c); let won = null; for (const o of optionsOf(c)) { const on = $.attr(o, 'selected') !== null; if (on) won = o; $.setState(o, on ? 4 : 0); } if (won && !c.multiple) onlySelected(c, won); showChoice(c); }
  else if (n === 'output') { const d = c[OUTV]; if (d !== undefined && d !== null) { hide(c, OUTV, null); c.textContent = d; } }
  if (n === 'input' && c.type === 'radio' && c.checked) c.checked = true, $.setState(c, 1);
  if (n === 'input' || n === 'textarea' || n === 'select') {
    $.setState(c, $.state(c) & ~USER_VALIDITY);
    syncControl(c);
  }
};
// What people left in the controls comes back with the history entry. Controls
// are told apart by their form, name and type, then by their order.
const keptControls = () => {
  const forms = new Map([[null, '']]), list = [];
  for (const c of $.query(document, 'input,textarea,select', true) || []) {
    const type = c.type, form = formOf(c);
    if (type === 'password' || type === 'hidden' || type === 'file' || type === 'submit' || type === 'image' || type === 'button' || type === 'reset') continue;
    if ([c, form].some(n => n && lc($.attr(n, 'autocomplete') || '').trim() === 'off')) continue;
    if (!forms.has(form)) forms.set(form, `${($.attr(form, 'action') || '').split('?')[0]} ${formControls(form).map(x => $.attr(x, 'name')).filter(Boolean).slice(0, 2)}`);
    list.push([c, JSON.stringify([forms.get(form), $.attr(c, 'name') || '', type])]);
  }
  return list;
};
const MOST_KEPT = 1 << 18; // characters
K.controlsToKeep = () => {
  if (!$.query(document, 'input,textarea,select', false)) return undefined;
  const all = [];
  let size = 0;
  for (const [c, key] of keptControls()) {
    const kind = $.name(c), ticks = kind === 'input' && (c.type === 'checkbox' || c.type === 'radio');
    const v = kind === 'select' ? selectedOptions(c).map(o => o.value) : ticks ? c.checked : c[DIRTY] ? rawValue(c) : null;
    size += key.length + (typeof v === 'string' ? v.length : 8 * (v?.length || 1));
    if (size > MOST_KEPT) break;
    all.push([key, v]);
  }
  return all.length ? all : undefined;
};
K.restoreControls = kept => {
  const by = new Map();
  for (const [key, v] of kept) { if (!by.has(key)) by.set(key, []); by.get(key).push(v); }
  for (const [c, key] of keptControls()) {
    const l = by.get(key);
    if (!l || !l.length || !$.connected(c)) continue;
    const v = l.shift();
    if (v === null) continue;
    if ($.name(c) === 'select') {
      const was = selectedOptions(c).map(o => o.value);
      if (was.length === v.length && was.every((x, i) => x === v[i])) continue;
      const found = optionsOf(c).filter(o => v.includes(o.value));
      if (c.multiple) { for (const o of optionsOf(c)) o.selected = found.includes(o); }
      else if (found.length || !v.length) pickOption(c, found[0]);
      else resetControl(c);
    } else if (typeof v === 'boolean') { if (c.checked !== v) c.checked = v; }
    else if (v !== rawValue(c)) c.value = v;
  }
};
const RESETTING = $.symbol('resetting');
const resetForm = (form, activation) => {
  if (form[RESETTING]) return;
  const custom = [];
  hide(form, RESETTING, true);
  try {
    if (!fireSimple(form, 'reset', true, true)) return;
    for (const control of formControls(form)) {
      if (control[UP]?.formAssociated) {
        if (control[UP].formResetCallback) custom.push(control);
      } else resetControl(control);
    }
  } finally { hide(form, RESETTING, false); }
  if (!custom.length) return;
  const react = () => {
    const batch = [];
    for (const control of custom) ceQueue(batch, control, 'formResetCallback');
    ceFlush(batch);
  };
  if (activation) queueMicrotask(react);
  else react();
};
el('HTMLFormElement', 'form', 'name target acceptCharset:s:accept-charset noValidate:b rel', {
  get elements() {
    checkHtmlTag(this, 'form');
    return cached(this, 'elements', () => {
      const items = () => shownControls(this);
      return liveList(HTMLFormControlsCollection.prototype, items, { get: k => { if (k === '') return null; const kept = formLists(this), version = $.formVersion(), one = kept.seen === version ? undefined : soleNamed(this, k, false, kept, version); if (one !== undefined) return one === true ? radioList(this, k) : one; const l = controlsNamed(this, k, kept, version); return l.length > 1 ? radioList(this, k) : l[0] || null; }, all: () => namesIn(items()) });
    });
  },
  get length() { checkHtmlTag(this, 'form'); return this.elements.length; },
  get action() { checkHtmlTag(this, 'form'); const v = $.attr(this, 'action'), url = docOf(this).URL; if (!v) return url === 'about:blank' && docOf(this) !== document ? '' : url; return resolved(v, this) ?? v; }, set action(v) { checkHtmlTag(this, 'form'); this.setAttribute('action', v); },
  submit() { checkHtmlTag(this, 'form'); K.submitForm(this, null); },
  requestSubmit(b = undefined) {
    checkHtmlTag(this, 'form');
    if (b !== undefined && b !== null) {
      if (!$.isNode(b) || !(b instanceof HTMLElement)) throw new TypeError("Failed to execute 'requestSubmit' on 'HTMLFormElement': parameter 1 is not of type 'HTMLElement'.");
      if (!isSubmitButton(b)) throw new TypeError("Failed to execute 'requestSubmit' on 'HTMLFormElement': The specified element is not a submit button.");
      if (formOf(b) !== this) fail('NotFoundError', "Failed to execute 'requestSubmit' on 'HTMLFormElement': The specified element is not owned by this form element.");
    }
    K.requestSubmit(this, b || null);
  },
  reset() { checkHtmlTag(this, 'form'); resetForm(this, false); },
  checkValidity() { checkHtmlTag(this, 'form'); return validateControls(formControls(this)); },
  reportValidity() { checkHtmlTag(this, 'form'); return validateControls(formControls(this), true); },
  [Symbol.iterator]() { checkHtmlTag(this, 'form'); return this.elements[Symbol.iterator](); },
});
enumAttr(G.HTMLFormElement, 'method', 'method', ['get', 'post', 'dialog'], 'get');
enumAttr(G.HTMLFormElement, 'enctype', 'enctype', ['application/x-www-form-urlencoded', 'multipart/form-data', 'text/plain'], 'application/x-www-form-urlencoded');
enumAttr(G.HTMLFormElement, 'encoding', 'enctype', ['application/x-www-form-urlencoded', 'multipart/form-data', 'text/plain'], 'application/x-www-form-urlencoded');
enumAttr(G.HTMLFormElement, 'autocomplete', 'autocomplete', ['on', 'off'], 'on');
tokens(G.HTMLFormElement, 'relList', 'rel', ['noreferrer', 'noopener', 'opener']);

// -------------------------------------------- parts that are properties
const PAST = $.symbol('past names');
const IN_DOCUMENT = ['embed', 'form', 'iframe', 'img', 'object'];
const documentNamed = (d, k) => $.query(d, IN_DOCUMENT.join(), true).filter(e => {
  if ($.ns(e) !== 0) return false;
  const t = $.name(e), name = $.attr(e, 'name'), id = $.attr(e, 'id');
  return name === k || (id === k && (t === 'object' || (t === 'img' && !!name)));
});
// What a form, select or document has as its property k.
K.named = (n, k) => {
  if ($.kind(n) === 9) {
    const l = documentNamed(n, k);
    if (!l.length) return undefined;
    if (l.length > 1) return cached(n, 'named ' + k, () => collection(() => documentNamed(n, k)));
    return $.name(l[0]) === 'iframe' ? K.frameWindow(l[0]) : l[0];
  }
  const i = indexKey(k);
  if ($.name(n) === 'select') return i >= 0 ? optionsOf(n)[i] : undefined;
  if (i >= 0) return shownControls(n)[i];
  const kept = formLists(n), version = $.formVersion(), one = kept.seen === version ? undefined : soleNamed(n, k, true, kept, version);
  let l;
  if (one === undefined) { l = controlsNamed(n, k, kept, version); if (!l.length) l = imagesNamed(n, k); }
  else if (one === true) return radioList(n, k);
  else l = one ? [one] : [];
  const past = n[PAST] || hide(n, PAST, new Map());
  if (!l.length) { const c = past.get(k); if (c && formOf(c) === n) return c; past.delete(k); return undefined; }
  if (l.length > 1) return radioList(n, k);
  past.set(k, l[0]);
  return l[0];
};
K.namedSet = (n, k, v) => setOption(n, +k, v);
K.namedKeys = (n, shown) => {
  if ($.kind(n) === 9) return shown ? [] : namesIn($.query(n, IN_DOCUMENT.join(), true)).filter(k => documentNamed(n, k).length);
  if ($.name(n) === 'select') return optionsOf(n).map((_, i) => String(i));
  const all = shownControls(n), out = all.map((_, i) => String(i));
  return shown ? out : out.concat(namesIn(all));
};
