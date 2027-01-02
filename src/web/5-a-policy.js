// ------------------------------------------ Content security policy
// What a document or worker may load and run, by the policies it came with.
// `enforced` holds back, and a policy that only reports says what it would.
let policies = [];
const POLICY_SPACE = /[\t\n\f\r ]+/;
// What 'self' stands for. A sandboxed page has no origin, but its address does.
const ownPolicyOrigin = () => {
  const origin = K.originHere();
  if (origin !== 'null') return origin;
  try { const u = new URL(/^about:/.test(K.url) ? K.baseURL() : K.url); return /^https?:$/.test(u.protocol) ? u.origin : 'null'; } catch { return 'null'; }
};
// The policies of one header's or element's text.
const readPolicies = (text, { report = false, meta = false, origin = ownPolicyOrigin() } = {}) => {
  const out = [];
  for (const part of text.split(',')) {
    const said = new Map(), written = part.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '');
    for (const one of written.split(';')) {
      const [name, ...list] = one.split(POLICY_SPACE).filter(Boolean), key = name && lc(name);
      if (!key || said.has(key) || !list.every(x => /^[\x21-\x7e]+$/.test(x))) continue;
      if (meta && (key === 'report-uri' || key === 'frame-ancestors' || key === 'sandbox')) continue;
      said.set(key, list);
    }
    if (said.size) out.push({ said, report, meta, text: written, origin });
  }
  return out;
};
// Policies as they are handed to another document or to the host.
K.policyList = () => policies.map(p => ({ text: p.text, report: p.report, meta: p.meta, origin: p.origin }));
const FRAMING = ['frame-src', 'child-src', 'default-src'];
const policiesChanged = () => {
  guardAttributes();
  guardStrings();
  if (!K.isWorker) $.post('policies', JSON.stringify({ list: K.policyList(), frames: policies.some(p => FRAMING.some(x => p.said.has(x))), forms: policies.some(p => p.said.has('form-action')), objects: policies.some(p => p.said.has('object-src') || p.said.has('default-src')) }));
};
K.setPolicies = (list, endpoints) => {
  policies = [];
  if (endpoints) readEndpoints(endpoints);
  if (K.bypassCSP) return;
  for (const p of list || []) policies.push(...(typeof p === 'string' ? readPolicies(p) : readPolicies(p.text, { ...p, origin: p.origin ?? undefined })));
  if (!policies.length) return;
  guardAttributes();
  guardStrings();
};
const addMetaPolicy = text => { const more = readPolicies(text, { meta: true }); if (!more.length) return; policies.push(...more); policiesChanged(); };
const policyUpgrades = list => list.some(p => !p.report && p.said.has('upgrade-insecure-requests'));
K.upgradesInsecure = (useOutside = false) => !K.bypassCSP && (useOutside
  ? (!!K.outsideUpgradeInsecure || (!!outside && policyUpgrades(outside)))
  : (!!K.inheritedUpgradeInsecure || policyUpgrades(policies)));
const isTrustworthyHost = h => h === 'localhost' || h === 'localhost.' || h.endsWith('.localhost') || h.endsWith('.localhost.') || h === '[::1]' || /^127(?:\.\d+){3}$/.test(h);
K.upgradeInsecureURL = (url, useOutside = false) => {
  if (!K.upgradesInsecure(useOutside) || !/^(?:http|ws):/i.test(url)) return url;
  try {
    const u = new URL(url);
    if (isTrustworthyHost(u.hostname)) return url;
    if (u.protocol === 'http:') u.protocol = 'https:';
    else if (u.protocol === 'ws:') u.protocol = 'wss:';
    else return url;
    if (u.port === '80') u.port = '';
    return u.href;
  } catch { return url; }
};

// ---- where a source leads
const HTTP_LIKE = { http: ['http', 'https', 'ws', 'wss'], https: ['https', 'wss'], ws: ['ws', 'wss', 'http', 'https'], wss: ['wss', 'https'] };
const schemeFits = (asked, scheme) => asked === scheme || (asked === 'http' && scheme === 'https') || (asked === 'ws' && (scheme === 'wss' || scheme === 'http' || scheme === 'https')) || (asked === 'wss' && scheme === 'https');
const ownSchemeFits = (own, scheme) => own === scheme || !!HTTP_LIKE[own]?.includes(scheme);
const usualPort = scheme => scheme === 'http' || scheme === 'ws' ? '80' : scheme === 'https' || scheme === 'wss' ? '443' : '';
const pathDecoded = s => { try { return decodeURIComponent(s); } catch { return s; } };
const sourceAllows = (src, u, origin = ownPolicyOrigin(), redirected = false) => {
  const scheme = u.protocol.slice(0, -1), own = /^([a-z][a-z0-9+.-]*):/.exec(origin)?.[1] || '';
  if (src === '*') return /^(?:https?|wss?)$/.test(scheme) || scheme === own;
  if (lc(src) === "'self'") {
    if (origin === 'null' || scheme === 'blob' || scheme === 'filesystem') return false;
    if (u.origin === origin) return true;
    let o;
    try { o = new URL(origin); } catch { return false; }
    return o.hostname === u.hostname && ownSchemeFits(own, scheme) && ((o.port || usualPort(own)) === (u.port || usualPort(scheme)) || (!o.port && !u.port));
  }
  if (/^[a-z][a-z0-9+.-]*:$/i.test(src)) return schemeFits(lc(src.slice(0, -1)), scheme);
  const m = /^(?:([a-z][a-z0-9+.-]*):\/\/)?(\*|(?:\*\.)?[^/:'*]+|\[[0-9a-f:.]+\])(?::(\d+|\*))?(\/[^?#]*)?(?:[?#].*)?$/i.exec(src);
  if (!m) return false;
  const [, asked, host, port, path] = m;
  if (asked ? !schemeFits(lc(asked), scheme) : !ownSchemeFits(own, scheme)) return false;
  const name = lc(host);
  if (name !== '*' && (name.startsWith('*.') ? !u.hostname.endsWith(name.slice(1)) : u.hostname !== name)) return false;
  if (port !== '*') {
    const there = u.port || usualPort(scheme);
    if (!(port ? Number(port) === Number(there) || (Number(port) === 80 && there === '443') : there === usualPort(scheme))) return false;
  }
  if (!path || path === '/' || redirected) return true;
  const given = pathDecoded(path), seen = pathDecoded(u.pathname);
  return given.endsWith('/') ? seen.startsWith(given) : seen === given;
};
K.sourceAllows = sourceAllows;
const listAllows = (p, list, u, redirected) => list.some(s => sourceAllows(s, u, p.origin, redirected));

// ---- telling the page and the server
// A URL as a report may tell it. What another site did with a frame is its own.
const shortURL = (url, directive) => {
  let u;
  try { u = new URL(url); } catch { return url || ''; }
  if (!/^(?:https?|wss?):$/.test(u.protocol)) return u.protocol.slice(0, -1);
  if ((directive === 'frame-src' || directive === 'object-src') && u.origin !== K.originHere()) return u.origin;
  u.hash = u.username = u.password = '';
  return u.href.replace(/^ws/, 'http');
};
// The file that a report names, or a word for one without an address.
const shortFile = url => {
  let u;
  try { u = new URL(url); } catch { return ''; }
  if (!/^(?:https?|wss?):$/.test(u.protocol)) return u.protocol.slice(0, -1);
  u.hash = u.search = u.username = u.password = '';
  return u.href;
};
const SecurityPolicyViolationEvent = subEvent('SecurityPolicyViolationEvent', Event, { documentURI: '', referrer: '', blockedURI: '', effectiveDirective: '', violatedDirective: '', originalPolicy: '', sourceFile: '', sample: '', disposition: 'enforce', statusCode: 0, lineNumber: 0, columnNumber: 0, evalHash: '', urlHash: '' });
let reportEndpoints = new Map();
const readEndpoints = text => {
  reportEndpoints = new Map();
  for (const [, name, url] of text.matchAll(/(?:^|,)[\t ]*([a-z*][a-z0-9_.*-]*)[\t ]*=[\t ]*"((?:[^"\\]|\\.)*)"/gi)) {
    try { const u = new URL(url.replace(/\\(.)/g, '$1'), K.url); if (/^https?:$/.test(u.protocol)) reportEndpoints.set(name, u.href); } catch {}
  }
};
let waitingReports = [], reportTimer = 0;
const sendReports = () => {
  reportTimer = 0;
  const by = new Map(), now = K.now();
  for (const r of waitingReports.splice(0)) { if (!by.has(r.to)) by.set(r.to, []); by.get(r.to).push({ age: Math.max(0, Math.round(now - r.at)), body: r.body, type: r.type, url: r.url, user_agent: K.userAgent }); }
  for (const [to, list] of by) postReport(to, 'application/reports+json', JSON.stringify(list));
};
const postReport = (url, type, body) => { hostFetch({ kind: 'cspreport', url, method: 'POST', headers: [['content-type', type]], body: utf8(body), mode: 'no-cors', credentials: 'same-origin', keepalive: true }, () => {}); };
const toldReports = new Set();
const reportViolation = (p, v) => {
  const to = p.said.get('report-to');
  const body = { blockedURL: v.blockedURI, disposition: v.disposition, documentURL: v.documentURI, effectiveDirective: v.effectiveDirective, lineNumber: v.lineNumber || null, columnNumber: v.columnNumber || null, originalPolicy: v.originalPolicy, referrer: v.referrer, sample: v.sample, sourceFile: v.sourceFile || null, statusCode: v.statusCode };
  observeReport('csp-violation', v.documentURI, body);
  if (to) {
    const url = to.length && reportEndpoints.get(to[0]);
    if (url) { waitingReports.push({ to: url, at: K.now(), type: 'csp-violation', url: v.documentURI, body }); reportTimer ||= setTimeout(sendReports, 50); }
    return;
  }
  const uris = p.said.get('report-uri');
  if (!uris) return;
  const text = JSON.stringify({ 'csp-report': {
    'document-uri': v.documentURI, referrer: v.referrer, 'violated-directive': v.effectiveDirective, 'effective-directive': v.effectiveDirective,
    'original-policy': v.originalPolicy, disposition: v.disposition, 'blocked-uri': v.blockedURI,
    ...(v.lineNumber ? { 'line-number': v.lineNumber, 'column-number': v.columnNumber } : {}), ...(v.sourceFile ? { 'source-file': v.sourceFile } : {}),
    ...(v.evalHash ? { 'eval-hash': v.evalHash } : {}), ...(v.urlHash ? { 'url-hash': v.urlHash } : {}),
    'status-code': v.statusCode, 'script-sample': v.sample } });
  for (const uri of uris) {
    let url;
    try { url = new URL(uri, K.url).href; } catch { continue; }
    if (toldReports.has(url + text)) continue;
    toldReports.add(url + text);
    if (/^https?:/.test(url)) postReport(url, 'application/csp-report', text);
  }
};
// One policy is broken. `o` has the node it happened at, the text it was
// about and its place, if that isn't where the running script is.
const violated = (p, directive, blocked, o = {}) => {
  const list = p.said.get(o.by || directive) || [];
  const place = o.place || $.thrownAt(null, true);
  const [file, line, column] = o.n?.[LINE] && !(o.sort && place[0]) ? [K.url, o.n[LINE], o.n[COLUMN] || 0] : place;
  const v = {
    documentURI: shortURL(K.url), referrer: K.referrer || '', blockedURI: blocked, effectiveDirective: directive, violatedDirective: directive, originalPolicy: p.text,
    sourceFile: file ? shortFile(file) : '', sample: o.whole ?? (o.sample !== undefined && list.some(s => lc(s) === "'report-sample'") ? clipped(o.sample) : ''),
    disposition: p.report ? 'report' : 'enforce', statusCode: K.statusCode || 0, lineNumber: file ? line : 0, columnNumber: file ? column : 0,
    evalHash: blocked === 'eval' ? 'eval-sha256-' + textHash(str(o.sample), 256, {}) : '',
    urlHash: o.script ? 'url-sha256-' + textHash(o.script, 256, {}) : '',
  };
  const n = o.inline ? o.n : null;
  queueTask(() => {
    if (K.left) return;
    const at = K.isWorker ? G : n && $.connected(n) && docOf(n) === document ? n : document;
    fire(at, new SecurityPolicyViolationEvent('securitypolicyviolation', { ...v, bubbles: true, composed: true }));
  });
  reportViolation(p, v);
};
// What a report shows of a text. No character is cut in two.
const clipped = s => s.slice(0, s.length > 40 && (s.charCodeAt(39) & 0xfc00) === 0xd800 ? 41 : 40);
const sayRefused = (what, p, name, list) => G.console.error(`${p.report ? '[Report Only] ' : ''}Refused to ${what} because it violates the following Content Security Policy directive: "${name} ${list.join(' ')}".`);

// ---- may it?
const chains = {
  connect: ['connect-src', 'default-src'], font: ['font-src', 'default-src'], img: ['img-src', 'default-src'], media: ['media-src', 'default-src'],
  object: ['object-src', 'default-src'], manifest: ['manifest-src', 'default-src'], frame: FRAMING, worker: ['worker-src', 'child-src', 'script-src', 'default-src'],
  script: ['script-src-elem', 'script-src', 'default-src'], style: ['style-src-elem', 'style-src', 'default-src'],
  'script-attr': ['script-src-attr', 'script-src', 'default-src'], 'style-attr': ['style-src-attr', 'style-src', 'default-src'], eval: ['script-src', 'default-src'],
  prefetch: ['default-src'], 'base-uri': ['base-uri'], 'form-action': ['form-action'],
};
const FETCHING = ['script-src', 'script-src-elem', 'img-src', 'connect-src', 'object-src', 'font-src', 'manifest-src', 'media-src', 'style-src', 'style-src-elem', 'child-src', 'frame-src', 'worker-src'];
const chainOf = (p, kind) => chains[kind].find(x => p.said.has(x));
const HASH_SOURCE = /^'(sha(?:256|384|512))-([A-Za-z0-9+/_-]+=*)'$/i;
const plainHash = s => s.replace(/-/g, '+').replace(/_/g, '/');
const sourceHashes = list => list.map(s => HASH_SOURCE.exec(s)).filter(Boolean).map(m => [lc(m[1]).slice(3), plainHash(m[2])]);
const hasKeyword = (list, word) => list.some(s => lc(s) === word);
const hasNonceSource = list => list.some(s => /^'nonce-[A-Za-z0-9+/_-]+=*'$/i.test(s));
const nonceFits = (list, nonce) => !!nonce && !!(nonce = nonce.trim()) && list.some(s => /^'nonce-/i.test(s) && s.slice(7, -1) === nonce && s.endsWith("'"));
const nonceOf = n => { const h = n[NONCE], a = $.attr(n, 'nonce'); return h && h.attr === a ? h.value : a; };
// A nonce that broken markup put into a script counts for nothing.
const nonceable = n => {
  if ($.name(n) !== 'script') return true;
  if (n[TWICE]) return false;
  for (const a of attrsOf(n)) if (/<script|<style|<link/i.test(a.name) || /<script|<style|<link/i.test(a.value)) return false;
  return true;
};
const usableNonce = n => { const nonce = n && nonceOf(n); return nonce && nonceable(n) ? nonce : ''; };
const textHash = (text, bits, known) => known[bits] ??= K.ask('hash', { bits, text }).hash;
// Is all of what the element says about its script among the hashes?
const integrityFits = (list, integrity) => {
  const named = (integrity || '').split(POLICY_SPACE).map(s => /^(sha(?:256|384|512))-([A-Za-z0-9+/_-]+=*)(?:\?.*)?$/i.exec(s)).filter(Boolean);
  if (!named.length) return false;
  const ours = sourceHashes(list);
  return named.every(m => ours.some(([bits, hash]) => 'sha' + bits === lc(m[1]) && hash === plainHash(m[2])));
};
// 'eval-sha256-…' and 'url-sha256-…': the code that eval() may run, and the
// addresses that scripts may come from. Then nothing else in the list counts.
const EVAL_HASH = /^'eval-(sha(?:256|384|512))-([A-Za-z0-9+/_-]+=*)'$/i, URL_HASH = /^'url-(sha(?:256|384|512))-([A-Za-z0-9+/_-]+=*)'$/i;
const hashesLike = (list, shape) => list.map(s => shape.exec(s)).filter(Boolean).map(m => [lc(m[1]).slice(3), plainHash(m[2])]);
const hashFits = (hashes, text, known = {}) => hashes.some(([bits, hash]) => textHash(text, bits, known) === hash);
// Is it a script by its URL's hash? As the page wrote it, or as it is.
const urlFits = (hashes, url) => {
  if (hashFits(hashes, url)) return true;
  let u, base;
  try { u = new URL(url); base = new URL(K.baseURL()); } catch { return false; }
  if (u.origin !== base.origin) return false;
  const from = base.pathname.split('/').slice(0, -1), to = u.pathname.split('/');
  let same = 0;
  while (same < from.length && same < to.length - 1 && from[same] === to[same]) same++;
  return hashFits(hashes, '../'.repeat(from.length - same) + to.slice(same).join('/') + u.search);
};
const REFUSED = { style: 'stylesheet', img: 'image' };
// Does every policy let the URL be loaded? The node is the one that asks, if any.
// o: parsed, nonce, integrity, and for a redirect the URL that was `asked` for.
const mayLoad = (kind, url, n = null, o = {}) => {
  if (kind !== 'base-uri' && kind !== 'form-action') url = K.upgradeInsecureURL(url, !!o.useOutside);
  let ok = true, u;
  for (const p of policies) {
    const name = chainOf(p, kind);
    if (!name) continue;
    const list = p.said.get(name);
    if (kind === 'script' || kind === 'style') { if (nonceFits(list, o.nonce ?? usableNonce(n))) continue; }
    if (kind === 'prefetch') {
      // One that any other of the policy's rules would let through is fine.
      if (listAllows(p, list, u ??= new URL(url), !!o.asked) || FETCHING.some(x => p.said.has(x) && listAllows(p, p.said.get(x), u, !!o.asked))) continue;
    } else if (kind === 'script' || kind === 'worker' && name === 'script-src') {
      if (kind === 'script' && integrityFits(list, o.integrity ?? (n && $.attr(n, 'integrity')))) continue;
      const urls = hashesLike(list, URL_HASH);
      if (urls.length && urlFits(urls, o.asked || url)) continue;
      if (hasKeyword(list, "'strict-dynamic'") || urls.length && hasKeyword(list, "'strict-dynamic-url'")) { if (kind === 'worker' || o.parsed === false) continue; }
      else if (!urls.length && listAllows(p, list, u ??= new URL(url), !!o.asked)) continue;
    } else if (listAllows(p, list, u ??= new URL(url), !!o.asked)) continue;
    if (!p.report) ok = false;
    if (o.silent) continue;
    sayRefused(`load the ${REFUSED[kind] || kind} '${o.asked || url}'`, p, name, list);
    violated(p, kind === 'prefetch' ? 'default-src' : chains[kind][0], shortURL(kind === 'frame' ? url : o.asked || url, kind === 'prefetch' ? 'default-src' : chains[kind][0]), { n, by: name, place: o.place, script: kind === 'script' || kind === 'worker' ? o.asked || url : '' });
  }
  return ok;
};
// The same for text in the page: how is script, style, script-attr or style-attr.
const mayInline = (how, text, n = null, o = {}) => {
  let ok = true;
  const known = {}, attr = how.endsWith('-attr'), script = how.startsWith('script');
  for (const p of policies) {
    const name = chainOf(p, how);
    if (!name) continue;
    const list = p.said.get(name);
    const hashes = sourceHashes(list), strict = hashes.length || hasNonceSource(list) || script && hasKeyword(list, "'strict-dynamic'");
    if (!strict && hasKeyword(list, "'unsafe-inline'")) continue;
    // What a script that may run has put in may run too.
    if (o.made && (hasKeyword(list, "'strict-dynamic'") || hasKeyword(list, "'strict-dynamic-url'"))) continue;
    if (!attr && !o.url && nonceFits(list, usableNonce(n))) continue;
    if (hashes.length && (!attr && !o.url || hasKeyword(list, "'unsafe-hashes'")) && hashFits(hashes, text, known)) continue;
    if (!p.report) ok = false;
    if (o.silent) continue;
    sayRefused(script ? `execute inline ${attr ? 'event handler' : 'script'}` : 'apply inline style', p, name, list);
    violated(p, chains[how][0], 'inline', { n, by: name, sample: o.url || text, place: o.place, inline: true, sort: attr });
  }
  return ok;
};
// Does every policy let the element load the URL, or with no URL its own text?
const allowed = (n, kind, url, parsed = true, more) => {
  if (kind === 'script' && !K.may('scripts')) return false;
  if (!policies.length) return true;
  return url === undefined ? mayInline(kind, kind === 'script' ? childText(n) : $.text(n), n) : mayLoad(kind, url, n, { ...more, parsed });
};
// May the script run this text, which a policy may have made of its own?
const inlineRuns = (n, text, parsed = true) => K.may('scripts') && (!policies.length || mayInline('script', text, n, { made: !parsed }));
// May the code of a javascript: URL run?
K.inlineAllowed = (url = '', n = null) => K.may('scripts') && (!policies.length || mayInline('script', url, n, { url: url || ' ' }));
// An on… attribute whose policies were told of it when it was set.
K.handlerAllowed = (n, src) => !policies.length || mayInline('script-attr', src, n, { silent: true });
// Where a link, a form or a script may send a window: null for a javascript:
// URL whose code mustn't run.
K.scriptURLAllowed = (url, n = null) => {
  if (!K.may('scripts')) return null;
  if (!policies.length) return url;
  if (K.typesNeeded) {
    const code = url.slice(11);
    let made;
    try { made = compliant('TrustedScript', code, 'Location href', s => URL.canParse('javascript:' + s)); } catch { return null; }
    if (made !== code) url = new URL('javascript:' + made).href;
  }
  return K.inlineAllowed(url, n) ? url : null;
};
// The same for what is only read ahead: nothing is said about it. `more` is
// policies the parser has not come to yet.
const allowedAhead = (kind, url, nonce, more, integrity) => {
  if (kind === 'script' && (K.scriptsDisabled || !K.may('scripts'))) return false;
  const own = policies;
  policies = [...own, ...more].filter(p => !p.report);
  try { return mayLoad(kind, url, null, { silent: true, nonce: nonce || '', integrity: integrity || '' }); } finally { policies = own; }
};
// May the first base element say where the page's URLs start? Asked once for
// each address that it has.
let basePlace = null;
const baseAllowed = (b, own) => {
  const href = $.attr(b, 'href');
  if (basePlace && basePlace.b === b && basePlace.href === href && basePlace.n === policies.length) return basePlace.ok;
  basePlace = { b, href, n: policies.length, ok: true };
  let url;
  try { url = new URL(href, own).href; } catch { return true; }
  return basePlace.ok = mayLoad('base-uri', url, null);
};
// What a request for the page's own scripts, styles and frames counts as.
const REQUESTED = { fetch: 'connect', xhr: 'connect', eventsource: 'connect', ping: 'connect', image: 'img', font: 'font', stylesheet: 'style', script: 'script', module: 'script', media: 'media', prefetch: 'prefetch' };
// Checks a request, and what a redirect made of it. Answers the callback to
// go on with, or null if it mustn't be made.
const policed = (o, cb) => {
  const kind = o.rule || REQUESTED[o.kind];
  if (!kind) return cb;
  const { by = null, checked, parsed, nonce, integrity } = o, more = { parsed, nonce, integrity };
  // The host asks before it follows a redirect. What was loaded ahead of
  // the element, or in one go, is only looked at when it is there.
  let seen = 0;
  const watched = (then, ok) => { then.follow = url => { seen++; return ok(url); }; return then; };
  if (o.outside) return watched(r => { if (r.hops && r.hops.slice(seen).some(url => !outsideAllows(url, o.url))) cb({ error: 'net::ERR_BLOCKED_BY_CSP' }); else cb(r); }, url => outsideAllows(url, o.url));
  if (!checked && !mayLoad(kind, o.url, by, more)) return null;
  let first = true, refused = false;
  const ok = url => mayLoad(kind, url, by, { ...more, asked: o.url });
  return watched(r => {
    if (refused) return;
    if (first && r.hops && !r.hops.slice(seen).every(ok)) { refused = true; cb({ error: 'net::ERR_BLOCKED_BY_CSP' }); return; }
    if (r.status || r.opaque) first = false;
    cb(r);
  }, ok);
};
// Loads that are under way, and what says if they may go where a redirect leads.
const follows = new Map();
const aheadFollows = o => { const kind = REQUESTED[o.kind]; return url => !kind || !policies.length || mayLoad(kind, url, null, { asked: o.url, silent: true, nonce: o.nonce || '', integrity: o.integrity || '', parsed: o.parsed }); };

// What a module worker imports before it runs is up to the page that made it.
let outside = null;
const outsideAllows = (url, asked) => {
  const own = policies;
  try {
    policies = outside.map(p => ({ ...p, report: false }));
    if (mayLoad('worker', url, null, { asked, silent: true, useOutside: true })) return true;
    $.post('workerPolicy', JSON.stringify({ url, asked }));
    policies = outside;
    return mayLoad('worker', url, null, { asked, silent: true, useOutside: true });
  } finally { policies = own; }
};
K.outside = list => { outside = list?.length ? list.flatMap(p => readPolicies(p.text, { ...p, origin: p.origin ?? undefined })) : null; };
// A plug-in or a picture without an address is refused where nothing may load.
const EMPTY_PLUGIN = $.symbol('plugin without address');
const emptyPlugin = n => {
  if (!policies.length || !$.attr(n, 'type') || n[EMPTY_PLUGIN]) return;
  hide(n, EMPTY_PLUGIN, true);
  for (const p of policies) {
    const name = chainOf(p, 'object'), list = name && p.said.get(name);
    if (list && (!list.length || list.length === 1 && lc(list[0]) === "'none'")) violated(p, 'object-src', '', { n, by: name });
  }
};

// ---- attributes with code or style in them
const noAttrStyle = how => policies.some(p => { const name = chainOf(p, how); if (!name) return false; const list = p.said.get(name); return !hasKeyword(list, "'unsafe-inline'") || hasNonceSource(list) || sourceHashes(list).length > 0; });
const guardAttributes = () => {
  const on = !K.isWorker && (hidesNonces() || noAttrStyle('script-attr') || noAttrStyle('style-attr'));
  K.attrGuard = on ? guardAttribute : null;
  $.guardAttrs(on);
};
// Styles can read attributes, so with a policy from the server a nonce is
// no longer in its attribute once the element is in the page.
const hidesNonces = () => policies.some(p => !p.meta);
const hideNonce = n => { const v = $.attr(n, 'nonce'); if (!v || !hidesNonces()) return; treeState.nonces = true; hide(n, NONCE, { attr: '', value: nonceOf(n) }); $.setAttr(n, 'nonce', ''); if (customs.has(customName(n))) attrChanged(n, 'nonce', v, '', null, true); };
K.hideNonce = hideNonce;
K.hideNonces = list => { if (hidesNonces()) for (const c of list) for (const n of $.guarded(c)) hideNonce(n); };
const guardAttribute = (n, name, v) => {
  if (name === 'style') {
    if ($.ns(n) > 2 || mayInline('style-attr', v, n)) return;
    $.muteStyle(n, true);
    return;
  }
  if (!(name in n) || docInfo(docOf(n)) || inTemplate(n)) return;
  if (!mayInline('script-attr', v, n)) (n[HAND] || hide(n, HAND, {}))['@' + name.slice(2)] = { src: v, fn: null };
};
// All such attributes of nodes that the parser made.
const inTemplate = n => { const r = $.root(n); return $.kind(r) === 11 && !!r[THOST]; };
const guardParsed = (list, inert = false) => {
  for (const n of list) {
    if (!inert && $.connected(n) && !customs.has(customName(n))) hideNonce(n); // those once they are upgraded
    const a = $.attrs(n);
    for (let i = 0; i < a.length; i += 4) if (a[i + 2] === 0 && (a[i] === 'style' || !inert && a[i].startsWith('on'))) K.attrGuard(n, a[i], a[i + 3]);
  }
};

// ---- strings that become code
const guardStrings = () => {
  K.typesNeeded = policies.some(p => p.said.has('require-trusted-types-for') && p.said.get('require-trusted-types-for').includes("'script'"));
  if (K.typesNeeded || policies.some(p => { const name = chainOf(p, 'eval'); return name && (!hasKeyword(p.said.get(name), "'unsafe-eval'") || hashesLike(p.said.get(name), EVAL_HASH).length); })) $.guardEval(true);
};
// Is there a policy that holds back strings, not one that only reports?
const typesHeld = () => policies.some(p => !p.report && p.said.get('require-trusted-types-for')?.includes("'script'"));
const mayEval = (text, wasm = false) => {
  let ok = true;
  for (const p of policies) {
    const name = chainOf(p, 'eval');
    if (!name) continue;
    const list = p.said.get(name);
    const hashes = wasm ? [] : hashesLike(list, EVAL_HASH);
    if (hashes.length ? hashFits(hashes, str(text)) : hasKeyword(list, "'unsafe-eval'") || wasm && hasKeyword(list, "'wasm-unsafe-eval'")) continue;
    if (!wasm && typesHeld() && hasKeyword(list, "'trusted-types-eval'")) continue;
    if (!p.report) ok = false;
    violated(p, 'script-src', wasm ? 'wasm-eval' : 'eval', { by: name, ...(wasm ? {} : { sample: text }) });
    if (!p.report) K.evalRefused = `"${name} ${list.join(' ')}"`;
  }
  return ok;
};
const evalRefusal = () => `Refused to evaluate a string as JavaScript because 'unsafe-eval' is not an allowed source of script in the following Content Security Policy directive: ${K.evalRefused || '"script-src"'}.`;
// eval() and new Function() ask this, when the page's policies care about
// strings. For eval it answers what to run, or what isn't a string as it is.
// `parts` are the arguments that a function's code was made of.
K.evalGuard = (code, parts) => {
  let text = code;
  if (parts) {
    if (!parts.every(isTrustedScript)) {
      let given;
      try { given = compliant('TrustedScript', code, 'Function'); } catch (e) { throw new EvalError(e?.message || String(e)); }
      if (given !== code) throw new EvalError('Refused to evaluate a string as JavaScript because the default policy changed it.');
    }
  } else if (isTrustedScript(code)) text = trustedText(code);
  else if (typeof code !== 'string') return code;
  else {
    let given;
    try { given = compliant('TrustedScript', code, 'eval'); } catch (e) { throw new EvalError(e?.message || String(e)); }
    if (given !== code) throw new EvalError('Refused to evaluate a string as JavaScript because the default policy changed it.');
  }
  if (!mayEval(text)) throw new EvalError(evalRefusal());
  return text;
};
// The text of trusted script, whatever its toString() says.
K.codeOf = v => isTrustedScript(v) ? trustedText(v) : v;
// A timer's code as it is to run, or null if it mustn't.
K.timerCode = (handler, name) => {
  const code = compliant('TrustedScript', handler, `${K.isWorker ? 'WorkerGlobalScope' : 'Window'} ${name}`);
  return !policies.length || mayEval(code) ? code : null;
};
K.wasmAllowed = () => {
  if (!policies.length || K.wasmLoads || mayEval('', true)) return;
  throw new G.WebAssembly.CompileError(`Refused to compile or instantiate WebAssembly module because 'unsafe-eval' is not an allowed source of script in the following Content Security Policy directive: ${K.evalRefused}`);
};

// ------------------------------------------ Trusted types
// Every window of the process can tell these, by a symbol that pages can't get.
const TYPE_HELD = $.symbol('trusted type');
const trusted = C => {
  class T {
    constructor() { illegal(); }
    toString() { const v = this[TYPE_HELD]; if (!v) throw new TypeError('Illegal invocation'); return v[1]; }
    toJSON() { const v = this[TYPE_HELD]; if (!v) throw new TypeError('Illegal invocation'); return v[1]; }
  }
  Object.defineProperty(T, 'name', { value: C });
  return tag(T, C);
};
const TRUSTED = { TrustedHTML: trusted('TrustedHTML'), TrustedScript: trusted('TrustedScript'), TrustedScriptURL: trusted('TrustedScriptURL') };
const TRUSTED_RULE = { TrustedHTML: 'createHTML', TrustedScript: 'createScript', TrustedScriptURL: 'createScriptURL' };
const wrapTrusted = (C, v) => {
  const o = Object.create(TRUSTED[C].prototype);
  hide(o, TYPE_HELD, [C, v]);
  if (C === 'TrustedScript') $.guardEval(true); // eval() runs these
  return o;
};
const trustedText = o => o[TYPE_HELD][1];
const isTyped = (C, v) => typeof v === 'object' && v !== null && !$.isProxy(v) && _hasOwn.call(v, TYPE_HELD) && v[TYPE_HELD][0] === C;
// What a parameter takes that is a trusted type or a string.
K.typeOrText = v => typeof v === 'object' && v !== null && !$.isProxy(v) && _hasOwn.call(v, TYPE_HELD) ? v : str(v);
const isTrustedScript = v => isTyped('TrustedScript', v);
// The type of another window's value counts too.
let defaultTypePolicy = null;
// What a sink that takes C makes of a value: its text, or a TypeError.
// With `fits`, for a link's code, a rule that throws or makes something that
// doesn't fit counts as no rule.
const compliant = (C, v, sink, fits = null) => {
  if (isTyped(C, v)) return trustedText(v);
  const s = str(v);
  if (!K.typesNeeded) return s;
  if (defaultTypePolicy) {
    const rule = typePolicies.get(defaultTypePolicy).rules[TRUSTED_RULE[C]];
    if (rule) {
      let made = null;
      try { made = rule(s, C, sink); } catch (e) { if (!fits) throw e; }
      if (made !== null && made !== undefined && (!fits || fits(made = str(made)))) return str(made);
    }
  }
  let ok = true;
  for (const p of policies) {
    if (!p.said.get('require-trusted-types-for')?.includes("'script'")) continue;
    if (!p.report) ok = false;
    violated(p, 'require-trusted-types-for', 'trusted-types-sink', { whole: `${sink}|${clipped(sink === 'Function' ? functionSample(s) : s)}` });
  }
  if (!ok) throw new TypeError(`This document requires '${C}' assignment. The action has been blocked.`);
  return s;
};
const functionSample = s => s.replace(/^(?:async )?function\*? anonymous/, '');
const typePolicies = new WeakMap();
class TrustedTypePolicy {
  constructor() { illegal(); }
  get name() { const p = typePolicies.get(this); if (!p) throw new TypeError('Illegal invocation'); return p.name; }
}
for (const [C, rule] of Object.entries(TRUSTED_RULE)) Object.defineProperty(TrustedTypePolicy.prototype, rule, { value: { [rule](input, ...args) {
  const p = typePolicies.get(this);
  if (!p) throw new TypeError('Illegal invocation');
  need(1, arguments, `'${rule}' on 'TrustedTypePolicy'`);
  const s = str(input), f = p.rules[rule];
  if (!f) throw new TypeError(`Failed to execute '${rule}' on 'TrustedTypePolicy': Policy ${p.name}'s TrustedTypePolicyOptions did not specify a '${rule}' member.`);
  const v = f(s, ...args);
  return wrapTrusted(C, v === null || v === undefined ? '' : C === 'TrustedScriptURL' ? usv(v) : str(v));
} }[rule], writable: true, enumerable: true, configurable: true });
tag(TrustedTypePolicy, 'TrustedTypePolicy');
const typeNames = new Set(), TYPE_NAME = /^[A-Za-z0-9\-#=_/@.%]+$/;
// May a policy with this name be made? That is the page's own say.
const mayMakeTypes = name => {
  let ok = true;
  for (const p of policies) {
    const list = p.said.get('trusted-types');
    if (!list) continue;
    const none = list.length === 1 && lc(list[0]) === "'none'";
    const again = typeNames.has(name) && !hasKeyword(list, "'allow-duplicates'");
    if (!none && !again && (list.includes('*') || TYPE_NAME.test(name) && list.includes(name))) continue;
    if (!p.report) ok = false;
    violated(p, 'trusted-types', 'trusted-types-policy', { whole: clipped(name) });
  }
  return ok;
};
const ownTypes = f => { if (f !== trustedTypes_ && !(f instanceof TrustedTypePolicyFactory)) throw new TypeError('Illegal invocation'); };
class TrustedTypePolicyFactory {
  constructor() { illegal(); }
  createPolicy(name, options = {}) {
    ownTypes(this);
    need(1, arguments, "'createPolicy' on 'TrustedTypePolicyFactory'");
    name = str(name);
    if (options === null || options === undefined) options = {};
    if (typeof options !== 'object' && typeof options !== 'function') throw new TypeError("Failed to execute 'createPolicy' on 'TrustedTypePolicyFactory': The provided value is not of type 'TrustedTypePolicyOptions'.");
    const rules = { __proto__: null };
    for (const k of ['createHTML', 'createScript', 'createScriptURL']) {
      const f = options[k];
      if (f === undefined || f === null) continue;
      if (typeof f !== 'function') throw new TypeError(`Failed to execute 'createPolicy' on 'TrustedTypePolicyFactory': Failed to read the '${k}' property from 'TrustedTypePolicyOptions': The provided value is not of type 'Function'.`);
      rules[k] = (...a) => f.call(undefined, ...a);
    }
    if (!mayMakeTypes(name)) throw new TypeError(`Failed to execute 'createPolicy' on 'TrustedTypePolicyFactory': Policy "${name}" disallowed.`);
    if (name === 'default' && defaultTypePolicy) throw new TypeError(`Failed to execute 'createPolicy' on 'TrustedTypePolicyFactory': Policy with name "default" already exists.`);
    const made = Object.create(TrustedTypePolicy.prototype);
    typePolicies.set(made, { name, rules });
    typeNames.add(name);
    if (name === 'default') defaultTypePolicy = made;
    return made;
  }
  isHTML(v) { ownTypes(this); need(1, arguments, "'isHTML' on 'TrustedTypePolicyFactory'"); return isTyped('TrustedHTML', v); }
  isScript(v) { ownTypes(this); need(1, arguments, "'isScript' on 'TrustedTypePolicyFactory'"); return isTyped('TrustedScript', v); }
  isScriptURL(v) { ownTypes(this); need(1, arguments, "'isScriptURL' on 'TrustedTypePolicyFactory'"); return isTyped('TrustedScriptURL', v); }
  get emptyHTML() { ownTypes(this); return emptyTypes.html ??= wrapTrusted('TrustedHTML', ''); }
  get emptyScript() { ownTypes(this); return emptyTypes.script ??= wrapTrusted('TrustedScript', ''); }
  getAttributeType(tagName, attribute, elementNs = '', attrNs = '') {
    ownTypes(this);
    need(2, arguments, "'getAttributeType' on 'TrustedTypePolicyFactory'");
    return attributeType(lc(str(tagName)), lc(str(attribute)), elementNs ? str(elementNs) : NS[0], attrNs ? str(attrNs) : null)?.[0] ?? null;
  }
  getPropertyType(tagName, property, elementNs = '') {
    ownTypes(this);
    need(2, arguments, "'getPropertyType' on 'TrustedTypePolicyFactory'");
    const t = lc(str(tagName)), p = str(property), html = !elementNs || str(elementNs) === NS[0];
    if (p === 'innerHTML' || p === 'outerHTML') return 'TrustedHTML';
    if (html && t === 'iframe' && p === 'srcdoc') return 'TrustedHTML';
    if (html && t === 'script') return p === 'src' ? 'TrustedScriptURL' : p === 'text' || p === 'textContent' || p === 'innerText' ? 'TrustedScript' : null;
    return null;
  }
  get defaultPolicy() { ownTypes(this); return defaultTypePolicy; }
}
const emptyTypes = {};
tag(TrustedTypePolicyFactory, 'TrustedTypePolicyFactory');
const trustedTypes_ = Object.create(TrustedTypePolicyFactory.prototype);
// The type that an attribute takes and the sink's name, or null.
const attributeType = (t, a, elementNs, attrNs) => {
  if (attrNs === null && a.startsWith('on') && a.length > 2 && isHandlerName(a) && (elementNs === NS[0] || elementNs === NS[1] || elementNs === NS[2])) return ['TrustedScript', `Element ${a}`];
  if (elementNs === NS[0] && attrNs === null) {
    if (t === 'iframe' && a === 'srcdoc') return ['TrustedHTML', 'HTMLIFrameElement srcdoc'];
    if (t === 'script' && a === 'src') return ['TrustedScriptURL', 'HTMLScriptElement src'];
  }
  if (elementNs === NS[1] && t === 'script' && a === 'href' && (attrNs === null || attrNs === NS[4])) return ['TrustedScriptURL', 'SVGScriptElement href'];
  return null;
};
const isHandlerName = a => a === 'onbegin' || a === 'onend' || a === 'onrepeat' || a === 'onencrypted' || a === 'onwaitingforkey' || a in HTMLElement.prototype || a in G.SVGElement.prototype || a in G || a in G.HTMLBodyElement.prototype;
const REFUSED_TYPE = /^This document requires 'Trusted/;
// The text to give an attribute.
const attrText = (el, local, ns, v) => {
  // The page that the element is in now says what is needed.
  if (K.realms) {
    const d = docOf(el), home = d === document ? K : K.keeperOf(d) ?? K;
    if (home !== K) {
      if (!home.typesNeeded) return str(v);
      try { return home.attrText(el, local, ns, v); } catch (e) { throw REFUSED_TYPE.test(e?.message) ? new TypeError(e.message) : e; }
    }
  }
  if (!K.typesNeeded && typeof v === 'string') return v;
  const sort = attributeType($.name(el), local, NS[$.ns(el)], ns || null);
  return sort ? compliant(sort[0], v, sort[1]) : str(v);
};
K.attrText = attrText;
// With other windows about, does an attribute of this name need a look?
K.typedName = n => K.realms && (n === 'src' || n === 'srcdoc' || n === 'href' || n.startsWith('on'));
K.compliant = compliant;
// The text of document.write(): trusted if all of it is.
const writtenText = (parts, sink) => {
  if (parts.length && parts.every(p => isTyped('TrustedHTML', p))) return parts.map(trustedText).join('');
  const s = parts.map(p => isTyped('TrustedHTML', p) ? trustedText(p) : str(p)).join('');
  return K.typesNeeded ? compliant('TrustedHTML', s, sink) : s;
};
// The text that a page gave a script by a way that asks for trusted script.
const SCRIPT_TEXT = $.symbol('trusted text');
// A script that something was put into before the parser came to its end.
const FILLED = $.symbol('filled by the page');
K.scriptFilled = n => { if (K.typesNeeded && !($.state(n) & 16)) hide(n, FILLED, true); };
// A script's text as it may run, or null.
const scriptText = n => {
  const text = childText(n);
  if (!K.typesNeeded || (n[SCRIPT_TEXT] ?? '') === text) return text;
  try { return compliant('TrustedScript', text, `${$.ns(n) === 1 ? 'SVG' : 'HTML'}ScriptElement text`); } catch { return null; }
};

// ------------------------------------------ Reports the page can watch
const REPORTER = $.symbol('reporting observer');
const reporters = new Set(), keptReports = [];
class ReportingObserver {
  constructor(callback, options = {}) {
    if (typeof callback !== 'function') throw new TypeError("Failed to construct 'ReportingObserver': parameter 1 is not of type 'Function'.");
    hide(this, REPORTER, { callback, types: options?.types === undefined ? null : [...options.types].map(str), buffered: !!options?.buffered, queue: [], due: false });
  }
  observe() { const o = this[REPORTER]; if (reporters.has(this)) return; reporters.add(this); if (o.buffered) { o.buffered = false; for (const r of keptReports) tellReporter(this, r); } }
  disconnect() { reporters.delete(this); }
  takeRecords() { return this[REPORTER].queue.splice(0); }
}
tag(ReportingObserver, 'ReportingObserver');
const REPORT_DATA = new WeakMap();
class Report {
  constructor() { illegal(); }
  get type() { return REPORT_DATA.get(this).type; }
  get url() { return REPORT_DATA.get(this).url; }
  get body() { return REPORT_DATA.get(this).body; }
  toJSON() { const { type, url, body } = REPORT_DATA.get(this); return { type, url, body }; }
}
tag(Report, 'Report');
const tellReporter = (observer, r) => {
  const o = observer[REPORTER];
  if (o.types && o.types.length && !o.types.includes(r.type)) return;
  o.queue.push(r);
  if (o.due) return;
  o.due = true;
  queueTask(() => { o.due = false; const list = o.queue.splice(0); if (list.length) try { o.callback.call(undefined, list, observer); } catch (e) { report(e); } });
};
const observeReport = (type, url, data) => {
  const r = Object.create(Report.prototype), body = {};
  for (const k of Object.keys(data).sort()) body[k] = data[k];
  REPORT_DATA.set(r, { type, url, body });
  keptReports.push(r);
  if (keptReports.length > 100) keptReports.shift();
  for (const o of reporters) tellReporter(o, r);
};
