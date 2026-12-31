// XSLT 1.0 in-memory processor (strictly no external resource loading).
const XSL_NS = 'http://www.w3.org/1999/XSL/Transform';
const XSLT_STATE = $.symbol('xslt processor');
const XSLT_REALM = $.symbol('xslt realm');
const XSL_WS = /^[ \t\r\n]*$/;
const XSL_MAX_DEPTH = 256;
const XSL_MAX_STEPS = 200000;
const XSL_MAX_NODES = 50000;
const XSL_MAX_CHARS = 8 * 1024 * 1024;

const XSLT1_FUNCTIONS = new Set([
  'boolean', 'ceiling', 'concat', 'contains', 'count', 'current', 'document',
  'element-available', 'false', 'floor', 'format-number', 'function-available',
  'generate-id', 'id', 'key', 'lang', 'last', 'local-name', 'name',
  'namespace-uri', 'normalize-space', 'not', 'number', 'position', 'round',
  'starts-with', 'string', 'string-length', 'substring', 'substring-after',
  'substring-before', 'sum', 'system-property', 'translate', 'true',
  'unparsed-entity-uri',
]);

const XSL_INSTRUCTIONS = new Set([
  'apply-imports', 'apply-templates', 'attribute', 'call-template', 'choose',
  'comment', 'copy', 'copy-of', 'element', 'fallback', 'for-each', 'if',
  'message', 'number', 'processing-instruction', 'text', 'value-of', 'variable',
]);

const xslAbort = msg => { const e = new Error(msg); e.xslAbort = true; throw e; };

const xslIsNCName = s => !!s && !s.includes(':') && XMLNAME.test(s);

const xslStepGuard = xslt => {
  if (xslt && ++xslt.steps > XSL_MAX_STEPS) xslAbort('XSLT step limit exceeded');
};

const xslChargeChars = (xslt, n) => {
  if (!xslt || n <= 0) return;
  xslt.chars += n;
  if (xslt.chars > XSL_MAX_CHARS) xslAbort('XSLT text limit exceeded');
};

const xslParamSet = (params, ns, name, value) => {
  let bucket = params.get(ns);
  if (!bucket) { bucket = new Map(); params.set(ns, bucket); }
  bucket.set(name, value);
};
const xslParamHas = (params, ns, name) => !!params.get(ns)?.has(name);
const xslParamGet = (params, ns, name) => {
  const bucket = params.get(ns);
  return bucket && bucket.has(name) ? bucket.get(name) : null;
};
const xslParamDelete = (params, ns, name) => {
  const bucket = params.get(ns);
  if (!bucket) return;
  bucket.delete(name);
  if (!bucket.size) params.delete(ns);
};

const xslScope = (el, base) => {
  const scope = new Map(base);
  for (const a of attrsOf(el)) {
    if (a.ns === XMLNS || (a.ns === null && (a.name === 'xmlns' || a.name.startsWith('xmlns:')))) {
      if (a.name === 'xmlns') scope.set('', a.value || null);
      else if (a.name.startsWith('xmlns:')) {
        const p = a.name.slice(6);
        if (p && p !== 'xml' && p !== 'xmlns') scope.set(p, a.value || null);
      }
    }
  }
  const elNs = nsOf($.ns(el));
  if (el.prefix && elNs && !scope.has(el.prefix)) scope.set(el.prefix, elNs);
  else if (!el.prefix && elNs && !scope.has('')) scope.set('', elNs);
  return scope;
};

const xslLookup = scope => p => (scope.has(p) ? scope.get(p) : null);

const xslResolveQName = (qname, scope, useDefault = false) => {
  if (!qname) return null;
  const colon = qname.indexOf(':');
  if (colon < 0) {
    if (!xslIsNCName(qname)) return null;
    const ns = useDefault ? (scope.get('') || '') : '';
    return { prefix: '', local: qname, ns, key: ns + '\0' + qname };
  }
  if (colon === 0 || colon === qname.length - 1 || qname.includes(':', colon + 1)) return null;
  const prefix = qname.slice(0, colon), local = qname.slice(colon + 1);
  if (!xslIsNCName(prefix) || !xslIsNCName(local)) return null;
  const ns = scope.get(prefix);
  if (!ns) return null;
  return { prefix, local, ns, key: ns + '\0' + local };
};

const xslResolveMode = (modeAttr, scope) => {
  if (modeAttr === null) return null;
  const trimmed = modeAttr.trim();
  if (!trimmed) xslAbort('Invalid mode QName');
  const q = xslResolveQName(trimmed, scope, false);
  if (!q) xslAbort('Invalid mode QName');
  return q.key;
};

const xslParseAvt = raw => {
  const parts = [];
  let i = 0, buf = '';
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === '{') {
      if (raw[i + 1] === '{') { buf += '{'; i += 2; continue; }
      if (buf) { parts.push({ lit: buf }); buf = ''; }
      i++;
      const start = i;
      let quote = '';
      while (i < raw.length) {
        const c = raw[i];
        if (quote) { if (c === quote) quote = ''; }
        else if (c === '"' || c === "'") quote = c;
        else if (c === '}') break;
        i++;
      }
      if (i >= raw.length) return null;
      parts.push({ expr: raw.slice(start, i), code: null });
      i++;
    } else if (ch === '}') {
      if (raw[i + 1] === '}') { buf += '}'; i += 2; continue; }
      return null;
    } else {
      buf += ch;
      i++;
    }
  }
  if (buf || !parts.length) parts.push({ lit: buf });
  return parts;
};

const xslSplitUnion = raw => {
  const alts = [];
  let start = 0, depthP = 0, depthB = 0, quote = '';
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === '(') depthP++;
    else if (c === ')') depthP--;
    else if (c === '[') depthB++;
    else if (c === ']') depthB--;
    else if (c === '|' && depthP === 0 && depthB === 0) {
      alts.push(raw.slice(start, i).trim());
      start = i + 1;
    }
  }
  alts.push(raw.slice(start).trim());
  return alts;
};

const xslFormatNumber = (num, pat, dfName, c) => {
  const sheet = c.xslt.sheet;
  const key = dfName ? (xslResolveQName(dfName, c.scope, false)?.key ?? '\0') : '\0';
  const df = sheet.decimalFormats.get(key) || sheet.decimalFormats.get('\0');
  const decSep = df.dec, grpSep = df.grp, minus = df.minus, pct = df.pct, perm = df.perm;
  const zero = df.zero, digit = df.digit, patSep = df.sep;
  if (Number.isNaN(num)) return df.nan;
  const sub = pat.split(patSep);
  const neg = num < 0 || Object.is(num, -0);
  const chosen = neg && sub.length > 1 ? sub[1] : sub[0];
  const explicitNeg = neg && sub.length > 1;
  if (!Number.isFinite(num)) return (neg ? minus : '') + df.inf;
  const isSpecial = ch => ch === zero || ch === digit || ch === decSep || ch === grpSep;
  let i = 0;
  while (i < chosen.length && !isSpecial(chosen[i])) i++;
  const prefix = chosen.slice(0, i);
  let j = chosen.length;
  while (j > i && !isSpecial(chosen[j - 1])) j--;
  const suffix = chosen.slice(j);
  const body = chosen.slice(i, j);
  let val = Math.abs(num);
  if (prefix.includes(pct) || suffix.includes(pct)) val *= 100;
  else if (prefix.includes(perm) || suffix.includes(perm)) val *= 1000;
  const dIdx = body.indexOf(decSep);
  const intPat = dIdx < 0 ? body : body.slice(0, dIdx);
  const fracPat = dIdx < 0 ? '' : body.slice(dIdx + 1);
  let minInt = 0, grpSize = 0;
  const lastGrp = intPat.lastIndexOf(grpSep);
  if (lastGrp >= 0) {
    for (let k = lastGrp + 1; k < intPat.length; k++) if (intPat[k] === zero || intPat[k] === digit) grpSize++;
  }
  for (const ch of intPat) if (ch === zero) minInt++;
  let minFrac = 0, maxFrac = 0;
  for (const ch of fracPat) {
    if (ch === zero) { minFrac++; maxFrac++; }
    else if (ch === digit) maxFrac++;
  }
  const fixed = val.toFixed(Math.min(maxFrac, 20));
  let [intStr, fracStr = ''] = fixed.split('.');
  if (intStr === '0' && minInt === 0 && (fracStr.replace(/0+$/, '') !== '' || minFrac > 0)) intStr = '';
  if (minInt > XSL_MAX_CHARS) xslAbort('XSLT text limit exceeded');
  if (intStr.length < minInt) intStr = '0'.repeat(minInt - intStr.length) + intStr;
  if (grpSize > 0 && intStr.length > grpSize) {
    let grouped = '', cnt = 0;
    for (let k = intStr.length - 1; k >= 0; k--) {
      if (cnt && cnt % grpSize === 0) {
        grouped = grpSep + grouped;
        if (grouped.length > XSL_MAX_CHARS) xslAbort('XSLT text limit exceeded');
      }
      grouped = intStr[k] + grouped;
      cnt++;
    }
    intStr = grouped;
  }
  while (fracStr.length > minFrac && fracStr.endsWith('0')) fracStr = fracStr.slice(0, -1);
  if (zero !== '0') {
    const zCode = zero.codePointAt(0);
    const remap = s => s.replace(/[0-9]/g, ch => String.fromCodePoint(zCode + ch.charCodeAt(0) - 48));
    intStr = remap(intStr);
    fracStr = remap(fracStr);
  }
  const outNum = fracStr ? intStr + decSep + fracStr : intStr;
  const formatted = (neg && !explicitNeg ? minus : '') + prefix + outNum + suffix;
  xslChargeChars(c.xslt, formatted.length);
  return formatted;
};

const xslNodeId = (c, n) => {
  const map = c.xslt.ids;
  let id = map.get(n);
  if (!id) { id = 'id' + (++c.xslt.idSeq); map.set(n, id); }
  return id;
};

const xslSystemProperty = (c, qn) => {
  const q = xslResolveQName(qn.trim(), c.scope, false);
  if (!q || q.ns !== XSL_NS) return '';
  if (q.local === 'version') return 1;
  if (q.local === 'vendor') return 'Goose Surf';
  if (q.local === 'vendor-url') return '';
  return '';
};

const xslKeyLookup = (c, name, val) => {
  const q = xslResolveQName(name.trim(), c.scope, false);
  if (!q) return [];
  const xslt = c.xslt;
  const defs = xslt.sheet.keys.get(q.key);
  if (!defs || !defs.length) return [];
  const root = xpRoot(c.n)[0];
  if (!root) return [];
  let docMap = xslt.keyCache.get(root);
  if (!docMap) { docMap = new Map(); xslt.keyCache.set(root, docMap); }
  let idx = docMap.get(q.key);
  if (!idx) {
    let active = xslt.buildingKeys.get(root);
    if (!active) { active = new Set(); xslt.buildingKeys.set(root, active); }
    if (active.has(q.key)) xslAbort('Cyclic xsl:key reference');
    active.add(q.key);
    idx = new Map();
    const visit = n => {
      xslStepGuard(xslt);
      if (xpTree(n) && $.kind(n) === 10) return;
      for (const def of defs) {
        if (xslMatchAny(def.pats, n, xslt)) {
          const uv = xslEvalExpr(def.useExpr, def.scope, xslt, n, 1, 1, n, xslt.globalVars);
          const add = k => { let list = idx.get(k); if (!list) { list = []; idx.set(k, list); } list.push(n); };
          if (Array.isArray(uv)) { for (const u of uv) add(xpText(u)); }
          else add(xpStr(uv));
        }
      }
      if (xpTree(n)) {
        if ($.kind(n) === 1) {
          for (const a of xpAxis(n, 'attribute')) {
            xslStepGuard(xslt);
            for (const def of defs) {
              if (xslMatchAny(def.pats, a, xslt)) {
                const uv = xslEvalExpr(def.useExpr, def.scope, xslt, a, 1, 1, a, xslt.globalVars);
                const add = k => { let list = idx.get(k); if (!list) { list = []; idx.set(k, list); } list.push(a); };
                if (Array.isArray(uv)) { for (const u of uv) add(xpText(u)); }
                else add(xpStr(uv));
              }
            }
          }
        }
        for (const ch of $.kids(n, false)) visit(ch);
      }
    };
    try {
      visit(root);
    } finally {
      active.delete(q.key);
    }
    docMap.set(q.key, idx);
  }
  if (Array.isArray(val)) {
    const out = [];
    for (const v of val) { const hit = idx.get(xpText(v)); if (hit) out.push(...hit); }
    return xpSort(out);
  }
  const hit = idx.get(xpStr(val));
  return hit ? xpSort(hit) : [];
};

const XSLT_FNS = Object.assign(Object.create(null), {
  concat: [2, Infinity, (c, ...a) => {
    let total = 0;
    const parts = a.map(x => {
      const s = xpStr(x);
      total += s.length;
      if (total > XSL_MAX_CHARS) xslAbort('XSLT text limit exceeded');
      return s;
    });
    xslChargeChars(c.xslt, total);
    return parts.join('');
  }],
  current: [0, 0, c => [c.current || c.n]],
  // #95: Strictly no external network or filesystem loads from XSLT.
  document: [1, 2, () => []],
  'element-available': [1, 1, (c, a) => {
    const q = xslResolveQName(xpStr(a).trim(), c.scope, false);
    return !!q && q.ns === XSL_NS && XSL_INSTRUCTIONS.has(q.local);
  }],
  'format-number': [2, 3, (c, num, pat, df) => xslFormatNumber(xpNum(num), xpStr(pat), df !== undefined ? xpStr(df) : null, c)],
  'function-available': [1, 1, (c, a) => {
    const s = xpStr(a).trim();
    if (!s) return false;
    const colon = s.indexOf(':');
    if (colon >= 0) return false;
    return XSLT1_FUNCTIONS.has(s);
  }],
  'generate-id': [0, 1, (c, a) => { const n = xpFirst(c, a); return n ? xslNodeId(c, n) : ''; }],
  key: [2, 2, (c, name, val) => xslKeyLookup(c, xpStr(name), val)],
  'system-property': [1, 1, (c, a) => xslSystemProperty(c, xpStr(a))],
  'unparsed-entity-uri': [1, 1, () => ''],
});

const xslEvalExpr = (holder, scope, xslt, n, pos, size, current, vars) => {
  xslStepGuard(xslt);
  if (!holder.code) holder.code = xpParse(holder.raw, xslLookup(scope), XSLT_FNS);
  return xpEval(holder.code, { n, pos, size, current, vars, scope, xslt, getVar: xslt.getTopVar });
};

const xslEvalAvt = (parts, scope, xslt, n, pos, size, current, vars) => {
  if (!parts) xslAbort('Invalid attribute value template');
  xslStepGuard(xslt);
  let out = '';
  for (const p of parts) {
    if (_hasOwn.call(p, 'lit')) out += p.lit;
    else {
      if (!p.code) p.code = xpParse(p.expr, xslLookup(scope), XSLT_FNS);
      out += xpStr(xpEval(p.code, { n, pos, size, current, vars, scope, xslt, getVar: xslt.getTopVar }));
    }
    if (out.length > XSL_MAX_CHARS) xslAbort('XSLT text limit exceeded');
  }
  return out;
};

const xslParsePatternAlt = (alt, scope) => {
  if (!alt) return null;
  if (alt === '/') return { rootOnly: true, priority: -0.5 };
  const lookup = xslLookup(scope);
  const uri = p => { const u = lookup(p); if (u === null || u === undefined) return null; return u; };
  // Use raw character scanning for predicates so exact XPath text is preserved.
  const steps = [];
  let anchor = '', idKey = null;
  let pos = 0;
  const skipWs = () => { while (pos < alt.length && /[ \t\r\n]/.test(alt[pos])) pos++; };
  const parsePredStrings = () => {
    const out = [];
    skipWs();
    while (alt[pos] === '[') {
      pos++;
      const pStart = pos;
      let depth = 1, q = '';
      while (pos < alt.length && depth > 0) {
        const ch = alt[pos];
        if (q) { if (ch === q) q = ''; }
        else if (ch === '"' || ch === "'") q = ch;
        else if (ch === '[') depth++;
        else if (ch === ']') depth--;
        if (depth > 0) pos++;
      }
      if (depth !== 0) return null;
      out.push({ raw: alt.slice(pStart, pos), code: null });
      pos++;
      skipWs();
    }
    return out;
  };
  const parseStep = () => {
    skipWs();
    let axis = 'child';
    if (alt[pos] === '@') { axis = 'attribute'; pos++; skipWs(); }
    else {
      const mAxis = /^(child|attribute)[ \t\r\n]*::/.exec(alt.slice(pos));
      if (mAxis) { axis = mAxis[1]; pos += mAxis[0].length; skipWs(); }
    }
    let step;
    if (alt[pos] === '*') {
      pos++;
      step = { axis, kind: null, any: true, ns: null, preds: [] };
    } else {
      const mKind = /^(node|text|comment|processing-instruction)[ \t\r\n]*\(/.exec(alt.slice(pos));
      if (mKind) {
        const kind = mKind[1];
        pos += mKind[0].length;
        skipWs();
        let target;
        if (kind === 'processing-instruction' && (alt[pos] === '"' || alt[pos] === "'")) {
          const q = alt[pos++];
          const tStart = pos;
          while (pos < alt.length && alt[pos] !== q) pos++;
          if (pos >= alt.length) return null;
          target = alt.slice(tStart, pos);
          pos++;
          skipWs();
        }
        if (alt[pos] !== ')') return null;
        pos++;
        step = { axis, kind, target, preds: [] };
      } else {
        XP_TOKEN.lastIndex = pos;
        const tok = XP_TOKEN.exec(alt);
        if (!tok || !tok[4]) return null;
        pos = XP_TOKEN.lastIndex;
        const prefix = tok[5] ? tok[4] : '', local = tok[5] || tok[4];
        const ns = prefix ? uri(prefix) : null;
        if (prefix && ns === null) return null;
        step = { axis, kind: null, any: local === '*', local, low: lc(local), ns, preds: [] };
      }
    }
    const preds = parsePredStrings();
    if (!preds) return null;
    step.preds = preds;
    return step;
  };

  skipWs();
  if (alt.startsWith('//', pos)) { anchor = '//'; pos += 2; }
  else if (alt[pos] === '/') { anchor = '/'; pos++; }
  else {
    const mFn = /^(id|key)[ \t\r\n]*\(/.exec(alt.slice(pos));
    if (mFn) {
      const fnStart = pos;
      pos += mFn[0].length;
      let depth = 1, q = '';
      while (pos < alt.length && depth > 0) {
        const ch = alt[pos];
        if (q) { if (ch === q) q = ''; }
        else if (ch === '"' || ch === "'") q = ch;
        else if (ch === '(') depth++;
        else if (ch === ')') depth--;
        pos++;
      }
      if (depth !== 0) return null;
      idKey = { raw: alt.slice(fnStart, pos), code: null };
      skipWs();
      if (pos < alt.length) {
        if (alt.startsWith('//', pos)) { steps.push({ sep: '//', step: null }); pos += 2; }
        else if (alt[pos] === '/') { steps.push({ sep: '/', step: null }); pos++; }
        else return null;
      }
    }
  }
  if (!idKey || steps.length) {
    let sep = steps.length ? steps.pop().sep : '';
    for (;;) {
      const st = parseStep();
      if (!st) return null;
      steps.push({ sep, step: st });
      skipWs();
      if (pos >= alt.length) break;
      if (alt.startsWith('//', pos)) { sep = '//'; pos += 2; }
      else if (alt[pos] === '/') { sep = '/'; pos++; }
      else return null;
    }
  }
  let priority = 0.5;
  if (!idKey && !anchor && steps.length === 1 && !steps[0].step.preds.length) {
    const s = steps[0].step;
    if (s.kind) priority = s.kind === 'processing-instruction' && s.target !== undefined ? 0 : -0.5;
    else if (s.any) priority = s.ns === null ? -0.5 : -0.25;
    else priority = 0;
  }
  return { rootOnly: false, anchor, idKey, steps, scope, priority };
};

const xslStepFits = (n, s) => {
  if (s.kind) {
    const tree = xpTree(n);
    if (s.axis === 'attribute') return !tree && s.kind === 'node';
    if (!tree) return false;
    const k = $.kind(n);
    if (s.kind === 'node') return k !== 9 && k !== 11 && k !== 10;
    return s.kind === 'text' ? k === 3 || k === 4 : s.kind === 'comment' ? k === 8 : k === 7 && (s.target === undefined || n.target === s.target);
  }
  return xpFits(n, s);
};

const xslStepMatches = (n, s, scope, xslt) => {
  xslStepGuard(xslt);
  if (!xslStepFits(n, s)) return false;
  if (!s.preds.length) return true;
  const parent = xpUp(n);
  let list = parent ? xpAxis(parent, s.axis).filter(y => xslStepFits(y, s)) : [n];
  for (const pred of s.preds) {
    if (!pred.code) pred.code = xpParse(pred.raw, xslLookup(scope), XSLT_FNS);
    const size = list.length;
    list = list.filter((cand, idx) => {
      xslStepGuard(xslt);
      const v = xpEval(pred.code, { n: cand, pos: idx + 1, size, current: cand, vars: xslt.globalVars, scope, xslt, getVar: xslt.getTopVar });
      return typeof v === 'number' ? v === idx + 1 : xpBool(v);
    });
    if (!list.includes(n)) return false;
  }
  return true;
};

const xslMatchPattern = (pat, n, xslt) => {
  if (pat.rootOnly) return xpTree(n) && ($.kind(n) === 9 || $.kind(n) === 11);
  if (pat.idKey && !pat.steps.length) {
    const set = xpSet(xslEvalExpr(pat.idKey, pat.scope, xslt, n, 1, 1, n, xslt.globalVars));
    return set.includes(n);
  }
  const matchFrom = (idx, cur) => {
    if (!cur) return false;
    const { sep, step } = pat.steps[idx];
    if (!xslStepMatches(cur, step, pat.scope, xslt)) return false;
    if (idx === 0) {
      if (pat.idKey) {
        const set = xpSet(xslEvalExpr(pat.idKey, pat.scope, xslt, cur, 1, 1, cur, xslt.globalVars));
        if (sep === '/') return set.includes(xpUp(cur));
        for (let a = xpUp(cur); a; a = xpUp(a)) if (set.includes(a)) return true;
        return false;
      }
      if (pat.anchor === '/') {
        const p = xpUp(cur);
        return !!p && xpTree(p) && ($.kind(p) === 9 || $.kind(p) === 11);
      }
      return true;
    }
    if (sep === '/') return matchFrom(idx - 1, xpUp(cur));
    for (let a = xpUp(cur); a; a = xpUp(a)) if (matchFrom(idx - 1, a)) return true;
    return false;
  };
  return matchFrom(pat.steps.length - 1, n);
};

const xslMatchAny = (pats, n, xslt) => pats.some(p => xslMatchPattern(p, n, xslt));

const xslCompileNameTest = (tok, scope) => {
  if (!tok) return null;
  if (tok === '*') return { any: true, ns: null, local: null, priority: -0.5 };
  const colon = tok.indexOf(':');
  if (colon < 0) return xslIsNCName(tok) ? { any: false, ns: null, local: tok, priority: 0 } : null;
  if (colon === 0 || colon === tok.length - 1 || tok.includes(':', colon + 1)) return null;
  const prefix = tok.slice(0, colon), local = tok.slice(colon + 1);
  if (!xslIsNCName(prefix)) return null;
  const ns = scope.get(prefix);
  if (!ns) return null;
  if (local === '*') return { any: true, ns, local: null, priority: -0.25 };
  return xslIsNCName(local) ? { any: false, ns, local, priority: 0 } : null;
};

const xslNameTestFits = (el, t) => {
  const ns = nsOf($.ns(el));
  if (t.any) return t.ns === null || ns === t.ns;
  return $.name(el) === t.local && ns === t.ns;
};

const xslShouldStrip = (el, sheet) => {
  if (!sheet.spaceRules.length) return false;
  let best = null;
  for (const r of sheet.spaceRules) {
    if (!xslNameTestFits(el, r)) continue;
    if (!best || r.priority >= best.priority) best = r;
  }
  return !!best && best.strip;
};

const xslCompile = styleNode => {
  let root = styleNode;
  if ($.kind(root) === 9) root = $.kids(root, true)[0] || null;
  if (!root || $.kind(root) !== 1) return null;
  if (nsOf($.ns(root)) === XML_ERROR && $.name(root) === 'parsererror') return null;

  let baseScope = new Map([['xml', NS[5]]]);
  const ancestors = [];
  for (let p = $.parent(root); p && $.kind(p) === 1; p = $.parent(p)) ancestors.push(p);
  for (let i = ancestors.length - 1; i >= 0; i--) baseScope = xslScope(ancestors[i], baseScope);

  const rootNs = nsOf($.ns(root)), rootLocal = $.name(root);
  const isStd = rootNs === XSL_NS && (rootLocal === 'stylesheet' || rootLocal === 'transform');
  const isSimplified = !isStd && rootNs !== XSL_NS && root.getAttributeNS(XSL_NS, 'version') !== null;
  if (!isStd && !isSimplified) return null;
  if (isStd && $.attr(root, 'version') === null) return null;

  const sheet = {
    output: { method: null, omitXmlDecl: null, doctypePublic: null, doctypeSystem: null, cdataElements: new Set(), indent: null, mediaType: null },
    spaceRules: [],
    topVars: [],
    templates: [],
    named: new Map(),
    keys: new Map(),
    decimalFormats: new Map([['\0', { dec: '.', grp: ',', inf: 'Infinity', minus: '-', nan: 'NaN', pct: '%', perm: '\u2030', zero: '0', digit: '#', sep: ';' }]]),
    attrSets: new Map(),
    nsAliases: new Map(),
  };

  const addExcluded = (strVal, scope, set) => {
    if (!strVal) return;
    for (const tok of strVal.trim().split(/[ \t\r\n]+/)) {
      if (!tok) continue;
      const uri = tok === '#default' ? scope.get('') : scope.get(tok);
      if (uri) set.add(uri);
    }
  };

  const compileNode = (node, parentScope, xmlSpace, excluded) => {
    const kind = $.kind(node);
    if (kind === 3 || kind === 4) {
      const data = $.data(node);
      if (!data) return null;
      if (xmlSpace !== 'preserve' && XSL_WS.test(data)) return null;
      return { op: 'text', data };
    }
    if (kind !== 1) return null;
    const scope = xslScope(node, parentScope);
    const spAttr = node.getAttributeNS(NS[5], 'space');
    const nextSpace = spAttr === 'preserve' || spAttr === 'default' ? spAttr : xmlSpace;
    const ns = nsOf($.ns(node)), local = $.name(node);
    const nextExcl = new Set(excluded);
    if (ns === XSL_NS) {
      if (local === 'text') {
        let data = '';
        for (const ch of $.kids(node, false)) if ($.kind(ch) === 3 || $.kind(ch) === 4) data += $.data(ch);
        return { op: 'text', data };
      }
      if (local === 'value-of') {
        const sel = $.attr(node, 'select');
        if (sel === null) return null;
        return { op: 'value-of', select: { raw: sel, code: null }, scope };
      }
      if (local === 'if') {
        const test = $.attr(node, 'test');
        if (test === null) return null;
        return { op: 'if', test: { raw: test, code: null }, body: compileChildren(node, scope, nextSpace, nextExcl), scope };
      }
      if (local === 'choose') {
        const whens = [];
        let otherwise = null;
        for (const ch of $.kids(node, true)) {
          if (nsOf($.ns(ch)) !== XSL_NS) continue;
          const cl = $.name(ch);
          const cs = xslScope(ch, scope);
          const csp = ch.getAttributeNS(NS[5], 'space');
          const cSpace = csp === 'preserve' || csp === 'default' ? csp : nextSpace;
          if (cl === 'when') {
            const test = $.attr(ch, 'test');
            if (test !== null) whens.push({ test: { raw: test, code: null }, body: compileChildren(ch, cs, cSpace, nextExcl), scope: cs });
          } else if (cl === 'otherwise' && !otherwise) {
            otherwise = compileChildren(ch, cs, cSpace, nextExcl);
          }
        }
        return { op: 'choose', whens, otherwise };
      }
      if (local === 'for-each') {
        const sel = $.attr(node, 'select');
        if (sel === null) return null;
        const sorts = [], body = [];
        for (const ch of $.kids(node, false)) {
          if ($.kind(ch) === 1 && nsOf($.ns(ch)) === XSL_NS && $.name(ch) === 'sort') sorts.push(compileSort(ch, scope));
          else { const c = compileNode(ch, scope, nextSpace, nextExcl); if (c) body.push(c); }
        }
        return { op: 'for-each', select: { raw: sel, code: null }, sorts, body, scope };
      }
      if (local === 'apply-templates') {
        const sel = $.attr(node, 'select');
        const mode = xslResolveMode($.attr(node, 'mode'), scope);
        const sorts = [], withParams = [];
        for (const ch of $.kids(node, true)) {
          if (nsOf($.ns(ch)) !== XSL_NS) continue;
          const cl = $.name(ch);
          if (cl === 'sort') sorts.push(compileSort(ch, scope));
          else if (cl === 'with-param') {
            const wp = compileVar(ch, scope, nextSpace, nextExcl);
            if (wp) withParams.push(wp);
          }
        }
        return { op: 'apply-templates', select: sel !== null ? { raw: sel, code: null } : null, mode, sorts, withParams, scope };
      }
      if (local === 'call-template') {
        const nm = $.attr(node, 'name');
        const q = nm ? xslResolveQName(nm.trim(), scope, false) : null;
        if (!q) return null;
        const withParams = [];
        for (const ch of $.kids(node, true)) {
          if (nsOf($.ns(ch)) === XSL_NS && $.name(ch) === 'with-param') {
            const wp = compileVar(ch, scope, nextSpace, nextExcl);
            if (wp) withParams.push(wp);
          }
        }
        return { op: 'call-template', nameKey: q.key, withParams, scope };
      }
      if (local === 'variable' || local === 'param') return compileVar(node, scope, nextSpace, nextExcl);
      if (local === 'copy') {
        const useSets = parseUseSets($.attr(node, 'use-attribute-sets'), scope);
        return { op: 'copy', useSets, body: compileChildren(node, scope, nextSpace, nextExcl), scope };
      }
      if (local === 'copy-of') {
        const sel = $.attr(node, 'select');
        if (sel === null) return null;
        return { op: 'copy-of', select: { raw: sel, code: null }, scope };
      }
      if (local === 'element') {
        const nameAttr = $.attr(node, 'name');
        if (nameAttr === null) return null;
        const nsAttr = $.attr(node, 'namespace');
        const useSets = parseUseSets($.attr(node, 'use-attribute-sets'), scope);
        return { op: 'element', nameAvt: xslParseAvt(nameAttr), nsAvt: nsAttr !== null ? xslParseAvt(nsAttr) : null, useSets, body: compileChildren(node, scope, nextSpace, nextExcl), scope };
      }
      if (local === 'attribute') {
        const nameAttr = $.attr(node, 'name');
        if (nameAttr === null) return null;
        const nsAttr = $.attr(node, 'namespace');
        return { op: 'attribute', nameAvt: xslParseAvt(nameAttr), nsAvt: nsAttr !== null ? xslParseAvt(nsAttr) : null, body: compileChildren(node, scope, nextSpace, nextExcl), scope };
      }
      if (local === 'comment') return { op: 'comment', body: compileChildren(node, scope, nextSpace, nextExcl), scope };
      if (local === 'processing-instruction') {
        const nameAttr = $.attr(node, 'name');
        if (nameAttr === null) return null;
        return { op: 'pi', nameAvt: xslParseAvt(nameAttr), body: compileChildren(node, scope, nextSpace, nextExcl), scope };
      }
      if (local === 'number') {
        const val = $.attr(node, 'value');
        const cnt = $.attr(node, 'count'), frm = $.attr(node, 'from');
        const fmt = $.attr(node, 'format'), grpSep = $.attr(node, 'grouping-separator'), grpSize = $.attr(node, 'grouping-size');
        return {
          op: 'number',
          value: val !== null ? { raw: val, code: null } : null,
          level: $.attr(node, 'level') || 'single',
          count: cnt !== null ? xslSplitUnion(cnt).map(a => xslParsePatternAlt(a, scope)).filter(Boolean) : null,
          from: frm !== null ? xslSplitUnion(frm).map(a => xslParsePatternAlt(a, scope)).filter(Boolean) : null,
          format: fmt !== null ? xslParseAvt(fmt) : [{ lit: '1' }],
          grpSep: grpSep !== null ? xslParseAvt(grpSep) : null,
          grpSize: grpSize !== null ? xslParseAvt(grpSize) : null,
          scope,
        };
      }
      if (local === 'message') return { op: 'message', terminate: $.attr(node, 'terminate') === 'yes', body: compileChildren(node, scope, nextSpace, nextExcl), scope };
      if (local === 'fallback' || local === 'apply-imports') return null;
      return null;
    }
    // Literal result element.
    addExcluded(node.getAttributeNS(XSL_NS, 'exclude-result-prefixes'), scope, nextExcl);
    addExcluded(node.getAttributeNS(XSL_NS, 'extension-element-prefixes'), scope, nextExcl);
    const useSets = parseUseSets(node.getAttributeNS(XSL_NS, 'use-attribute-sets'), scope);
    const attrs = [];
    for (const a of attrsOf(node)) {
      if (a.ns === XMLNS || (a.ns === null && (a.name === 'xmlns' || a.name.startsWith('xmlns:')))) continue;
      if (a.ns === XSL_NS) continue;
      const prefix = a.name !== a.local ? a.name.slice(0, a.name.length - a.local.length - 1) : '';
      attrs.push({ name: a.name, local: a.local, prefix, ns: a.ns, avt: xslParseAvt(a.value) });
    }
    return {
      op: 'literal',
      local,
      prefix: node.prefix || '',
      ns,
      attrs,
      useSets,
      body: compileChildren(node, scope, nextSpace, nextExcl),
      scope,
    };
  };

  const compileChildren = (el, scope, xmlSpace, excluded) => {
    const out = [];
    for (const ch of $.kids(el, false)) {
      const c = compileNode(ch, scope, xmlSpace, excluded);
      if (c) out.push(c);
    }
    return out;
  };

  const compileSort = (el, parentScope) => {
    const scope = xslScope(el, parentScope);
    const sel = $.attr(el, 'select');
    const dt = $.attr(el, 'data-type'), ord = $.attr(el, 'order'), co = $.attr(el, 'case-order');
    return {
      select: { raw: sel !== null ? sel : '.', code: null },
      dataType: dt !== null ? xslParseAvt(dt) : [{ lit: 'text' }],
      order: ord !== null ? xslParseAvt(ord) : [{ lit: 'ascending' }],
      caseOrder: co !== null ? xslParseAvt(co) : null,
      scope,
    };
  };

  const compileVar = (el, parentScope, xmlSpace, excluded) => {
    const scope = xslScope(el, parentScope);
    const nm = $.attr(el, 'name');
    const q = nm ? xslResolveQName(nm.trim(), scope, false) : null;
    if (!q) return null;
    const sel = $.attr(el, 'select');
    const sp = el.getAttributeNS(NS[5], 'space');
    const nextSpace = sp === 'preserve' || sp === 'default' ? sp : xmlSpace;
    return {
      op: $.name(el),
      key: q.key,
      ns: q.ns,
      local: q.local,
      select: sel !== null ? { raw: sel, code: null } : null,
      body: sel === null ? compileChildren(el, scope, nextSpace, excluded) : null,
      scope,
    };
  };

  const parseUseSets = (raw, scope) => {
    if (!raw) return [];
    const out = [];
    for (const tok of raw.trim().split(/[ \t\r\n]+/)) {
      const q = xslResolveQName(tok, scope, false);
      if (q) out.push(q.key);
    }
    return out;
  };

  const rootScope = xslScope(root, baseScope);
  const rootSp = root.getAttributeNS(NS[5], 'space');
  const rootSpace = rootSp === 'preserve' ? 'preserve' : 'default';
  const rootExcl = new Set([XSL_NS]);
  if (isSimplified) {
    const lit = compileNode(root, baseScope, rootSpace, rootExcl);
    if (lit) sheet.templates.push({ pat: { rootOnly: true, priority: -0.5 }, mode: null, priority: -0.5, order: 0, params: [], body: [lit] });
    return sheet;
  }

  addExcluded($.attr(root, 'exclude-result-prefixes'), rootScope, rootExcl);
  addExcluded($.attr(root, 'extension-element-prefixes'), rootScope, rootExcl);

  let order = 0;
  for (const ch of $.kids(root, true)) {
    if (nsOf($.ns(ch)) !== XSL_NS) continue;
    const cl = $.name(ch);
    const scope = xslScope(ch, rootScope);
    const csp = ch.getAttributeNS(NS[5], 'space');
    const cSpace = csp === 'preserve' || csp === 'default' ? csp : rootSpace;
    if (cl === 'import' || cl === 'include') {
      // #95: Never fetch external stylesheets; missing or present href is safely ignored.
      continue;
    }
    if (cl === 'output') {
      const m = $.attr(ch, 'method');
      if (m === 'xml' || m === 'html' || m === 'text') sheet.output.method = m;
      const oxd = $.attr(ch, 'omit-xml-declaration');
      if (oxd === 'yes' || oxd === 'no') sheet.output.omitXmlDecl = oxd === 'yes';
      const dp = $.attr(ch, 'doctype-public');
      if (dp !== null) sheet.output.doctypePublic = dp;
      const ds = $.attr(ch, 'doctype-system');
      if (ds !== null) sheet.output.doctypeSystem = ds;
      const mt = $.attr(ch, 'media-type');
      if (mt !== null) sheet.output.mediaType = mt;
      const ind = $.attr(ch, 'indent');
      if (ind === 'yes' || ind === 'no') sheet.output.indent = ind === 'yes';
      continue;
    }
    if (cl === 'strip-space' || cl === 'preserve-space') {
      const elems = $.attr(ch, 'elements');
      if (elems) {
        for (const tok of elems.trim().split(/[ \t\r\n]+/)) {
          if (!tok) continue;
          const nt = xslCompileNameTest(tok, scope);
          if (nt) sheet.spaceRules.push({ ...nt, strip: cl === 'strip-space' });
        }
      }
      continue;
    }
    if (cl === 'variable' || cl === 'param') {
      const v = compileVar(ch, rootScope, cSpace, rootExcl);
      if (v) sheet.topVars.push(v);
      continue;
    }
    if (cl === 'key') {
      const nm = $.attr(ch, 'name'), match = $.attr(ch, 'match'), use = $.attr(ch, 'use');
      const q = nm ? xslResolveQName(nm.trim(), scope, false) : null;
      if (q && match !== null && use !== null) {
        const pats = xslSplitUnion(match).map(a => xslParsePatternAlt(a, scope)).filter(Boolean);
        let list = sheet.keys.get(q.key);
        if (!list) { list = []; sheet.keys.set(q.key, list); }
        list.push({ pats, useExpr: { raw: use, code: null }, scope });
      }
      continue;
    }
    if (cl === 'decimal-format') {
      const nm = $.attr(ch, 'name');
      const key = nm ? (xslResolveQName(nm.trim(), scope, false)?.key ?? null) : '\0';
      if (key !== null) {
        const cur = { ...(sheet.decimalFormats.get(key) || sheet.decimalFormats.get('\0')) };
        const set = (attr, field) => { const v = $.attr(ch, attr); if (v !== null && v.length) cur[field] = v; };
        set('decimal-separator', 'dec'); set('grouping-separator', 'grp'); set('infinity', 'inf');
        set('minus-sign', 'minus'); set('NaN', 'nan'); set('percent', 'pct'); set('per-mille', 'perm');
        set('zero-digit', 'zero'); set('digit', 'digit'); set('pattern-separator', 'sep');
        sheet.decimalFormats.set(key, cur);
      }
      continue;
    }
    if (cl === 'attribute-set') {
      const nm = $.attr(ch, 'name');
      const q = nm ? xslResolveQName(nm.trim(), scope, false) : null;
      if (q) {
        const useSets = parseUseSets($.attr(ch, 'use-attribute-sets'), scope);
        const attrs = [];
        for (const a of $.kids(ch, true)) {
          if (nsOf($.ns(a)) === XSL_NS && $.name(a) === 'attribute') {
            const c = compileNode(a, scope, cSpace, rootExcl);
            if (c) attrs.push(c);
          }
        }
        let list = sheet.attrSets.get(q.key);
        if (!list) { list = []; sheet.attrSets.set(q.key, list); }
        list.push({ useSets, attrs });
      }
      continue;
    }
    if (cl === 'namespace-alias') {
      const sp = $.attr(ch, 'stylesheet-prefix'), rp = $.attr(ch, 'result-prefix');
      if (sp !== null && rp !== null) {
        const sUri = sp === '#default' ? (scope.get('') || '') : (scope.get(sp) || '');
        const rUri = rp === '#default' ? (scope.get('') || null) : (scope.get(rp) || null);
        const rPrefix = rp === '#default' ? '' : rp;
        sheet.nsAliases.set(sUri, { uri: rUri, prefix: rPrefix });
      }
      continue;
    }
    if (cl === 'template') {
      const match = $.attr(ch, 'match'), nm = $.attr(ch, 'name');
      const prioAttr = $.attr(ch, 'priority'), modeAttr = $.attr(ch, 'mode');
      const explicitPrio = prioAttr !== null && prioAttr.trim() !== '' ? Number(prioAttr) : null;
      const mode = xslResolveMode(modeAttr, scope);
      const params = [], body = [];
      let inParams = true;
      for (const node of $.kids(ch, false)) {
        if (inParams && $.kind(node) === 1 && nsOf($.ns(node)) === XSL_NS && $.name(node) === 'param') {
          const p = compileVar(node, scope, cSpace, rootExcl);
          if (p) params.push(p);
        } else {
          if ($.kind(node) === 1 || (($.kind(node) === 3 || $.kind(node) === 4) && !XSL_WS.test($.data(node)))) inParams = false;
          const c = compileNode(node, scope, cSpace, rootExcl);
          if (c) body.push(c);
        }
      }
      if (nm) {
        const q = xslResolveQName(nm.trim(), scope, false);
        if (q) sheet.named.set(q.key, { params, body });
      }
      if (match !== null) {
        for (const alt of xslSplitUnion(match)) {
          const pat = xslParsePatternAlt(alt, scope);
          if (pat) {
            const prio = explicitPrio !== null && Number.isFinite(explicitPrio) ? explicitPrio : pat.priority;
            sheet.templates.push({ pat, mode, priority: prio, order: order++, params, body });
          }
        }
      }
    }
  }
  return sheet;
};

const xslRoman = (n, upper) => {
  n = Math.floor(n);
  if (!Number.isFinite(n) || n < 1 || n >= 4000) return String(n);
  const vals = [1000, 900, 500, 400, 100, 90, 50, 40, 10, 9, 5, 4, 1];
  const syms = ['M', 'CM', 'D', 'CD', 'C', 'XC', 'L', 'XL', 'X', 'IX', 'V', 'IV', 'I'];
  let out = '';
  for (let i = 0; i < vals.length; i++) while (n >= vals[i]) { out += syms[i]; n -= vals[i]; }
  return upper ? out : out.toLowerCase();
};

const xslAlpha = (n, upper) => {
  n = Math.floor(n);
  if (!Number.isFinite(n) || n < 1) return String(n);
  const base = upper ? 65 : 97;
  let out = '';
  while (n > 0) { n--; out = String.fromCharCode(base + (n % 26)) + out; n = Math.floor(n / 26); }
  return out;
};

const xslFormatCounter = (nums, fmt, grpSep, grpSize) => {
  if (!nums.length) return '';
  grpSize = Math.floor(grpSize);
  const tokens = [];
  const re = /([0-9]+|[aAiI])|([^0-9aAiI]+)/g;
  let m;
  while ((m = re.exec(fmt))) tokens.push(m[1] ? { tok: m[1] } : { sep: m[2] });
  let prefix = '', suffix = '';
  if (tokens.length && _hasOwn.call(tokens[0], 'sep')) prefix = tokens.shift().sep;
  if (tokens.length && _hasOwn.call(tokens[tokens.length - 1], 'sep')) suffix = tokens.pop().sep;
  const fmts = [], seps = [];
  for (const t of tokens) { if (_hasOwn.call(t, 'tok')) fmts.push(t.tok); else seps.push(t.sep); }
  if (!fmts.length) fmts.push('1');
  const formatOne = (n, tok) => {
    let s;
    if (tok === 'a') s = xslAlpha(n, false);
    else if (tok === 'A') s = xslAlpha(n, true);
    else if (tok === 'i') s = xslRoman(n, false);
    else if (tok === 'I') s = xslRoman(n, true);
    else {
      s = String(Math.round(n));
      if (tok.length > XSL_MAX_CHARS) xslAbort('XSLT text limit exceeded');
      if (tok.length > 1 && s.length < tok.length) s = '0'.repeat(tok.length - s.length) + s;
      if (grpSep && grpSize > 0 && s.length > grpSize) {
        let g = '', cnt = 0;
        for (let k = s.length - 1; k >= 0; k--) {
          if (cnt && cnt % grpSize === 0) {
            g = grpSep + g;
            if (g.length > XSL_MAX_CHARS) xslAbort('XSLT text limit exceeded');
          }
          g = s[k] + g;
          cnt++;
        }
        s = g;
      }
    }
    return s;
  };
  let out = prefix;
  for (let i = 0; i < nums.length; i++) {
    if (i > 0) out += seps[Math.min(i - 1, seps.length - 1)] ?? '.';
    out += formatOne(nums[i], fmts[Math.min(i, fmts.length - 1)]);
    if (out.length > XSL_MAX_CHARS) xslAbort('XSLT text limit exceeded');
  }
  return out + suffix;
};

const xslSetPrefix = (el, prefix) => {
  if (!prefix) return;
  treeState.prefixes = domWatch[6] = true;
  for (const dw of watches.doms) dw[6] = true;
  hide(el, PREFIX, prefix);
};

const xslAppendText = (parent, doc, s, xslt) => {
  if (!s) return;
  xslChargeChars(xslt, s.length);
  const last = $.last(parent);
  if (last && $.kind(last) === 3) $.setData(last, $.data(last) + s);
  else {
    if (xslt && ++xslt.nodes > XSL_MAX_NODES) xslAbort('XSLT node limit exceeded');
    rawInsert(parent, textIn(doc, s), null);
  }
};

const xslPutAttr = (el, name, local, ns, val, htmlMode, xslt, childContainer = el) => {
  const targetEl = el && $.kind(el) === 11 && el[THOST] ? el[THOST] : el;
  if (!targetEl || $.kind(targetEl) !== 1 || $.first(childContainer)) return;
  if (!name || name === 'xmlns' || name.startsWith('xmlns:') || ns === XMLNS) return;
  xslChargeChars(xslt, val.length);
  if (htmlMode && ns === null) { name = lc(name); local = lc(local); }
  const i = attrNs(ns);
  if (i) treeState.namesTwice = true;
  $.putAttr(targetEl, name, val, i, local);
};

const xslElemTarget = el => {
  if ($.ns(el) !== 0 || $.name(el) !== 'template') return el;
  const c = $.content(el);
  if (!c[THOST]) { K.docs = true; hide(c, THOST, el); }
  return c;
};

const xslMakeElem = (doc, local, prefix, ns, htmlMode, xslt) => {
  if (xslt && ++xslt.nodes > XSL_MAX_NODES) xslAbort('XSLT node limit exceeded');
  let outNs = ns, outLocal = local, outPrefix = prefix;
  if (htmlMode && outNs === null) { outNs = NS[0]; outLocal = lc(local); outPrefix = ''; }
  const el = own2($.create(1, outLocal, nsIndex(outNs)), doc);
  if (outPrefix && outNs !== null) xslSetPrefix(el, outPrefix);
  return el;
};

const xslMarkScripts = root => {
  const walk = n => {
    if ($.kind(n) === 1) {
      if (($.ns(n) === 0 || $.ns(n) === 1) && $.name(n) === 'script') $.setState(n, $.state(n) | 16);
      if ($.ns(n) === 0 && $.name(n) === 'template') walk($.content(n));
    }
    for (let c = $.first(n); c; c = $.next(c)) walk(c);
  };
  walk(root);
};

const xslStripClone = (root, sheet, initSpace = 'default') => {
  const walk = (el, xmlSpace) => {
    let nextSpace = xmlSpace;
    if ($.kind(el) === 1) {
      const sp = el.getAttributeNS(NS[5], 'space');
      if (sp === 'preserve' || sp === 'default') nextSpace = sp;
    }
    const stripHere = $.kind(el) === 1 && nextSpace !== 'preserve' && xslShouldStrip(el, sheet);
    const kids = $.kids(el, false);
    for (const c of kids) {
      const k = $.kind(c);
      if (k === 1) walk(c, nextSpace);
      else if (stripHere && (k === 3 || k === 4) && XSL_WS.test($.data(c))) removeNode(c);
    }
  };
  walk(root, initSpace);
};

const xslPrepareSource = (source, sheet) => {
  const k = $.kind(source);
  if (k === 2) return { root: source, start: source };
  if (k === 9 && !sheet.spaceRules.length) return { root: source, start: source };
  let initSpace = 'default';
  if (sheet.spaceRules.length) {
    for (let p = $.parent(source); p && $.kind(p) === 1; p = $.parent(p)) {
      const sp = p.getAttributeNS(NS[5], 'space');
      if (sp === 'preserve' || sp === 'default') { initSpace = sp; break; }
    }
  }
  const srcXml = isXML(docOf(source));
  const tmpDoc = srcXml
    ? newDocument(XMLDocument.prototype, { xml: true, type: 'application/xml', url: 'about:blank' })
    : newDocument(HTMLDocument.prototype, { xml: false, type: 'text/html', url: 'about:blank', quirks: false });
  if (k === 9) {
    for (const ch of $.kids(source, false)) rawInsert(tmpDoc, cloneNode(ch, true, tmpDoc), null);
    if (sheet.spaceRules.length) xslStripClone(tmpDoc, sheet, initSpace);
    return { root: tmpDoc, start: tmpDoc };
  }
  if (k === 11) {
    const frag = fragmentIn(tmpDoc);
    for (const ch of $.kids(source, false)) rawInsert(frag, cloneNode(ch, true, tmpDoc), null);
    if (sheet.spaceRules.length) xslStripClone(frag, sheet, initSpace);
    return { root: frag, start: frag };
  }
  if (k === 1) {
    rawInsert(tmpDoc, cloneNode(source, true, tmpDoc), null);
    if (sheet.spaceRules.length) xslStripClone(tmpDoc, sheet, initSpace);
    return { root: tmpDoc, start: tmpDoc };
  }
  const frag = fragmentIn(tmpDoc);
  if (k !== 10) rawInsert(frag, cloneNode(source, true, tmpDoc), null);
  return { root: frag, start: frag };
};

const xslCoerceParam = v => {
  if (typeof v === 'boolean' || typeof v === 'number' || typeof v === 'string') return v;
  if ($.isNode(v)) return [v];
  if (Array.isArray(v) && v.every(x => $.isNode(x))) return v.slice();
  if (v === null || v === undefined) return '';
  return String(v);
};

const xslRun = (sheet, procParams, source, outDoc, htmlMode) => {
  const prepared = xslPrepareSource(source, sheet);
  const xslt = {
    sheet,
    outDoc,
    htmlMode,
    globalVars: new Map(),
    getTopVar: null,
    keyCache: new WeakMap(),
    buildingKeys: new WeakMap(),
    ids: new WeakMap(),
    idSeq: 0,
    steps: 0,
    depth: 0,
    nodes: 0,
    chars: 0,
  };

  const stepGuard = () => xslStepGuard(xslt);

  const evalVarValue = (v, n, pos, size, current, vars) => {
    stepGuard();
    if (v.select) return xslEvalExpr(v.select, v.scope, xslt, n, pos, size, current, vars);
    if (!v.body || !v.body.length) return '';
    const rtf = fragmentIn(outDoc);
    execList(v.body, rtf, n, pos, size, current, vars);
    return [rtf];
  };

  const sortNodes = (nodes, sorts, n, pos, size, current, vars) => {
    if (!sorts.length || nodes.length < 2) return nodes;
    const specs = sorts.map(s => ({
      select: s.select,
      scope: s.scope,
      num: xslEvalAvt(s.dataType, s.scope, xslt, n, pos, size, current, vars).trim() === 'number',
      desc: xslEvalAvt(s.order, s.scope, xslt, n, pos, size, current, vars).trim() === 'descending',
      caseOrder: s.caseOrder ? xslEvalAvt(s.caseOrder, s.scope, xslt, n, pos, size, current, vars).trim() : null,
    }));
    const listSize = nodes.length;
    const keyed = nodes.map((node, idx) => ({
      node,
      idx,
      keys: specs.map(sp => {
        const v = xslEvalExpr(sp.select, sp.scope, xslt, node, idx + 1, listSize, node, vars);
        return sp.num ? xpNum(v) : xpStr(v);
      }),
    }));
    keyed.sort((a, b) => {
      for (let i = 0; i < specs.length; i++) {
        const sp = specs[i], ka = a.keys[i], kb = b.keys[i];
        let cmp = 0;
        if (sp.num) {
          const na = Number.isNaN(ka), nb = Number.isNaN(kb);
          cmp = na && nb ? 0 : na ? -1 : nb ? 1 : ka < kb ? -1 : ka > kb ? 1 : 0;
        } else if (ka !== kb) {
          if (sp.caseOrder) {
            const la = ka.toLowerCase(), lb = kb.toLowerCase();
            if (la !== lb) cmp = la < lb ? -1 : 1;
            else cmp = sp.caseOrder === 'upper-first' ? (ka < kb ? -1 : 1) : (ka < kb ? 1 : -1);
          } else cmp = ka < kb ? -1 : 1;
        }
        if (cmp !== 0) return sp.desc ? -cmp : cmp;
      }
      return a.idx - b.idx;
    });
    return keyed.map(x => x.node);
  };

  const applyAttrSets = (setKeys, target, n, pos, size, current, vars, seen = new Set()) => {
    for (const k of setKeys) {
      stepGuard();
      if (seen.has(k)) continue;
      seen.add(k);
      const defs = sheet.attrSets.get(k);
      if (!defs) continue;
      for (const def of defs) {
        if (def.useSets.length) applyAttrSets(def.useSets, target, n, pos, size, current, vars, seen);
        for (const a of def.attrs) execNode(a, target, n, pos, size, current, vars);
      }
    }
  };

  const copySubtree = (src, target) => {
    stepGuard();
    if (!xpTree(src)) {
      const info = src[AINFO], ns = attrNsURI(info.i);
      xslPutAttr(target, info.name, info.local, ns, src.value, htmlMode, xslt);
      return;
    }
    const k = $.kind(src);
    if (k === 10) return;
    if (k === 9 || k === 11) {
      for (const ch of $.kids(src, false)) copySubtree(ch, target);
      return;
    }
    if (k === 3 || k === 4) { xslAppendText(target, outDoc, $.data(src), xslt); return; }
    if (k === 8) {
      if (++xslt.nodes > XSL_MAX_NODES) xslAbort('XSLT node limit exceeded');
      const data = $.data(src);
      xslChargeChars(xslt, data.length);
      const c = own2($.create(8), outDoc);
      $.setData(c, data);
      rawInsert(target, c, null);
      return;
    }
    if (k === 7) {
      if (++xslt.nodes > XSL_MAX_NODES) xslAbort('XSLT node limit exceeded');
      const name = $.name(src), data = $.data(src);
      xslChargeChars(xslt, name.length + data.length);
      const p = own2($.create(7, name), outDoc);
      $.setData(p, data);
      rawInsert(target, p, null);
      return;
    }
    if (k === 1) {
      const el = xslMakeElem(outDoc, $.name(src), src.prefix || '', nsOf($.ns(src)), htmlMode, xslt);
      for (const a of attrsOf(src)) {
        if (a.ns === XMLNS || (a.ns === null && (a.name === 'xmlns' || a.name.startsWith('xmlns:')))) continue;
        xslPutAttr(el, a.name, a.local, a.ns, a.value, htmlMode, xslt);
      }
      rawInsert(target, el, null);
      const srcInner = $.ns(src) === 0 && $.name(src) === 'template' ? $.content(src) : src;
      const dstInner = xslElemTarget(el);
      for (const ch of $.kids(srcInner, false)) copySubtree(ch, dstInner);
    }
  };

  const evalToText = (body, n, pos, size, current, vars) => {
    const f = fragmentIn(outDoc);
    execList(body, f, n, pos, size, current, vars);
    return $.text(f);
  };

  const applyTemplateTo = (node, pos, size, mode, passedParams) => {
    stepGuard();
    if (xpTree(node) && $.kind(node) === 10) return;
    if (++xslt.depth > XSL_MAX_DEPTH) xslAbort('XSLT recursion depth exceeded');
    try {
      let best = null;
      for (const t of sheet.templates) {
        if (t.mode !== mode) continue;
        if (!xslMatchPattern(t.pat, node, xslt)) continue;
        if (!best || t.priority > best.priority || (t.priority === best.priority && t.order > best.order)) best = t;
      }
      if (best) {
        const localVars = new Map(xslt.globalVars);
        for (const p of best.params) {
          if (passedParams && passedParams.has(p.key)) localVars.set(p.key, passedParams.get(p.key));
          else localVars.set(p.key, evalVarValue(p, node, pos, size, node, localVars));
        }
        execList(best.body, currentTarget, node, pos, size, node, localVars);
        return;
      }
      // Built-in template rules (XSLT 1.0 §5.8).
      if (!xpTree(node)) { xslAppendText(currentTarget, outDoc, node.value, xslt); return; }
      const k = $.kind(node);
      if (k === 9 || k === 11 || k === 1) {
        const kids = $.kids(node, false).filter(ch => $.kind(ch) !== 10);
        for (let i = 0; i < kids.length; i++) applyTemplateTo(kids[i], i + 1, kids.length, mode, null);
      } else if (k === 3 || k === 4) {
        xslAppendText(currentTarget, outDoc, $.data(node), xslt);
      }
    } finally {
      xslt.depth--;
    }
  };

  let currentTarget = null;

  const execList = (list, target, n, pos, size, current, vars) => {
    const prevTarget = currentTarget;
    currentTarget = target;
    let scopeVars = vars;
    try {
      for (let i = 0; i < list.length; i++) {
        const inst = list[i];
        if (inst.op === 'variable' || inst.op === 'param') {
          stepGuard();
          const val = evalVarValue(inst, n, pos, size, current, scopeVars);
          if (scopeVars === vars) scopeVars = new Map(vars);
          scopeVars.set(inst.key, val);
          continue;
        }
        execNode(inst, target, n, pos, size, current, scopeVars);
      }
    } finally {
      currentTarget = prevTarget;
    }
  };

  const execNode = (inst, target, n, pos, size, current, vars) => {
    stepGuard();
    switch (inst.op) {
      case 'text':
        xslAppendText(target, outDoc, inst.data, xslt);
        return;
      case 'value-of':
        xslAppendText(target, outDoc, xpStr(xslEvalExpr(inst.select, inst.scope, xslt, n, pos, size, current, vars)), xslt);
        return;
      case 'if':
        if (xpBool(xslEvalExpr(inst.test, inst.scope, xslt, n, pos, size, current, vars))) {
          execList(inst.body, target, n, pos, size, current, vars);
        }
        return;
      case 'choose':
        for (const w of inst.whens) {
          if (xpBool(xslEvalExpr(w.test, w.scope, xslt, n, pos, size, current, vars))) {
            execList(w.body, target, n, pos, size, current, vars);
            return;
          }
        }
        if (inst.otherwise) execList(inst.otherwise, target, n, pos, size, current, vars);
        return;
      case 'for-each': {
        let nodes = xpSet(xslEvalExpr(inst.select, inst.scope, xslt, n, pos, size, current, vars));
        nodes = sortNodes(nodes, inst.sorts, n, pos, size, current, vars);
        for (let i = 0; i < nodes.length; i++) {
          execList(inst.body, target, nodes[i], i + 1, nodes.length, nodes[i], vars);
        }
        return;
      }
      case 'apply-templates': {
        let nodes = inst.select
          ? xpSet(xslEvalExpr(inst.select, inst.scope, xslt, n, pos, size, current, vars))
          : (xpTree(n) ? $.kids(n, false).filter(ch => $.kind(ch) !== 10) : []);
        nodes = sortNodes(nodes, inst.sorts, n, pos, size, current, vars);
        let passed = null;
        if (inst.withParams.length) {
          passed = new Map();
          for (const wp of inst.withParams) passed.set(wp.key, evalVarValue(wp, n, pos, size, current, vars));
        }
        const prev = currentTarget;
        currentTarget = target;
        try {
          for (let i = 0; i < nodes.length; i++) applyTemplateTo(nodes[i], i + 1, nodes.length, inst.mode, passed);
        } finally {
          currentTarget = prev;
        }
        return;
      }
      case 'call-template': {
        const tmpl = sheet.named.get(inst.nameKey);
        if (!tmpl) return;
        if (++xslt.depth > XSL_MAX_DEPTH) xslAbort('XSLT recursion depth exceeded');
        try {
          const passed = new Map();
          for (const wp of inst.withParams) passed.set(wp.key, evalVarValue(wp, n, pos, size, current, vars));
          const localVars = new Map(xslt.globalVars);
          for (const p of tmpl.params) {
            if (passed.has(p.key)) localVars.set(p.key, passed.get(p.key));
            else localVars.set(p.key, evalVarValue(p, n, pos, size, current, localVars));
          }
          execList(tmpl.body, target, n, pos, size, current, localVars);
        } finally {
          xslt.depth--;
        }
        return;
      }
      case 'literal': {
        let outNs = inst.ns, outPrefix = inst.prefix;
        const alias = sheet.nsAliases.get(outNs || '');
        if (alias) { outNs = alias.uri; outPrefix = alias.prefix; }
        const el = xslMakeElem(outDoc, inst.local, outPrefix, outNs, htmlMode, xslt);
        if (inst.useSets.length) applyAttrSets(inst.useSets, el, n, pos, size, current, vars);
        for (const a of inst.attrs) {
          const val = xslEvalAvt(a.avt, inst.scope, xslt, n, pos, size, current, vars);
          let aNs = a.ns, aName = a.name;
          const aAlias = aNs ? sheet.nsAliases.get(aNs) : null;
          if (aAlias) { aNs = aAlias.uri; aName = aAlias.prefix ? aAlias.prefix + ':' + a.local : a.local; }
          xslPutAttr(el, aName, a.local, aNs, val, htmlMode, xslt);
        }
        rawInsert(target, el, null);
        execList(inst.body, xslElemTarget(el), n, pos, size, current, vars);
        return;
      }
      case 'element': {
        const qn = xslEvalAvt(inst.nameAvt, inst.scope, xslt, n, pos, size, current, vars).trim();
        let ns = null, prefix = '', local = qn;
        const colon = qn.indexOf(':');
        if (colon >= 0) { prefix = qn.slice(0, colon); local = qn.slice(colon + 1); }
        if (colon === 0 || !xslIsNCName(local) || (prefix && !xslIsNCName(prefix)) || prefix === 'xmlns') {
          execList(inst.body, target, n, pos, size, current, vars);
          return;
        }
        if (inst.nsAvt !== null) {
          ns = xslEvalAvt(inst.nsAvt, inst.scope, xslt, n, pos, size, current, vars) || null;
          if (ns === null) prefix = '';
        } else {
          ns = prefix ? (inst.scope.get(prefix) || null) : (inst.scope.get('') || null);
          if (prefix && ns === null) { execList(inst.body, target, n, pos, size, current, vars); return; }
        }
        if (ns === XMLNS || (prefix === 'xml' && ns !== NS[5]) || (ns === NS[5] && prefix && prefix !== 'xml')) {
          execList(inst.body, target, n, pos, size, current, vars);
          return;
        }
        const el = xslMakeElem(outDoc, local, prefix, ns, htmlMode, xslt);
        if (inst.useSets.length) applyAttrSets(inst.useSets, el, n, pos, size, current, vars);
        rawInsert(target, el, null);
        execList(inst.body, xslElemTarget(el), n, pos, size, current, vars);
        return;
      }
      case 'attribute': {
        const attrTarget = target && $.kind(target) === 11 && target[THOST] ? target[THOST] : target;
        if (!attrTarget || $.kind(attrTarget) !== 1 || $.first(target)) return;
        const qn = xslEvalAvt(inst.nameAvt, inst.scope, xslt, n, pos, size, current, vars).trim();
        if (!qn || qn === 'xmlns' || qn.startsWith('xmlns:')) return;
        let ns = null, prefix = '', local = qn;
        const colon = qn.indexOf(':');
        if (colon >= 0) { prefix = qn.slice(0, colon); local = qn.slice(colon + 1); }
        if (colon === 0 || !xslIsNCName(local) || (prefix && !xslIsNCName(prefix))) return;
        if (inst.nsAvt !== null) {
          ns = xslEvalAvt(inst.nsAvt, inst.scope, xslt, n, pos, size, current, vars) || null;
          if (ns === null) prefix = '';
        } else if (prefix) {
          ns = inst.scope.get(prefix) || null;
          if (ns === null) return;
        }
        if (ns === XMLNS || (prefix === 'xml' && ns !== NS[5])) return;
        if (ns === NS[5]) prefix = 'xml';
        const val = evalToText(inst.body, n, pos, size, current, vars);
        const fullName = prefix ? prefix + ':' + local : local;
        xslPutAttr(attrTarget, fullName, local, ns, val, htmlMode, xslt, target);
        return;
      }
      case 'copy': {
        if (!xpTree(n)) {
          const info = n[AINFO], ns = attrNsURI(info.i);
          xslPutAttr(target, info.name, info.local, ns, n.value, htmlMode, xslt);
          return;
        }
        const k = $.kind(n);
        if (k === 10) return;
        if (k === 9 || k === 11) { execList(inst.body, target, n, pos, size, current, vars); return; }
        if (k === 3 || k === 4) { xslAppendText(target, outDoc, $.data(n), xslt); return; }
        if (k === 8) {
          if (++xslt.nodes > XSL_MAX_NODES) xslAbort('XSLT node limit exceeded');
          const data = $.data(n);
          xslChargeChars(xslt, data.length);
          const c = own2($.create(8), outDoc);
          $.setData(c, data);
          rawInsert(target, c, null);
          return;
        }
        if (k === 7) {
          if (++xslt.nodes > XSL_MAX_NODES) xslAbort('XSLT node limit exceeded');
          const name = $.name(n), data = $.data(n);
          xslChargeChars(xslt, name.length + data.length);
          const p = own2($.create(7, name), outDoc);
          $.setData(p, data);
          rawInsert(target, p, null);
          return;
        }
        if (k === 1) {
          const el = xslMakeElem(outDoc, $.name(n), n.prefix || '', nsOf($.ns(n)), htmlMode, xslt);
          if (inst.useSets.length) applyAttrSets(inst.useSets, el, n, pos, size, current, vars);
          rawInsert(target, el, null);
          const inner = $.ns(el) === 0 && $.name(el) === 'template' ? el.content : el;
          execList(inst.body, inner, n, pos, size, current, vars);
        }
        return;
      }
      case 'copy-of': {
        const val = xslEvalExpr(inst.select, inst.scope, xslt, n, pos, size, current, vars);
        if (Array.isArray(val)) { for (const item of val) copySubtree(item, target); }
        else xslAppendText(target, outDoc, xpStr(val), xslt);
        return;
      }
      case 'comment': {
        if (++xslt.nodes > XSL_MAX_NODES) xslAbort('XSLT node limit exceeded');
        let data = evalToText(inst.body, n, pos, size, current, vars);
        data = data.replace(/--/g, '- -');
        if (data.endsWith('-')) data += ' ';
        const c = own2($.create(8), outDoc);
        $.setData(c, data);
        rawInsert(target, c, null);
        return;
      }
      case 'pi': {
        if (++xslt.nodes > XSL_MAX_NODES) xslAbort('XSLT node limit exceeded');
        const nm = xslEvalAvt(inst.nameAvt, inst.scope, xslt, n, pos, size, current, vars).trim();
        if (!xslIsNCName(nm) || /^xml$/i.test(nm)) return;
        const data = evalToText(inst.body, n, pos, size, current, vars).replace(/\?>/g, '? >');
        const p = own2($.create(7, nm), outDoc);
        $.setData(p, data);
        rawInsert(target, p, null);
        return;
      }
      case 'number': {
        const fmt = xslEvalAvt(inst.format, inst.scope, xslt, n, pos, size, current, vars);
        const grpSep = inst.grpSep ? xslEvalAvt(inst.grpSep, inst.scope, xslt, n, pos, size, current, vars) : '';
        const grpSize = inst.grpSize ? Number(xslEvalAvt(inst.grpSize, inst.scope, xslt, n, pos, size, current, vars)) : 0;
        let nums = [];
        if (inst.value) {
          const v = Math.round(xpNum(xslEvalExpr(inst.value, inst.scope, xslt, n, pos, size, current, vars)));
          nums = Number.isFinite(v) ? [v] : [];
        } else {
          const matchesCount = x => {
            if (inst.count) return xslMatchAny(inst.count, x, xslt);
            if (!xpTree(x) || !xpTree(n)) return false;
            if ($.kind(x) !== $.kind(n)) return false;
            if ($.kind(n) === 1) return $.name(x) === $.name(n) && $.ns(x) === $.ns(n);
            return true;
          };
          const matchesFrom = x => inst.from && xslMatchAny(inst.from, x, xslt);
          if (inst.level === 'any') {
            let count = 0;
            const list = [];
            const walk = cur => {
              stepGuard();
              if ($.kind(cur) === 10) return false;
              list.push(cur);
              if (cur === n) return true;
              for (const ch of $.kids(cur, false)) if (walk(ch)) return true;
              return false;
            };
            walk(prepared.root);
            for (let i = list.length - 1; i >= 0; i--) {
              stepGuard();
              if (i < list.length - 1 && matchesFrom(list[i])) break;
              if (matchesCount(list[i])) count++;
            }
            if (count > 0) nums = [count];
          } else if (inst.level === 'multiple') {
            const chain = [];
            for (let a = n; a; a = xpUp(a)) {
              if (matchesFrom(a)) break;
              if (matchesCount(a)) chain.push(a);
            }
            chain.reverse();
            for (const a of chain) {
              let idx = 1;
              for (let p = $.prev(a); p; p = $.prev(p)) { stepGuard(); if (matchesCount(p)) idx++; }
              nums.push(idx);
            }
          } else {
            let targetNode = null;
            for (let a = n; a; a = xpUp(a)) {
              if (matchesFrom(a)) break;
              if (matchesCount(a)) { targetNode = a; break; }
            }
            if (targetNode) {
              let idx = 1;
              for (let p = $.prev(targetNode); p; p = $.prev(p)) { stepGuard(); if (matchesCount(p)) idx++; }
              nums = [idx];
            }
          }
        }
        xslAppendText(target, outDoc, xslFormatCounter(nums, fmt, grpSep, grpSize), xslt);
        return;
      }
      case 'message':
        if (inst.terminate) xslAbort('Terminated by xsl:message');
        return;
    }
  };

  // Evaluate top-level params and variables (supporting forward references with cycle detection).
  const topDefs = new Map();
  for (const v of sheet.topVars) topDefs.set(v.key, v);
  const visiting = new Set();
  const resolveTop = key => {
    if (xslt.globalVars.has(key)) return xslt.globalVars.get(key);
    const v = topDefs.get(key);
    if (!v) return '';
    if (visiting.has(key)) xslAbort('Cyclic top-level XSLT variable reference');
    visiting.add(key);
    try {
      const val = v.op === 'param' && xslParamHas(procParams, v.ns, v.local)
        ? xslCoerceParam(xslParamGet(procParams, v.ns, v.local))
        : evalVarValue(v, prepared.root, 1, 1, prepared.root, xslt.globalVars);
      xslt.globalVars.set(key, val);
      return val;
    } finally {
      visiting.delete(key);
    }
  };
  xslt.getTopVar = resolveTop;
  for (const v of sheet.topVars) resolveTop(v.key);
  xslt.getTopVar = null;

  const frag = fragmentIn(outDoc);
  currentTarget = frag;
  applyTemplateTo(prepared.start, 1, 1, null, null);
  return frag;
};

const xslConvertHtmlTree = (frag, htmlDoc) => {
  const out = fragmentIn(htmlDoc);
  const copy = (node, target) => {
    const k = $.kind(node);
    if (k === 3 || k === 4) { xslAppendText(target, htmlDoc, $.data(node)); return; }
    if (k === 8) { const c = own2($.create(8), htmlDoc); $.setData(c, $.data(node)); rawInsert(target, c, null); return; }
    if (k === 7) { const p = own2($.create(7, $.name(node)), htmlDoc); $.setData(p, $.data(node)); rawInsert(target, p, null); return; }
    if (k === 1) {
      const el = xslMakeElem(htmlDoc, $.name(node), node.prefix || '', nsOf($.ns(node)), true);
      for (const a of attrsOf(node)) {
        if (a.ns === XMLNS || (a.ns === null && (a.name === 'xmlns' || a.name.startsWith('xmlns:')))) continue;
        xslPutAttr(el, a.name, a.local, a.ns, a.value, true);
      }
      rawInsert(target, el, null);
      const srcInner = $.ns(node) === 0 && $.name(node) === 'template' ? $.content(node) : node;
      const dstInner = xslElemTarget(el);
      for (const ch of $.kids(srcInner, false)) copy(ch, dstInner);
    }
  };
  for (const ch of $.kids(frag, false)) copy(ch, out);
  return out;
};

const xslPopulateHtmlDocument = (doc, frag, out) => {
  if (out.doctypePublic !== null || out.doctypeSystem !== null) {
    const dt = own2($.create(10, 'html'), doc);
    $.doctype(dt, out.doctypePublic || '', out.doctypeSystem || '');
    rawInsert(doc, dt, null);
  }
  const kids = $.kids(frag, false);
  let htmlEl = null, elemCount = 0, hasNonWsText = false;
  for (const ch of kids) {
    const k = $.kind(ch);
    if (k === 1) {
      elemCount++;
      if (elemCount === 1 && $.ns(ch) === 0 && lc($.name(ch)) === 'html') htmlEl = ch;
    } else if ((k === 3 || k === 4) && !XSL_WS.test($.data(ch))) {
      hasNonWsText = true;
    }
  }
  if (htmlEl && elemCount === 1 && !hasNonWsText) {
    for (const ch of kids) {
      const k = $.kind(ch);
      if (k === 3 || k === 4) continue;
      rawInsert(doc, ch, null);
    }
  } else {
    const html = own2($.create(1, 'html', 0), doc);
    const head = own2($.create(1, 'head', 0), doc);
    const body = own2($.create(1, 'body', 0), doc);
    for (const ch of kids) rawInsert(body, ch, null);
    rawInsert(html, head, null);
    rawInsert(html, body, null);
    rawInsert(doc, html, null);
  }
  xslMarkScripts(doc);
  return doc;
};

const xsltToFragment = (st, source, output) => {
  const w = peerRealm(output);
  if (w && w[XSLT_REALM]) return w[XSLT_REALM].toFrag(st, source, output);
  if (!st.sheet) return null;
  try {
    const method = st.sheet.output.method;
    const htmlMode = method === 'html' || (method === null && !isXML(output));
    const frag = xslRun(st.sheet, st.params, source, output, htmlMode);
    if (method === 'text') {
      const textFrag = fragmentIn(output);
      const text = $.text(frag);
      if (text) rawInsert(textFrag, textIn(output, text), null);
      return textFrag;
    }
    if (!K.left && customs.size && output === G.document) upgradeTree(frag);
    return frag;
  } catch {
    return null;
  }
};

const xsltToDocument = (self, st, source) => {
  const w = peerRealm(self);
  if (w && w[XSLT_REALM]) return w[XSLT_REALM].toDoc(self, st, source);
  if (!st.sheet) return null;
  try {
    const out = st.sheet.output;
    const method = out.method;
    if (method === 'text') {
      const doc = newDocument(HTMLDocument.prototype, { xml: false, type: out.mediaType || 'text/html', url: 'about:blank', quirks: false });
      const frag = xslRun(st.sheet, st.params, source, doc, false);
      const html = own2($.create(1, 'html', 0), doc);
      const head = own2($.create(1, 'head', 0), doc);
      const body = own2($.create(1, 'body', 0), doc);
      const pre = own2($.create(1, 'pre', 0), doc);
      const text = $.text(frag);
      if (text) rawInsert(pre, textIn(doc, text), null);
      rawInsert(body, pre, null);
      rawInsert(html, head, null);
      rawInsert(html, body, null);
      rawInsert(doc, html, null);
      return doc;
    }
    if (method === 'html') {
      const doc = newDocument(HTMLDocument.prototype, { xml: false, type: out.mediaType || 'text/html', url: 'about:blank', quirks: false });
      const frag = xslRun(st.sheet, st.params, source, doc, true);
      return xslPopulateHtmlDocument(doc, frag, out);
    }
    const xmlDoc = newDocument(XMLDocument.prototype, { xml: true, type: out.mediaType || 'application/xml', url: 'about:blank' });
    const frag = xslRun(st.sheet, st.params, source, xmlDoc, false);
    // XSLT 1.0 §16: default output method is HTML if first element is unnamespaced <html>.
    if (method === null) {
      let firstEl = null, hasNonWsText = false;
      for (const ch of $.kids(frag, false)) {
        const k = $.kind(ch);
        if (k === 1) { firstEl = ch; break; }
        if ((k === 3 || k === 4) && !XSL_WS.test($.data(ch))) { hasNonWsText = true; break; }
      }
      if (!hasNonWsText && firstEl && nsOf($.ns(firstEl)) === null && lc($.name(firstEl)) === 'html') {
        const htmlDoc = newDocument(HTMLDocument.prototype, { xml: false, type: out.mediaType || 'text/html', url: 'about:blank', quirks: false });
        const converted = xslConvertHtmlTree(frag, htmlDoc);
        return xslPopulateHtmlDocument(htmlDoc, converted, out);
      }
    }
    let rootEl = null, elemCount = 0;
    for (const ch of $.kids(frag, false)) {
      if ($.kind(ch) === 1) {
        if (!rootEl) rootEl = ch;
        elemCount++;
      }
    }
    if (elemCount > 1) return null;
    if (rootEl && (out.doctypePublic !== null || out.doctypeSystem !== null)) {
      const dt = own2($.create(10, $.name(rootEl)), xmlDoc);
      $.doctype(dt, out.doctypePublic || '', out.doctypeSystem || '');
      rawInsert(xmlDoc, dt, null);
    }
    for (const ch of $.kids(frag, false)) {
      const k = $.kind(ch);
      if (k === 3 || k === 4) continue;
      rawInsert(xmlDoc, ch, null);
    }
    xslMarkScripts(xmlDoc);
    return xmlDoc;
  } catch {
    return null;
  }
};

const checkXslt = t => {
  if (!t || typeof t !== 'object' || $.classOf(t) === 21 || !_hasOwn.call(t, XSLT_STATE)) throw new TypeError('Illegal invocation');
  return t[XSLT_STATE];
};

class XSLTProcessor {
  constructor() {
    hide(this, XSLT_STATE, { sheet: null, params: new Map() });
  }
  importStylesheet(style) {
    const st = checkXslt(this);
    need(1, arguments, "'importStylesheet' on 'XSLTProcessor'");
    if (!$.isNode(style)) throw new TypeError("Failed to execute 'importStylesheet' on 'XSLTProcessor': parameter 1 is not of type 'Node'.");
    try {
      st.sheet = xslCompile(style);
    } catch {
      st.sheet = null;
    }
  }
  transformToFragment(source, output) {
    const st = checkXslt(this);
    need(2, arguments, "'transformToFragment' on 'XSLTProcessor'");
    if (!$.isNode(source)) throw new TypeError("Failed to execute 'transformToFragment' on 'XSLTProcessor': parameter 1 is not of type 'Node'.");
    if (!$.isNode(output) || $.kind(output) !== 9) throw new TypeError("Failed to execute 'transformToFragment' on 'XSLTProcessor': parameter 2 is not of type 'Document'.");
    return xsltToFragment(st, source, output);
  }
  transformToDocument(source) {
    const st = checkXslt(this);
    need(1, arguments, "'transformToDocument' on 'XSLTProcessor'");
    if (!$.isNode(source)) throw new TypeError("Failed to execute 'transformToDocument' on 'XSLTProcessor': parameter 1 is not of type 'Node'.");
    return xsltToDocument(this, st, source);
  }
  setParameter(namespaceURI, localName, value) {
    const st = checkXslt(this);
    need(3, arguments, "'setParameter' on 'XSLTProcessor'");
    const ns = namespaceURI === null ? '' : str(namespaceURI);
    const name = str(localName);
    xslParamSet(st.params, ns, name, value);
  }
  getParameter(namespaceURI, localName) {
    const st = checkXslt(this);
    need(2, arguments, "'getParameter' on 'XSLTProcessor'");
    const ns = namespaceURI === null ? '' : str(namespaceURI);
    const name = str(localName);
    return xslParamGet(st.params, ns, name);
  }
  removeParameter(namespaceURI, localName) {
    const st = checkXslt(this);
    need(2, arguments, "'removeParameter' on 'XSLTProcessor'");
    const ns = namespaceURI === null ? '' : str(namespaceURI);
    const name = str(localName);
    xslParamDelete(st.params, ns, name);
  }
  clearParameters() {
    checkXslt(this).params.clear();
  }
  reset() {
    const st = checkXslt(this);
    st.sheet = null;
    st.params.clear();
  }
}
tag(XSLTProcessor, 'XSLTProcessor');
hide(XSLTProcessor.prototype, REALM_WIN, G);
hide(G, XSLT_REALM, { toFrag: xsltToFragment, toDoc: xsltToDocument });
