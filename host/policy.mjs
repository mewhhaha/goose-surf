// Who may show a document in a frame, by the policies that it came with.
// Everything else that policies say is up to the page itself.
const matches = (source, origin, self) => {
  let u;
  try { u = new URL(origin); } catch { return false; }
  const own = self.protocol;
  const fits = (asked, scheme) => asked === scheme || (asked === 'http:' && scheme === 'https:');
  if (source === '*') return /^https?:$/.test(u.protocol);
  if (source.toLowerCase() === "'self'") return u.origin === self.origin || (u.hostname === self.hostname && fits(own, u.protocol) && !u.port && !self.port);
  if (/^[a-z][a-z0-9+.-]*:$/i.test(source)) return fits(source.toLowerCase(), u.protocol);
  const m = /^(?:([a-z][a-z0-9+.-]*:)\/\/)?(\*|(?:\*\.)?[^/:'*]+|\[[0-9a-f:.]+\])(?::(\d+|\*))?(?:\/.*)?$/i.exec(source);
  if (!m) return false;
  const [, scheme, host, port] = m, name = host.toLowerCase();
  if (!fits(scheme ? scheme.toLowerCase() : own, u.protocol)) return false;
  if (name !== '*' && (name.startsWith('*.') ? !u.hostname.endsWith(name.slice(1)) : u.hostname !== name)) return false;
  const usual = u.protocol === 'https:' ? '443' : '80', there = u.port || usual;
  return port === '*' || (port ? port === there || (port === '80' && there === '443') : there === usual);
};
const directive = (text, name) => {
  for (const part of text.split(';')) {
    const [key, ...list] = part.trim().split(/[\t\n\f\r ]+/);
    if (key.toLowerCase() === name) return list;
  }
  return null;
};
// Does this X-Frame-Options, perhaps of several headers, keep the document out?
export const frameOptionsRefuse = (text, url, frame) => {
  const said = new Set(text.split(',').map(v => v.trim().toLowerCase())), { origin } = new URL(url);
  const known = ['deny', 'sameorigin', 'allowall'].filter(v => said.has(v));
  if (said.size > 1) return known.length > 0;
  if (known[0] === 'sameorigin') for (let f = frame.parent; f; f = f.parent) if (f.origin !== origin) return true;
  return known[0] === 'deny';
};
// The policies among these that an ancestor of the frame breaks.
export const ancestorsRefuse = (policies, url, frame) => {
  const self = new URL(url), broken = [];
  for (const { text, report } of policies) for (const one of text.split(',')) {
    const list = directive(one, 'frame-ancestors');
    if (!list) continue;
    for (let f = frame.parent; f; f = f.parent) if (!list.some(s => matches(s, f.origin, self))) { broken.push({ text: one.trim(), report }); break; }
  }
  return broken;
};
// Where such a policy wants to be told of it, and what. Nothing in it says
// who the ancestor is.
export const ancestorReport = ({ text, report }, url, status, endpoints) => {
  const u = new URL(url);
  u.hash = u.username = u.password = '';
  const said = { documentURL: u.href, disposition: report ? 'report' : 'enforce', effectiveDirective: 'frame-ancestors', blockedURL: u.href, originalPolicy: text, referrer: '', sample: '', statusCode: status };
  const [name] = directive(text, 'report-to') ?? [];
  if (name) {
    const m = [...endpoints.matchAll(/(?:^|,)[\t ]*([a-z*][a-z0-9_.*-]*)[\t ]*=[\t ]*"([^"\\]*)"/gi)].find(m => m[1] === name);
    return m && URL.canParse(m[2], url) ? [{ to: new URL(m[2], url).href, type: 'application/reports+json', body: [{ age: 0, type: 'csp-violation', url: u.href, body: { ...said, lineNumber: null, columnNumber: null, sourceFile: null } }] }] : [];
  }
  return (directive(text, 'report-uri') ?? []).filter(to => URL.canParse(to, url)).map(to => ({ to: new URL(to, url).href, type: 'application/csp-report', body: { 'csp-report': {
    'document-uri': u.href, referrer: '', 'violated-directive': 'frame-ancestors', 'effective-directive': 'frame-ancestors', 'original-policy': text,
    disposition: said.disposition, 'blocked-uri': u.href, 'status-code': status, 'script-sample': '' } } }));
};

// The csp attribute of an iframe: the policy that a page wants of what it
// shows. What comes must have one that is no looser, or let itself be given it.
const SPACE = /[\t\n\f\r ]+/;
const SCRIPTED = ['script-src', 'script-src-elem', 'script-src-attr'], STYLED = ['style-src', 'style-src-elem', 'style-src-attr'];
const FALLS = {
  'script-src-elem': ['script-src', 'default-src'], 'script-src-attr': ['script-src', 'default-src'], 'style-src-elem': ['style-src', 'default-src'], 'style-src-attr': ['style-src', 'default-src'],
  'worker-src': ['child-src', 'script-src', 'default-src'], 'frame-src': ['child-src', 'default-src'],
  ...Object.fromEntries(['child-src', 'connect-src', 'font-src', 'img-src', 'manifest-src', 'media-src', 'object-src', 'script-src', 'style-src'].map(x => [x, ['default-src']])),
};
const LISTED = new Set([...Object.keys(FALLS), 'default-src', 'base-uri', 'form-action', 'frame-ancestors']);
const readDirectives = text => {
  const said = new Map();
  for (const part of text.split(';')) {
    const [name, ...list] = part.trim().split(SPACE);
    if (name && !said.has(name.toLowerCase())) said.set(name.toLowerCase(), list);
  }
  return said;
};
const readPolicies = policies => policies.filter(p => !p.report).flatMap(p => p.text.split(',')).filter(t => t.trim()).map(readDirectives);
// Is it one that may be sent along with the request?
const wellFormed = text => text.length <= 4096 && /^[\t\x20-\x7e]*$/.test(text) && !text.includes(',') &&
  text.split(';').every(d => { const name = d.trim().split(SPACE)[0].toLowerCase(); return /^[a-z0-9-]*$/.test(name) && name !== 'report-uri' && name !== 'report-to'; });
const USUAL_PORT = { http: '80', https: '443', ws: '80', wss: '443', ftp: '21' };
// {scheme, host, port, path}, with nothing in what a source doesn't say.
const readSource = (text, self) => {
  if (text.toLowerCase() === "'self'") return { scheme: self.protocol.slice(0, -1), host: self.hostname, port: self.port, path: '' };
  if (/^[a-z][a-z0-9+.-]*:$/i.test(text)) return { scheme: text.slice(0, -1).toLowerCase(), host: null, port: '', path: '' };
  const m = /^(?:([a-z][a-z0-9+.-]*):\/\/)?(\*|(?:\*\.)?[^/:'*?#]+|\[[0-9a-f:.]+\])(?::(\d+|\*))?(\/[^?#]*)?$/i.exec(text);
  return m && { scheme: (m[1] || self.protocol.slice(0, -1)).toLowerCase(), host: m[2].toLowerCase(), port: m[3] || '', path: m[4] || '' };
};
const schemeCovers = (a, b) => a === b || (a === 'http' && b === 'https') || (a === 'ws' && b === 'wss');
const hostCovers = (a, b) => a === b || (a[0] === '*' && b.endsWith(a.slice(1)));
const usualPort = s => s.port === '' || s.port === USUAL_PORT[s.scheme];
const portCovers = (a, b) => a.port === '*' || a.port === b.port && (a.port !== '' || usualPort(b)) || b.port !== '*' && usualPort(a) && usualPort(b);
const pathCovers = (a, b) => a === '' || a === '/' || a === b || (a.endsWith('/') && b.startsWith(a));
const covers = (a, b) => schemeCovers(a.scheme, b.scheme) && (a.host === null || b.host !== null && hostCovers(a.host, b.host) && portCovers(a, b) && pathCovers(a.path, b.path));
// What both of two sources let through, or null.
const both = (a, b) => {
  const scheme = schemeCovers(a.scheme, b.scheme) ? b.scheme : schemeCovers(b.scheme, a.scheme) ? a.scheme : null;
  if (!scheme) return null;
  if (a.host === null) return { ...b, scheme };
  if (b.host === null) return { ...a, scheme };
  const host = hostCovers(a.host, b.host) ? b.host : hostCovers(b.host, a.host) ? a.host : null;
  const port = portCovers(a, b) ? b.port : portCovers(b, a) ? a.port : null;
  const path = pathCovers(a.path, b.path) ? b.path : pathCovers(b.path, a.path) ? a.path : null;
  return host === null || port === null || path === null ? null : { scheme, host, port, path };
};
const readList = (list, self, name) => {
  const has = word => list.some(s => s.toLowerCase() === word);
  const out = {
    sources: [], nonces: list.filter(s => /^'nonce-.+'$/i.test(s)).map(s => s.slice(7, -1)), hashes: list.filter(s => /^'sha(?:256|384|512)-.+'$/i.test(s)).map(s => s.replace(/^'sha\d+/i, x => x.toLowerCase())),
    inline: has("'unsafe-inline'"), eval: has("'unsafe-eval'"), wasm: has("'wasm-unsafe-eval'"), unsafeHashes: has("'unsafe-hashes'"),
    dynamic: SCRIPTED.includes(name) && has("'strict-dynamic'"),
  };
  out.keyed = out.nonces.length > 0 || out.hashes.length > 0;
  for (const s of list) {
    if (s === '*') { for (const scheme of new Set(['ftp', 'ws', 'http', self.protocol.slice(0, -1)])) out.sources.push({ scheme, host: null, port: '', path: '' }); continue; }
    const source = (s[0] !== "'" || s.toLowerCase() === "'self'") && readSource(s, self);
    if (source) out.sources.push(source);
  }
  return out;
};
const listCovers = (asked, lists, self, name) => {
  if (!lists.length) return false;
  const a = readList(asked, self, name), [first, ...rest] = lists.map(l => readList(l, self, name)), b = first;
  for (const c of rest) {
    b.sources = b.sources.flatMap(x => c.sources.map(y => both(x, y))).filter(Boolean);
    b.nonces = b.nonces.filter(x => c.nonces.includes(x));
    b.hashes = b.hashes.filter(x => c.hashes.includes(x));
    for (const k of ['inline', 'eval', 'wasm', 'unsafeHashes', 'dynamic']) b[k] &&= c[k];
    b.keyed ||= c.keyed;
  }
  if (b.nonces.length && !a.nonces.length || b.hashes.some(h => !a.hashes.includes(h))) return false;
  const anyInline = l => l.inline && !l.keyed && !l.dynamic;
  if ((SCRIPTED.includes(name) || STYLED.includes(name) || name === 'default-src') && anyInline(b) && !anyInline(a)) return false;
  if (b.eval && !a.eval || b.wasm && !a.wasm && !a.eval || b.unsafeHashes && !a.unsafeHashes || b.dynamic && !a.dynamic) return false;
  return b.dynamic || b.sources.every(x => a.sources.some(y => covers(y, x)));
};
// The names of policies that a trusted-types directive allows, or null for any.
const readTypes = list => {
  const any = list.includes('*'), names = any ? null : new Set(list.filter(s => s[0] !== "'"));
  return { names, twice: list.some(s => s.toLowerCase() === "'allow-duplicates'") };
};
const typesCover = (asked, lists) => {
  if (!lists.length) return false;
  const a = readTypes(asked), b = readTypes(lists[0]);
  for (const c of lists.slice(1).map(readTypes)) {
    if (!b.names) b.names = c.names;
    else if (c.names) b.names = new Set([...b.names].filter(x => c.names.has(x)));
    b.twice &&= c.twice;
  }
  if (!a.names !== !b.names || a.names && (a.names.size !== b.names.size || [...a.names].some(x => !b.names.has(x)))) return false;
  return a.names?.size === 0 || a.twice === b.twice;
};
// Do the policies allow nothing that the asked one doesn't?
export const policyCovers = (asked, policies, url) => {
  const self = new URL(url), given = readPolicies(policies);
  for (const [name, list] of readDirectives(asked)) {
    const own = given.map(p => p.get(name)).filter(Boolean);
    if (name === 'require-trusted-types-for') { if (list.includes("'script'") && !own.some(l => l.includes("'script'"))) return false; }
    else if (name === 'trusted-types') { if (!typesCover(list, own)) return false; }
    else if (name === 'sandbox') { if (!own.some(l => l.every(w => list.some(x => x.toLowerCase() === w.toLowerCase())))) return false; }
    else if (LISTED.has(name)) {
      const lists = given.map(p => [name, ...FALLS[name] ?? []].find(x => p.has(x)) && p.get([name, ...FALLS[name] ?? []].find(x => p.has(x)))).filter(Boolean);
      if (!listCovers(list, lists, self, name)) return false;
    }
  }
  return true;
};
// What a frame's document must be held to: what its element says, if that is
// not looser than what the page around it is held to itself.
export const requiredPolicy = (attr, outer, url) => {
  const own = attr !== null && attr !== undefined && attr.trim() && wellFormed(attr) ? attr.trim() : null;
  return !own || outer && !policyCovers(outer, [{ text: own }], url) ? outer ?? null : own;
};
export const letsBeHeld = (allow, origin) => allow.trim() === '*' || (URL.canParse(allow.trim()) && new URL(allow.trim()).origin === origin);
// What a Cross-Origin-Embedder-Policy header asks for, or nothing: it has to be
// a single token, with parameters or without.
// https://html.spec.whatwg.org/#obtain-an-embedder-policy
const PARAMETER = '; *[a-z*][a-z0-9_.*-]*(?:=(?:"(?:[^"\\\\\\x00-\\x1f\\x7f]|\\\\["\\\\])*"|\\?[01]|:[a-zA-Z0-9+/=]*:|-?\\d+(?:\\.\\d+)?|[a-zA-Z*][\\w!#$%&\'*+.^`|~:/-]*))?';
const EMBEDDER = new RegExp(`^[ \\t]*(require-corp|credentialless)(?:${PARAMETER})*[ \\t]*$`);
export const embedderPolicyOf = values => EMBEDDER.exec(values.join(','))?.[1] ?? '';

// Upgrade Insecure Requests §3.2: enforced `upgrade-insecure-requests` only
// (Content-Security-Policy-Report-Only is a no-op).
export const hasUpgradeInsecureRequests = policies => {
  if (!policies?.length) return false;
  for (const p of policies) {
    if (p.report) continue;
    for (const one of p.text.split(',')) {
      if (directive(one, 'upgrade-insecure-requests') !== null) return true;
    }
  }
  return false;
};

// Upgrade Insecure Requests §4.1: upgrade http:/ws: to https:/wss:, clearing
// explicit port 80 while preserving non-default ports.
export const upgradeInsecureUrl = url => {
  let u;
  try { u = new URL(url); } catch { return url; }
  if (u.protocol === 'http:') {
    u.protocol = 'https:';
    if (u.port === '80') u.port = '';
    return u.href;
  }
  if (u.protocol === 'ws:') {
    u.protocol = 'wss:';
    if (u.port === '80') u.port = '';
    return u.href;
  }
  return url;
};

// Mixed Content §3.1: does a document/worker context prohibit mixed security
// contexts? True when the context or any ancestor/creator has an https: URL.
export const prohibitsMixedContent = (frame, worker = null) => {
  if (worker) {
    if (typeof worker.url === 'string' && /^https:/i.test(worker.url)) return true;
    if (worker.prohibitsMixedContent) return true;
  }
  for (let f = frame; f; f = f.parent) {
    if (f.prohibitsMixedContent) return true;
    if (/^https:/i.test(f.url || '')) return true;
    if (/^about:/i.test(f.url || '') && /^https:/i.test(f.site || '')) return true;
  }
  return false;
};
