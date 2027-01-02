// ------------------------------------------------------------ ES modules
// $.module(text) compiles one; see compile_module_source for what it returns.
const moduleMap = new Map(); // type and URL -> module
const importMap = { imports: [], scopes: [], integrity: new Map() };
// Mappings of an earlier map stand; the longest comes first.
const hasMappingKey = (list, key) => {
  for (let i = 0; i < list.length; i++) if (list[i][0] === key) return true;
  return false;
};
const addMappings = (list, more) => { for (const m of more) if (!hasMappingKey(list, m[0])) list.push(m); list.sort((a, b) => b[0].length - a[0].length); };
const findScope = (scopes, prefix) => {
  for (let i = 0; i < scopes.length; i++) if (scopes[i][0] === prefix) return scopes[i];
  return undefined;
};
K.importMap = text => {
  const base = K.baseURL();
  const entries = o => Object.entries(o || {}).map(([k, v]) => [/^(\/|\.\.?\/)/.test(k) ? new URL(k, base).href : k, new URL(v, base).href]);
  try {
    const m = JSON.parse(text);
    addMappings(importMap.imports, entries(m.imports));
    for (const [k, v] of Object.entries(m.scopes || {})) {
      const prefix = new URL(k, base).href;
      let scope = findScope(importMap.scopes, prefix);
      if (!scope) importMap.scopes.push(scope = [prefix, []]);
      addMappings(scope[1], entries(v));
    }
    for (const [k, v] of Object.entries(m.integrity || {})) {
      const url = /^(\/|\.\.?\/)/.test(k) || parseURL(k) ? new URL(k, base).href : null;
      if (url && !importMap.integrity.has(url)) importMap.integrity.set(url, str(v));
    }
    importMap.scopes.sort(([a], [b]) => (a < b ? 1 : -1));
  } catch (e) { report(e); }
};
const mapped = (list, key) => {
  for (const [k, v] of list) if (k === key) return v;
  for (const [k, v] of list) if (k.endsWith('/') && key.startsWith(k)) return new URL(key.slice(k.length), v).href;
  return null;
};
let lastModOrigin = '';
const modBaseOrigin = base => {
  const lo = lastModOrigin;
  if (lo && base.startsWith(lo) && (base.length === lo.length || base.charCodeAt(lo.length) === 47)) return lo;
  const blen = base.length;
  let s = -1, scheme = '';
  if (blen >= 8 && base.charCodeAt(0) === 104) {
    if (base.startsWith('http://')) { s = 7; scheme = 'http'; }
    else if (base.startsWith('https://')) { s = 8; scheme = 'https'; }
  }
  if (s < 0) return '';
  let i = s, lbl = 0;
  while (i < blen) {
    const ch = base.charCodeAt(i);
    if (ch < 128 && (URL_CHAR_MASK[ch] & 1)) { lbl++; i++; }
    else if (ch === 46) { if (lbl === 0) return ''; lbl = 0; i++; }
    else break;
  }
  if (lbl === 0) return '';
  const hEnd = i;
  if (i < blen && base.charCodeAt(i) === 58) {
    const pStart = ++i;
    let pv = 0;
    while (i < blen) {
      const ch = base.charCodeAt(i);
      if (ch >= 48 && ch <= 57) { pv = pv * 10 + (ch - 48); i++; }
      else break;
    }
    const pd = i - pStart;
    if (pd < 1 || pd > 5 || pv > 65535 || base.charCodeAt(pStart) === 48) return '';
    if (pv === (scheme === 'http' ? 80 : 443)) return '';
  }
  if (i < blen && base.charCodeAt(i) !== 47) return '';
  if (!fastHostOk(base.slice(s, hEnd))) return '';
  const orig = i === blen ? base : base.slice(0, i);
  lastModOrigin = orig;
  return orig;
};
const fastCleanSpec = (spec, from) => {
  const len = spec.length;
  let i = from, prev = 47;
  while (i < len) {
    const ch = spec.charCodeAt(i);
    if (ch < 128 && (URL_CHAR_MASK[ch] & 2)) {
      if (ch === 46 && prev === 47) return false;
      prev = ch; i++;
    } else break;
  }
  if (i < len && spec.charCodeAt(i) === 63) {
    i++;
    while (i < len) {
      const ch = spec.charCodeAt(i);
      if (ch < 128 && (URL_CHAR_MASK[ch] & 4)) i++;
      else break;
    }
  }
  if (i < len && spec.charCodeAt(i) === 35) {
    i++;
    while (i < len) {
      const ch = spec.charCodeAt(i);
      if (ch < 128 && (URL_CHAR_MASK[ch] & 8)) i++;
      else break;
    }
  }
  return i === len;
};
const resolveModule = (spec, base) => {
  let url = null;
  if (typeof spec === 'string') {
    const len = spec.length;
    const c0 = len > 0 ? spec.charCodeAt(0) : -1;
    const c1 = len > 1 ? spec.charCodeAt(1) : -1;
    const rel = c0 === 47 || (c0 === 46 && (c1 === 47 || (c1 === 46 && spec.charCodeAt(2) === 47)));
    if (rel && typeof base === 'string') {
      if (c0 === 47 && (len === 1 || (c1 !== 47 && c1 !== 92))) {
        const orig = modBaseOrigin(base);
        if (orig && fastCleanSpec(spec, 1)) url = orig + spec;
      } else if (c0 === 46 && c1 === 47) {
        const orig = modBaseOrigin(base);
        if (orig && fastCleanSpec(spec, 2)) {
          const olen = orig.length, blen = base.length;
          if (blen === olen) {
            url = orig + '/' + spec.slice(2);
          } else {
            let bi = olen, bprev = 47, lastSlash = olen, ok = true;
            while (bi < blen) {
              const ch = base.charCodeAt(bi);
              if (ch === 63 || ch === 35) break;
              if (ch < 128 && (URL_CHAR_MASK[ch] & 2)) {
                if (ch === 46 && bprev === 47) { ok = false; break; }
                if (ch === 47) lastSlash = bi;
                bprev = ch; bi++;
              } else { ok = false; break; }
            }
            if (ok) url = base.slice(0, lastSlash + 1) + spec.slice(2);
          }
        }
      }
      if (url === null) {
        const rec = parseWithBaseRaw(spec, base);
        if (rec) url = hrefOf(rec);
      }
    } else if (!rel) {
      const rec = parseURL(spec);
      if (rec) url = hrefOf(rec);
    } else {
      try { url = new URL(spec, base).href; } catch {}
    }
  } else {
    try { url = new URL(spec, /^(\/|\.\.?\/)/.test(spec) ? base : undefined).href; } catch {}
  }
  if (importMap.scopes.length === 0 && importMap.imports.length === 0) {
    if (!url) throw new TypeError(`Failed to resolve module specifier "${spec}". Relative references must start with either "/", "./", or "../".`);
    return url;
  }
  const key = url ?? spec;
  for (const [prefix, list] of importMap.scopes) if (base === prefix || (prefix.endsWith('/') && base.startsWith(prefix))) { const hit = mapped(list, key); if (hit) return hit; }
  const hit = mapped(importMap.imports, key) ?? url;
  if (!hit) throw new TypeError(`Failed to resolve module specifier "${spec}". Relative references must start with either "/", "./", or "../".`);
  return hit;
};
K.resolveImport = resolveModule;
if (K._prejit) K._prejit.push(modBaseOrigin, fastCleanSpec, resolveModule, mapped);
// A late debugger attachment can inspect recent scripts without
// streaming page sources to the host during normal execution.
let watchingScripts = false, sourceUnits = 0, scriptSerial = 0;
const recentScripts = [];
const rememberScript = (text, url, line, isModule = false) => {
  if (text.length > 1048576) return;
  const entry = {text, url, line, isModule, serial: ++scriptSerial};
  recentScripts.push(entry);
  sourceUnits += text.length;
  if (sourceUnits > 1048576 || recentScripts.length > 256) {
    let drop = 0;
    const len = recentScripts.length;
    while (drop < len && (sourceUnits > 1048576 || len - drop > 128)) {
      sourceUnits -= recentScripts[drop++].text.length;
    }
    if (drop > 0) recentScripts.splice(0, drop);
  }
  if (watchingScripts) $.post('script', JSON.stringify(entry));
  return entry.serial;
};
// What an import from a script needs to know of it: its base URL, which is
// also the referrer, and the credentials and referrer policy it was fetched
// with. A module's own record does for that. The engine keeps the number of
// each script, twice its place here, plus one if its errors are muted.
const scriptHosts = [null];
const hostNumbers = new Map(); // the same, of classic scripts, by its text
const scriptHost = (url, { credentials, policy, nonce }, muted = false) => {
  const key = `${credentials} ${policy || ''} ${nonce || ''} ${url}`;
  let at = hostNumbers.get(key);
  if (at === undefined) hostNumbers.set(key, at = scriptHosts.push({ url, credentials, policy, nonce }) - 1);
  return 2 * at + (muted ? 1 : 0);
};
const PLAIN = { credentials: 'same-origin', policy: undefined };
const runningScript = () => scriptHosts[$.scriptHost() >> 1] || { url: K.baseURL(), ...PLAIN };
const newModule = (url, { credentials, policy, nonce, parsed } = PLAIN) => ({ url, credentials, policy, nonce, parsed, ready: false, threw: null, ns: Object.create(null, { [Symbol.toStringTag]: { value: 'Module' } }), reqs: [], deps: [], imports: [], exports: [], byName: null, stars: null, origins: null, starMap: null, starDone: false, body: null, async: false, linked: false, ran: false, failure: null, waiting: undefined, loaded: undefined, settled: false });
const isJsMime = e => e === 'text/javascript' || e === 'application/javascript' || /^(?:(?:text|application)\/(?:x-)?(?:java|ecma)script|text\/(?:javascript1\.[0-5]|jscript|livescript))$/.test(e);
const essenceOfCT = ct => {
  if (ct === null) return '';
  if (ct === 'text/javascript' || ct === 'text/javascript; charset=utf-8' || ct === 'text/javascript; charset=UTF-8' || ct === 'text/javascript;charset=utf-8') return 'text/javascript';
  if (ct === 'application/javascript' || ct === 'application/javascript; charset=utf-8' || ct === 'application/javascript; charset=UTF-8' || ct === 'application/javascript;charset=utf-8') return 'application/javascript';
  if (ct === 'application/wasm' || ct === 'application/json' || ct === 'text/css') return ct;
  return mimeOf({ list: [['content-type', ct]] })?.essence || '';
};
const mimeEssence = headers => {
  if (!headers) return '';
  let ct = null;
  for (let i = 0; i < headers.length; i++) {
    const pair = headers[i], k = pair[0];
    if (k.length === 12 && (k === 'content-type' || lc(k) === 'content-type')) {
      ct = ct === null ? pair[1] : ct + ', ' + pair[1];
    }
  }
  return essenceOfCT(ct);
};
const RP_TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]*$/;
const parseReferrerPolicyHeader = raw => {
  if (!raw) return undefined;
  const parts = raw.split(',').map(p => p.replace(/^[\t ]+|[\t ]+$/g, ''));
  if (parts.some(p => !RP_TOKEN.test(p))) return undefined;
  let policy;
  for (const p of parts) { const m = referrerPolicy(p); if (m) policy = m; }
  return policy;
};
const readModuleHeaders = headers => {
  let ct = null, rpRaw = null;
  if (headers) {
    for (let i = 0; i < headers.length; i++) {
      const pair = headers[i], k = pair[0], kl = k.length;
      if (kl === 12 && (k === 'content-type' || lc(k) === 'content-type')) {
        ct = ct === null ? pair[1] : ct + ', ' + pair[1];
      } else if (kl === 15 && (k === 'referrer-policy' || lc(k) === 'referrer-policy')) {
        rpRaw = rpRaw === null ? pair[1] : rpRaw + ',' + pair[1];
      }
    }
  }
  return [essenceOfCT(ct), parseReferrerPolicyHeader(rpRaw)];
};
const moduleMimeOk = (e, type) => {
  if (type === 'text') return true;
  if (!e) return false;
  if (type === '%source') return e === 'application/wasm';
  if (type === 'json') return e === 'application/json' || e === 'text/json' || e.endsWith('+json');
  if (type === 'css') return e === 'text/css';
  return isJsMime(e) || (type === undefined && e === 'application/wasm');
};
const wasmSources = new Map(); // url -> WebAssembly.Module
const wasmReserved = s => s.startsWith('wasm:') || s.startsWith('wasm-js:');
const compileWasmESM = (url, body) => {
  let mod = wasmSources.get(url);
  if (!mod) {
    // The policy was asked about its address, as for any script.
    K.wasmLoads = true;
    try {
      mod = new G.WebAssembly.Module(unpack(body), {
        builtins: ['js-string'],
        importedStringConstants: 'wasm:js/string-constants',
      });
    } finally { K.wasmLoads = false; }
    wasmSources.set(url, mod);
  }
  return mod;
};
const noopModuleBody = () => {};
const makeConstModule = v => () => [noopModuleBody, () => v];
const rememberModuleScript = (s, u, l) => rememberScript(s, u, l, true);
const fillWasmModule = (m, text) => {
  const mod = compileWasmESM(m.url, text);
  const imps = G.WebAssembly.Module.imports(mod);
  const exps = G.WebAssembly.Module.exports(mod);
  for (let i = 0; i < imps.length; i++) {
    const imp = imps[i];
    if (wasmReserved(imp.module) || wasmReserved(imp.name)) {
      throw new G.WebAssembly.LinkError(`Reserved WebAssembly ESM import name: "${imp.module}" "${imp.name}"`);
    }
  }
  for (let i = 0; i < exps.length; i++) {
    const exp = exps[i];
    if (wasmReserved(exp.name)) {
      throw new G.WebAssembly.LinkError(`Reserved WebAssembly ESM export name: "${exp.name}"`);
    }
  }
  m.isWasm = true;
  m.wasmMod = mod;
  m.wasmImports = imps;
  m.wasmExports = exps;
  const depOrder = [];
  const depIdx = new Map();
  for (let i = 0; i < imps.length; i++) {
    const modName = imps[i].module;
    if (!depIdx.has(modName)) {
      depIdx.set(modName, depOrder.length);
      depOrder.push(modName);
    }
  }
  const reqs = new Array(depOrder.length * 2);
  const deps = new Array(depOrder.length);
  for (let i = 0; i < depOrder.length; i++) {
    const spec = depOrder[i];
    reqs[i * 2] = spec;
    reqs[i * 2 + 1] = undefined;
    deps[i] = fetchModule(resolveModule(spec, m.url), undefined, m);
  }
  const imports = new Array(imps.length * 2);
  for (let i = 0; i < imps.length; i++) {
    imports[i * 2] = depIdx.get(imps[i].module);
    imports[i * 2 + 1] = imps[i].name;
  }
  const exports = new Array(exps.length * 3);
  for (let i = 0; i < exps.length; i++) {
    exports[i * 3] = exps[i].name;
    exports[i * 3 + 1] = -1;
    exports[i * 3 + 2] = null;
  }
  m.reqs = reqs;
  m.imports = imports;
  m.exports = exports;
  m.deps = deps;
};
const fillModule = (m, text, type, essence) => {
  try {
    if (type === '%source') {
      const mod = compileWasmESM(m.url, text);
      m.sourcePhase = true;
      m.ns = mod;
      m.linked = true;
      m.starDone = true;
      m.ran = true;
      return;
    }
    if (type === undefined && essence === 'application/wasm') {
      fillWasmModule(m, text);
      return;
    }
    if (type === 'json') { m.at = [m.url, 1, 1]; const v = JSON.parse(text); m.exports = ['default', -1, null]; m.make = makeConstModule(v); return; }
    if (type === 'text') { m.exports = ['default', -1, null]; m.make = makeConstModule(text); return; }
    if (type === 'css') { const v = new G.CSSStyleSheet({ baseURL: m.url }); v.replaceSync(text); m.exports = ['default', -1, null]; m.make = makeConstModule(v); return; }
    const res = $.module(text, m.url, m.line || 1, rememberModuleScript, 2 * (scriptHosts.push(m) - 1));
    m.make = res[0];
    const reqs = m.reqs = res[1];
    m.imports = res[2];
    m.exports = res[3];
    m.async = res[4];
    const nDeps = reqs.length >> 1;
    const deps = new Array(nDeps);
    for (let i = 0; i < nDeps; i++) {
      deps[i] = fetchModule(resolveModule(reqs[i * 2], m.url), reqs[i * 2 + 1], m);
    }
    m.deps = deps;
  } catch (e) { m.failure = { e, at: m.at }; }
};
const MODULE_ACCEPT = { json: 'application/json,*/*;q=0.5', css: 'text/css,*/*;q=0.1', text: 'text/plain,*/*;q=0.5' };
const MODULE_DEST = { json: 'json', css: 'style', text: 'text' };
// The last policy a response names that there is.
const policyOf = headers => {
  let raw = null;
  for (const [k, v] of headers || []) if (lc(k) === 'referrer-policy') raw = raw === null ? v : raw + ',' + v;
  return parseReferrerPolicyHeader(raw);
};
const moduleRequest = (url, type, by, integrity) => ({ kind: 'module', url, method: 'GET', headers: MODULE_ACCEPT[type] ? [['accept', MODULE_ACCEPT[type]]] : [], body: null, mode: 'cors', credentials: by.credentials, policy: by.policy, referrer: by.url && /^https?:/.test(by.url) ? by.url : undefined, integrity: integrity || '', dest: MODULE_DEST[type] || 'script' });
// `by` is the module or script that asks for it, or for one that a script
// element names, the options of that. Only those have an integrity of their own.
const moduleFetchFailure = url => ({ e: new TypeError(`Failed to fetch dynamically imported module: ${url}`), fetch: true });
const finishModuleLoad = (m, key, url, type, r, done) => {
  const hdr = readModuleHeaders(r.headers), essence = hdr[0];
  if (r.error || r.status >= 400 || !moduleMimeOk(essence, type)) { m.failure = moduleFetchFailure(url); moduleMap.delete(key); }
  else {
    if (r.redirected && r.url) m.url = r.url;
    if (hdr[1]) m.policy = hdr[1];
    fillModule(m, r.body || '', type, essence);
  }
  m.settled = true;
  done();
};
const fetchModule = (url, type, by = PLAIN, integrity = importMap.integrity.get(url), checked = false) => {
  type = type ?? undefined;
  if (type !== undefined && type !== '%source' && type !== 'json' && type !== 'text' && (type !== 'css' || !G.CSSStyleSheet)) throw new TypeError(`'${type}' is not a valid module type.`);
  const key = (type || '') + ' ' + url;
  let m = moduleMap.get(key);
  if (m) return m;
  const early = outside, rule = type === 'css' ? 'style' : type === 'json' || type === 'text' ? 'connect' : 'script';
  if (!checked && !(early ? outsideAllows(url) : allowed(null, rule, url, by.parsed, { nonce: by.nonce || '', integrity: integrity || '' }))) { m = newModule(url); m.failure = moduleFetchFailure(url); return m; }
  moduleMap.set(key, m = newModule(url, by));
  m.loaded = new Promise(done => loadURL({ ...moduleRequest(url, type, by, integrity), checked: true, rule, outside: !!early, creator: K.importsAhead, nonce: by.nonce || '', parsed: by.parsed }, r => finishModuleLoad(m, key, url, type, r, done)));
  return m;
};
const inlineModule = (text, line, options) => { const m = newModule(K.baseURL(), options); m.line = line; fillModule(m, text); return m; };
// Synchronous helpers for loadGraph so all graph walking, linking, star-export
// resolution, and binding validation execute in JIT-compiled code rather than
// inside an async function.
const scanPendingLoads = (root, visited, watching) => {
  if (root.ready || visited.has(root)) return null;
  if (root.loaded && !root.settled) {
    if (watching.has(root)) return null;
    watching.add(root);
    return [root];
  }
  let pending = null;
  const stack = [root];
  while (stack.length > 0) {
    const x = stack.pop();
    if (x.ready || visited.has(x)) continue;
    if (x.loaded && !x.settled) {
      if (!watching.has(x)) { watching.add(x); (pending ||= []).push(x); }
      continue;
    }
    visited.add(x);
    if (x.failure?.fetch) throw x.failure;
    const deps = x.deps;
    for (let i = deps.length - 1; i >= 0; i--) {
      const d = deps[i];
      if (!d.ready && !visited.has(d)) stack.push(d);
    }
  }
  return pending;
};
const onGraphNodeLoaded = (st, x) => {
  if (st.done) return;
  try {
    const more = scanPendingLoads(x, st.visited, st.watching);
    if (more) watchGraphNodes(st, more);
  } catch (e) {
    st.done = true;
    st.reject(e);
    return;
  }
  if (--st.left === 0) { st.done = true; st.resolve(); }
};
const makeGraphNodeThen = (st, x) => () => onGraphNodeLoaded(st, x);
const watchGraphNodes = (st, nodes) => {
  for (let i = 0; i < nodes.length; i++) {
    const x = nodes[i];
    st.left++;
    x.loaded.then(makeGraphNodeThen(st, x));
  }
};
const waitGraphLoads = (initial, visited, watching) => new Promise((resolve, reject) => {
  watchGraphNodes({ visited, watching, resolve, reject, left: 0, done: false }, initial);
});
const visitModuleOrder = (x, seen, order, fresh) => {
  if (x.ready || seen.has(x)) return;
  seen.add(x);
  if (x.failure) throw x.failure;
  const deps = x.deps;
  for (let i = 0; i < deps.length; i++) visitModuleOrder(deps[i], seen, order, fresh);
  order.push(x);
  if (!x.linked) fresh.push(x);
};
const runWasmBody = x => {
  const importObj = Object.create(null);
  for (let i = 0; i < x.deps.length; i++) {
    const spec = x.reqs[i * 2], dep = x.deps[i];
    importObj[spec] = dep.isWasm ? dep.wasmInst.exports : dep.ns;
  }
  x.wasmInst = new G.WebAssembly.Instance(x.wasmMod, importObj);
  K.wasmNSInst?.set(x.ns, x.wasmInst);
};
const makeWasmBody = x => () => runWasmBody(x);
const readWasmExport = (x, name, kind) => {
  if (!x.wasmInst) throw new ReferenceError(`Cannot access '${name}' before initialization`);
  const val = x.wasmInst.exports[name];
  if (kind === 'global') {
    if (K.wasmGlobalIsV128?.(val)) throw new ReferenceError(`Cannot access v128 global export '${name}'`);
    return val.value;
  }
  return val;
};
const makeWasmExportGetter = (x, name, kind) => () => readWasmExport(x, name, kind);
const linkWasmModule = x => {
  x.names = new Map();
  x.body = makeWasmBody(x);
  for (let ei = 0; ei < x.wasmExports.length; ei++) {
    const exp = x.wasmExports[ei];
    x.names.set(exp.name, makeWasmExportGetter(x, exp.name, exp.kind));
  }
};
const makeDepNsGetter = (x, dep) => () => x.deps[dep].ns;
const makeDepExportGetter = (x, dep, imported) => () => x.deps[dep].ns[imported];
const makeFromNsGetter = mod => () => mod.ns;
const linkFreshModule = x => {
  x.linked = true;
  if (x.isWasm) { linkWasmModule(x); return; }
  const at = x.url, make = x.make, meta = Object.create(null);
  meta.url = at;
  meta.resolve = { resolve(s) { return resolveModule(str(s), at); } }.resolve;
  const getX = () => x, impFn = importer(getX), srcImpFn = sourceImporter(getX);
  const deps = x.deps, dlen = deps.length;
  let made;
  if (dlen === 0) made = make(meta, impFn, srcImpFn);
  else if (dlen === 1) made = make(meta, impFn, srcImpFn, deps[0].ns);
  else if (dlen === 2) made = make(meta, impFn, srcImpFn, deps[0].ns, deps[1].ns);
  else if (dlen === 3) made = make(meta, impFn, srcImpFn, deps[0].ns, deps[1].ns, deps[2].ns);
  else if (dlen === 4) made = make(meta, impFn, srcImpFn, deps[0].ns, deps[1].ns, deps[2].ns, deps[3].ns);
  else {
    const args = new Array(dlen + 3);
    args[0] = meta; args[1] = impFn; args[2] = srcImpFn;
    for (let i = 0; i < dlen; i++) args[i + 3] = deps[i].ns;
    made = make.apply(undefined, args);
  }
  x.body = made[0];
  let g = 1;
  const names = x.names = new Map(); // what each export reads
  const exps = x.exports;
  for (let i = 0; i < exps.length; i += 3) {
    const name = exps[i];
    if (name !== null) {
      const dep = exps[i + 1], imported = exps[i + 2];
      names.set(name, dep < 0 ? made[g++] : imported === null ? makeDepNsGetter(x, dep) : makeDepExportGetter(x, dep, imported));
    }
  }
};
const addStarEntry = (x, merged, name, orig) => {
  if (!orig || name === 'default' || x.byName.has(name)) return;
  const prev = merged.get(name);
  if (prev === undefined) merged.set(name, orig);
  else if (prev !== CLASH && (orig === CLASH || prev[0] !== orig[0] || prev[1] !== orig[1])) merged.set(name, CLASH);
};
const mergeStarExports = x => {
  if (!x.byName) prepExports(x);
  const stars = x.stars;
  if (!stars) { x.starDone = true; return; }
  let allDone = true;
  for (let si = 0; si < stars.length; si++) {
    if (!stars[si].starDone) { allDone = false; break; }
  }
  if (allDone) {
    const merged = new Map();
    for (let si = 0; si < stars.length; si++) {
      const d = stars[si], de = d.exports;
      for (let i = 0; i < de.length; i += 3) {
        const name = de[i];
        if (name === null || name === 'default') continue;
        const dep = de[i + 1], imported = de[i + 2];
        const orig = dep < 0 ? [d, name] : imported === null ? [d.deps[dep], null] : resolveExport(d.deps[dep], imported);
        addStarEntry(x, merged, name, orig);
      }
      if (d.starMap) for (const [name, orig] of d.starMap) addStarEntry(x, merged, name, orig);
    }
    x.starMap = merged;
    x.starDone = true;
    for (const [name, from] of merged) {
      if (from === CLASH) continue;
      x.names.set(name, from[1] === null ? makeFromNsGetter(from[0]) : from[0].names.get(from[1]));
    }
  } else {
    for (const name of starNames(x)) {
      if (x.names.has(name)) continue;
      const from = resolveExport(x, name);
      if (!from || from === CLASH) continue;
      x.names.set(name, from[1] === null ? makeFromNsGetter(from[0]) : from[0].names.get(from[1]));
    }
  }
};
const finalizeFreshModule = x => {
  // Flatten direct re-export chains to the originating leaf getter so the JIT can inline live env loads.
  let hasStar = false;
  const exps = x.exports;
  for (let i = 0; i < exps.length; i += 3) {
    const name = exps[i];
    if (name === null) { hasStar = true; continue; }
    const dep = exps[i + 1], imported = exps[i + 2];
    if (dep < 0 || imported === null) continue;
    const orig = exportOrigin(x.deps[dep], imported);
    if (!orig && !x.deps[dep].sourcePhase) x.names.delete(name); // see below
    if (orig && orig[1] !== null && orig[0].names) {
      const leaf = orig[0].names.get(orig[1]);
      if (leaf) x.names.set(name, leaf);
    }
  }
  if (hasStar) mergeStarExports(x);
  else x.starDone = true;
  $.defineModuleNS(x.ns, x.names);
};
const validateModuleBindings = order => {
  for (let oi = 0; oi < order.length; oi++) {
    const x = order[oi];
    const exps = x.exports;
    for (let i = 0; i < exps.length; i += 3) {
      const dep = exps[i + 1];
      if (dep < 0 || exps[i] === null) continue;
      const name = exps[i + 2];
      if (name === null || name in x.deps[dep].ns) continue;
      const from = `The requested module '${x.reqs[dep * 2]}' `;
      throw { e: new SyntaxError(from + (resolveExport(x.deps[dep], name) === CLASH ? `contains conflicting star exports for name '${name}'` : `does not provide an export named '${name}'`)) };
    }
    const imps = x.imports;
    for (let i = 0; i < imps.length; i += 2) {
      const dep = imps[i], name = imps[i + 1];
      if (name === null || name in x.deps[dep].ns) continue;
      const from = `The requested module '${x.reqs[dep * 2]}' `;
      throw { e: new SyntaxError(from + (resolveExport(x.deps[dep], name) === CLASH ? `contains conflicting star exports for name '${name}'` : `does not provide an export named '${name}'`)) };
    }
  }
  for (let oi = 0; oi < order.length; oi++) order[oi].ready = true;
};
const linkModuleGraph = m => {
  const order = [], fresh = [], seen = new Set(); // each after what it imports
  visitModuleOrder(m, seen, order, fresh);
  for (let fi = 0; fi < fresh.length; fi++) linkFreshModule(fresh[fi]);
  for (let fi = 0; fi < fresh.length; fi++) finalizeFreshModule(fresh[fi]);
  validateModuleBindings(order);
};
// Waits for a module and everything it imports, then links them. What went
// wrong is thrown as {e}, with `fetch` if some of it could not be had. That
// comes before any mistake in the source, and that before a missing export.
const loadGraph = async m => {
  if (m.ready) return;
  const visited = new Set(), watching = new Set();
  const pending = scanPendingLoads(m, visited, watching);
  if (pending) await waitGraphLoads(pending, visited, watching);
  linkModuleGraph(m);
};
// Where a name that a module exports is from: [module, name], with null for
// all of that module. null if there is none, and CLASH if two `export *`
// disagree. A named re-export may itself refer to a star export, so this
// remembers both the module and the name: an alias can come back to a module.
// Modules keep the answers. One that was cut short by coming back to an OPEN
// question may lack a part, so unless the walk began there it is asked again.
const CLASH = {}, OPEN = {};
const exportWalk = { on: false, cut: false, unsure: [] };
const prepExports = m => {
  const byName = new Map();
  let stars = null, starSet = null;
  const exps = m.exports;
  for (let i = 0; i < exps.length; i += 3) {
    const name = exps[i];
    if (name === null) {
      const d = m.deps[exps[i + 1]];
      if (d !== m) {
        if (!stars) stars = [d];
        else if (starSet) { if (!starSet.has(d)) { starSet.add(d); stars.push(d); } }
        else if (!stars.includes(d)) {
          stars.push(d);
          if (stars.length === 16) starSet = new Set(stars);
        }
      }
    } else {
      byName.set(name, i);
    }
  }
  m.byName = byName;
  m.stars = stars;
};
const resolveExport = (m, name) => {
  if (!m.byName) prepExports(m);
  const named = m.byName.get(name);
  if (named !== undefined) {
    const dep = m.exports[named + 1], imported = m.exports[named + 2];
    if (dep < 0) return [m, name];
    if (imported === null) return [m.deps[dep], null];
  } else {
    if (name === 'default' || !m.stars) return null;
    if (m.starDone) return m.starMap.get(name) ?? null;
  }
  const origins = m.origins || (m.origins = new Map()), walk = exportWalk;
  const known = origins.get(name);
  if (known === OPEN) { walk.cut = true; return null; }
  if (known !== undefined) return known;
  origins.set(name, OPEN);
  const { on, cut } = walk;
  walk.on = true;
  walk.cut = false;
  const found = findExport(m, name, named);
  walk.on = on;
  if (on && walk.cut) walk.unsure.push([m, name]);
  else origins.set(name, found);
  walk.cut = on && (walk.cut || cut);
  if (!on) while (walk.unsure.length) { const [d, n] = walk.unsure.pop(); d.origins.delete(n); }
  return found;
};
const findExport = (m, name, named) => {
  if (named !== undefined) return resolveExport(m.deps[m.exports[named + 1]], m.exports[named + 2]);
  let found = null;
  for (let i = 0; i < m.stars.length; i++) {
    const origin = resolveExport(m.stars[i], name);
    if (origin === CLASH) return CLASH;
    if (origin && found && (origin[0] !== found[0] || origin[1] !== found[1])) return CLASH;
    found ||= origin;
  }
  return found;
};
const exportOrigin = (m, name) => { const r = resolveExport(m, name); return r === CLASH ? null : r; };
// The names that `export *` may bring in.
const starNames = (m, names = new Set(), seen = new Set([m])) => {
  const exps = m.exports;
  for (let i = 0; i < exps.length; i += 3) {
    if (exps[i] === null) {
      const d = m.deps[exps[i + 1]];
      if (!seen.has(d)) {
        seen.add(d);
        const de = d.exports;
        for (let j = 0; j < de.length; j += 3) {
          const n = de[j];
          if (n !== null && n !== 'default') names.add(n);
        }
        starNames(d, names, seen);
      }
    }
  }
  return names;
};
// Runs a linked module after those it imports. Returns a promise when any of
// them awaits at its top level.
const moduleFailed = (m, e) => { m.threw = { e }; m.waiting = undefined; throw e; };
const awaitModule = (m, waits) => {
  const p = waits ? Promise.all(waits).then(() => m.body()) : m.waiting;
  m.waiting = p.then(() => { m.waiting = undefined; }, e => moduleFailed(m, e));
  return m.waiting;
};
const evalModule = m => {
  if (m.ran) { if (m.threw) throw m.threw.e; return m.waiting; }
  m.ran = true;
  try {
    const deps = m.deps;
    let waits = null;
    for (let i = 0; i < deps.length; i++) {
      const w = evalModule(deps[i]);
      if (w) (waits ||= []).push(w);
    }
    if (waits) return awaitModule(m, waits);
    const r = m.body();
    if (m.async && r) { m.waiting = r; return awaitModule(m, null); }
    return m.waiting;
  } catch (e) { moduleFailed(m, e); }
};
const runModule = m => { try { return evalModule(m); } catch (e) { return Promise.reject(e); } };
if (K._prejit) {
  K._prejit.push(prepExports, resolveExport, findExport, exportOrigin, starNames, moduleFetchFailure, finishModuleLoad, fetchModule, scanPendingLoads, onGraphNodeLoaded, makeGraphNodeThen, makeGraphNodeThen(null, null), watchGraphNodes, waitGraphLoads, visitModuleOrder, runWasmBody, makeWasmBody, readWasmExport, makeWasmExportGetter, linkWasmModule);
  K._prejit.push(makeDepNsGetter, makeDepExportGetter, makeFromNsGetter, linkFreshModule, addStarEntry, mergeStarExports, finalizeFreshModule, validateModuleBindings, linkModuleGraph, isJsMime, essenceOfCT, mimeEssence, readModuleHeaders, moduleMimeOk, policyOf, newModule, moduleRequest, rememberScript, rememberModuleScript, fillModule, fillWasmModule, awaitModule, evalModule, runModule, moduleFailed);
}
// import() for the code of a script.
// What a module script's element runs at once writes nothing.
const writeless = f => { const q = K.quiet; K.quiet = true; try { return f(); } finally { K.quiet = q; } };
// Cached evaluation failures wrap the original thrown value, even 0 or null.
// A failed request is a different error for each import().
const rethrowModuleFailure = f => { throw f?.fetch ? new TypeError(f.e.message) : f && Object.hasOwn(f, 'e') ? f.e : f; };
const importer = script => async (spec, o) => {
  const by = script();
  spec = str(spec);
  const objectLike = v => v !== null && (typeof v === 'object' || typeof v === 'function');
  if (o !== undefined && !objectLike(o)) throw new TypeError('The second argument of import() must be an object');
  const w = o?.with;
  let type;
  if (w !== undefined) {
    if (!objectLike(w)) throw new TypeError("The 'options' argument's 'with' property must be an object");
    // Snapshot enumerable own attributes once. Reading w.type again would
    // invoke an accessor twice or include a non-enumerable/inherited value.
    let invalid, nonString = false;
    for (const key of Object.keys(w)) {
      const value = w[key];
      // A later getter can throw before attribute values are validated.
      if (typeof value !== 'string') nonString = true;
      if (key === 'type') type = value;
      else invalid ??= key;
    }
    if (nonString) throw new TypeError('Import attribute value must be a string');
    if (invalid !== undefined) throw new TypeError(`Invalid attribute key "${invalid}".`);
  }
  // Coercion and attribute access precede the host check. Never start a load.
  if (K.inServiceWorker) throw new TypeError('Dynamic import is disallowed in service workers');
  const m = fetchModule(resolveModule(spec, by.url), type, policies.length ? { ...by, parsed: false } : by);
  // A rejected import alone cannot distinguish loading, linking and
  // evaluation. Report the boundary without changing the promise chain.
  if (watchingScripts) {
    await loadGraph(m).catch(failure => {
      let phase = 'resolution';
      if (failure?.fetch) phase = 'fetch';
      $.post('modulePhase', JSON.stringify({url:m.url, phase}));
      rethrowModuleFailure(failure);
    });
    $.post('modulePhase', JSON.stringify({url:m.url, phase:'evaluation'}));
  } else await loadGraph(m).catch(rethrowModuleFailure);
  await runModule(m);
  return m.ns;
};
const sourceImporter = script => async spec => {
  const by = script();
  if (K.inServiceWorker) throw new TypeError('Dynamic import is disallowed in service workers');
  spec = str(spec);
  const m = fetchModule(resolveModule(spec, by.url), '%source', policies.length ? { ...by, parsed: false } : by);
  await loadGraph(m).catch(rethrowModuleFailure);
  return m.ns;
};
Object.defineProperty(K, '%import', { value: importer(runningScript) });
Object.defineProperty(K, '%import_source', { value: sourceImporter(runningScript) });
K.fetchModule = fetchModule;
K.reportModulePhase = (url, phase) => { if (watchingScripts) $.post('modulePhase', JSON.stringify({url, phase})); };
