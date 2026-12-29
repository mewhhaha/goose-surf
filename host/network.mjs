// Page-initiated HTTP: redirects, cookies, interception, CDP Network events.
import { textOf, extractMime, isNoSniff, shaBase64, sniffBom, decodeAs, inHeader } from './encoding.mjs';
import { site } from './cookies.mjs';
import { transportFetch } from './raw-http.mjs';

// Ports no page may reach.
const BAD_PORTS = new Set([0, 1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);
const isBadPortObj = u => { const p = u.port; return p !== '' && BAD_PORTS.has(Number(p)); };
const isBadPort = url => isBadPortObj(new URL(url));
const MAX_REDIRECTS = 20;
const MAX_BODY = 64 * 1024 * 1024;
const KEEP_BODIES = 200;
export const javascriptMime = mime =>
  /^(?:(?:text|application)\/(?:x-)?(?:java|ecma)script|text\/(?:javascript1\.[0-5]|jscript|livescript))$/i.test(mime);
const TYPES = { document: 'Document', stylesheet: 'Stylesheet', image: 'Image', script: 'Script', module: 'Script', font: 'Font', fetch: 'Fetch', xhr: 'XHR', eventsource: 'EventSource', worker: 'Script', prefetch: 'Other', media: 'Media', cspreport: 'CSPViolationReport' };
const ACCEPT = {
  document: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
  stylesheet: 'text/css,*/*;q=0.1', image: 'image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
};
// Headers a page may not set.
const FORBIDDEN = /^(accept-charset|accept-encoding|access-control-request-.*|connection|content-length|cookie2?|date|dnt|expect|host|keep-alive|origin|referer|set-cookie|te|trailer|transfer-encoding|upgrade|via|proxy-.*|sec-.*)$/i;

const errorText = (e, beforeHeaders = false) => {
  const code = e?.cause?.code ?? e?.code;
  if (code === 'ZSTD_WINDOW_SIZE_TOO_BIG') return 'net::ERR_ZSTD_WINDOW_SIZE_TOO_BIG';
  if (code === 'CONTENT_DECODING_FAILED') return 'net::ERR_CONTENT_DECODING_FAILED';
  if (code === 'EMPTY_RESPONSE' || (beforeHeaders && code === 'UND_ERR_SOCKET'))
    return 'net::ERR_EMPTY_RESPONSE';
  if (code === 'ECONNREFUSED') return 'net::ERR_CONNECTION_REFUSED';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'net::ERR_NAME_NOT_RESOLVED';
  if (code === 'ECONNRESET' || code === 'UND_ERR_SOCKET') return 'net::ERR_CONNECTION_RESET';
  if (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') return 'net::ERR_CONNECTION_TIMED_OUT';
  if (/CERT|SIGNED|SSL|TLS/.test(String(code))) return 'net::ERR_CERT_AUTHORITY_INVALID';
  if (e?.name === 'AbortError') return 'net::ERR_ABORTED';
  return 'net::ERR_FAILED';
};
// The Referer a policy lets a document at `from` send to `target`.
let _lastRefFrom = '', _lastRefUrl = null;
export const refererFor = (policy, from, target) => {
  let f;
  if (from === _lastRefFrom && _lastRefUrl) f = _lastRefUrl;
  else { f = new URL(from); _lastRefFrom = from; _lastRefUrl = f; }
  const same = f.origin === target.origin, full = f.origin + f.pathname + (f.search || (/^[^#]*\?/.test(f.href) ? '?' : '')), down = f.protocol === 'https:' && target.protocol === 'http:';
  switch (policy) {
    case 'no-referrer': return null;
    case 'no-referrer-when-downgrade': return down ? null : full;
    case 'origin': return f.origin + '/';
    case 'origin-when-cross-origin': return same ? full : f.origin + '/';
    case 'same-origin': return same ? full : null;
    case 'strict-origin': return down ? null : f.origin + '/';
    case 'unsafe-url': return full;
    default: return same ? full : down ? null : f.origin + '/';
  }
};
// Cross-origin scripts must ask first before sending anything a plain form could not.
const UNSAFE_BYTE = /[\0-\x08\x0a-\x1f"():<>?@[\\\]{}\x7f]/;
const SIMPLE_TYPE = /^\s*(application\/x-www-form-urlencoded|multipart\/form-data|text\/plain)\s*(;|$)/i;
const safelisted = (name, value) => {
  if (value.length > 128) return false;
  switch (name) {
    case 'accept': return !UNSAFE_BYTE.test(value);
    case 'accept-language': case 'content-language': return /^[\w *,\-.;=]*$/.test(value) && !value.includes('_');
    case 'content-type': return !UNSAFE_BYTE.test(value) && SIMPLE_TYPE.test(value);
    case 'range': { const m = /^bytes=(\d+)-(\d*)$/.exec(value); return !!m && (!m[2] || BigInt(m[1]) <= BigInt(m[2])); }
    default: return false;
  }
};
const unsafeHeaders = headers => {
  const unsafe = new Set(), simple = [];
  let size = 0;
  for (const [k, v] of headers) {
    const name = k.toLowerCase();
    if (FORBIDDEN.test(name)) continue;
    if (safelisted(name, v)) { simple.push(name); size += v.length; } else unsafe.add(name);
  }
  if (size > 1024) simple.forEach(n => unsafe.add(n));
  return [...unsafe].sort();
};
// The list in a header that must be one of tokens, or null when it is not.
const tokens = value => { const l = value.split(',').map(x => x.trim()).filter(Boolean); return l.every(x => /^[!#$%&'*+\-.^_`|~\w]+$/.test(x)) ? l : null; };
// What preflights said a page may send: 'credentials origin url kind name' -> when that ends.
const allowed = new Map();
const isAllowed = (key, kind, name) => { const at = allowed.get(`${key} ${kind} ${name}`); return at !== undefined && at > Date.now(); };
// Whether a response with this Cross-Origin-Resource-Policy is kept from a page of another origin.
const keptFrom = (policy, origin, url) => {
  const p = policy.trim();
  if (p !== 'same-origin' && p !== 'same-site') return false;
  if (new URL(url).origin === origin) return false;
  if (p === 'same-origin' || origin === 'null') return true;
  const from = new URL(origin);
  return site(origin) !== site(url) || (from.protocol !== 'https:' && url.startsWith('https:'));
};
// Header names as browsers write them.
const CASES = new Map(['Accept', 'Accept-Encoding', 'Accept-Language', 'Authorization', 'Cache-Control', 'Content-Type', 'Cookie', 'Origin', 'Pragma', 'Referer', 'Sec-Fetch-Dest', 'Sec-Fetch-Mode', 'Sec-Fetch-Site', 'Sec-Fetch-User', 'User-Agent'].map(n => [n.toLowerCase(), n]));
// The last policy a Referrer-Policy header names that is one.
export const referrerPolicyOf = header => header.split(',').map(t => t.trim().toLowerCase()).findLast(t => VALID_RP.has(t)) ?? '';
const VALID_RP = new Set(['no-referrer', 'no-referrer-when-downgrade', 'same-origin', 'origin', 'strict-origin', 'origin-when-cross-origin', 'strict-origin-when-cross-origin', 'unsafe-url']);
const isTrustworthy = u => u.protocol === 'https:' || u.hostname === 'localhost' || u.hostname.endsWith('.localhost') || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
const sameSiteOrigin = (fromOrigin, targetUrl) => {
  if (!fromOrigin || fromOrigin === 'null') return false;
  try {
    const f = new URL(fromOrigin);
    return f.protocol === targetUrl.protocol && site(fromOrigin) === site(targetUrl.href);
  } catch { return false; }
};
const isValidUtf8 = buf => {
  if (buf._rawHandle > 0 && buf._bytes === null) return true;
  const s = buf.bytes, n = buf.length;
  let i = 0;
  while (i < n) {
    const b0 = s !== undefined ? s.charCodeAt(i) : buf[i];
    if (b0 < 0x80) { i++; continue; }
    if (b0 >= 0xC2 && b0 <= 0xDF) {
      if (i + 1 >= n) return false;
      const b1 = s !== undefined ? s.charCodeAt(i + 1) : buf[i + 1];
      if ((b1 & 0xC0) !== 0x80) return false;
      i += 2;
    } else if (b0 >= 0xE0 && b0 <= 0xEF) {
      if (i + 2 >= n) return false;
      const b1 = s !== undefined ? s.charCodeAt(i + 1) : buf[i + 1];
      const b2 = s !== undefined ? s.charCodeAt(i + 2) : buf[i + 2];
      if ((b1 & 0xC0) !== 0x80 || (b2 & 0xC0) !== 0x80) return false;
      if ((b0 === 0xE0 && b1 < 0xA0) || (b0 === 0xED && b1 >= 0xA0)) return false;
      i += 3;
    } else if (b0 >= 0xF0 && b0 <= 0xF4) {
      if (i + 3 >= n) return false;
      const b1 = s !== undefined ? s.charCodeAt(i + 1) : buf[i + 1];
      const b2 = s !== undefined ? s.charCodeAt(i + 2) : buf[i + 2];
      const b3 = s !== undefined ? s.charCodeAt(i + 3) : buf[i + 3];
      if ((b1 & 0xC0) !== 0x80 || (b2 & 0xC0) !== 0x80 || (b3 & 0xC0) !== 0x80) return false;
      if ((b0 === 0xF0 && b1 < 0x90) || (b0 === 0xF4 && b1 >= 0x90)) return false;
      i += 4;
    } else return false;
  }
  return true;
};
// Network events describe the ordinary header view. Cookie fields travel
// separately in ExtraInfo. Keep the complete list for Fetch interception
// and synthetic responses, which have no accompanying wire headers.
const responseHeaderText = response => {
  let text = 'HTTP/1.1 ' + response.status + ' ' + response.statusText + '\r\n';
  for (const [k,v] of response.headers) text += k + ': ' + v + '\r\n';
  return text + '\r\n';
};
const headerObject = (list, omit) => {
  const out = {};
  for (let i = 0; i < list.length; i++) {
    const k = list[i][0], v = list[i][1];
    if (omit?.test(k)) continue;
    out[k] = k in out ? out[k] + (k.toLowerCase() === 'set-cookie' ? '\n' : ', ') + v : v;
  }
  return out;
};
const rawHeaderObject = list => {
  const out = {};
  for (let i = 0; i < list.length; i++) {
    const k = list[i][0], v = list[i][1];
    if (k in out) out[k] += '\n' + v;
    else out[k] = v;
  }
  return out;
};
const wireRequestJson = (wire, request, profile) => {
  if (profile && wire?.rawRequestHeaders && wire.protocol !== 'h2')
    return profile._wireReqJson ??= JSON.stringify(rawHeaderObject(wire.rawRequestHeaders));
  return JSON.stringify(rawHeaderObject(wire?.rawRequestHeaders ?? request.headers));
};
export const globToRegExp = pattern => new RegExp('^' + pattern.replace(/\\([*?\\])|([*?])|[.+^${}()|[\]\\/]/g, (m, esc, wild) => (esc ? '\\' + esc : wild === '*' ? '.*' : wild === '?' ? '.' : '\\' + m)) + '$', 's');

// Can a response replace the page's document?
// Sound and video that a document of its own can play.
export const isMedia = mime => /^(?:audio|video)\/(?:mp4|webm|ogg|mpeg|mp3|wav|x-wav|x-m4a|aac|flac)$/.test(mime);
export const displayable = r => r.status !== 204 && r.status !== 205 && !/^attachment/i.test(r.disposition) && (!r.mime || /^text\/|html|xml|json|javascript|^image\//.test(r.mime) || isMedia(r.mime));

// Width and height of an image, from its first bytes.
const byteAt = (b, i) => (typeof b.bytes === 'string' ? b.bytes.charCodeAt(i) : b[i]);
export const imageSize = (bytes, type) => {
  const b = bytes;
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return [b.readUInt32BE(16), b.readUInt32BE(20)];
  if (b.length > 10 && b.toString('latin1', 0, 3) === 'GIF') return [b.readUInt16LE(6), b.readUInt16LE(8)];
  if (b.length > 30 && b.toString('latin1', 8, 12) === 'WEBP') {
    const kind = b.toString('latin1', 12, 16);
    if (kind === 'VP8X') return [b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1];
    if (kind === 'VP8 ') return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
    if (kind === 'VP8L') { const v = b.readUInt32LE(21); return [(v & 0x3fff) + 1, ((v >> 14) & 0x3fff) + 1]; }
  }
  if (b.length > 4 && byteAt(b, 0) === 0xff && byteAt(b, 1) === 0xd8) {
    let at = 2;
    while (at + 9 < b.length && byteAt(b, at) === 0xff) {
      const m = byteAt(b, at + 1);
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return [b.readUInt16BE(at + 7), b.readUInt16BE(at + 5)];
      at += 2 + b.readUInt16BE(at + 2);
    }
  }
  if (/svg/.test(type)) {
    const tag = /<svg\b[^>]*>/.exec(b.toString('utf8', 0, 4096))?.[0] ?? '';
    const size = k => Number(new RegExp(`\\s${k}\\s*=\\s*["']?([\\d.]+)`).exec(tag)?.[1]);
    const box = /viewBox\s*=\s*["']([^"']+)/.exec(tag)?.[1].trim().split(/[\s,]+/).map(Number);
    const w = size('width'), h = size('height'), r = box?.[2] / box?.[3] || 0;
    return [w || (h && r ? h * r : box?.[2] || 300), h || (w && r ? w / r : box?.[3] || 150)];
  }
  return [0, 0];
};

const originOfURL = url => { try { return new URL(url).origin; } catch { return 'null'; } };
// The response that a data: URL is.
const fromData = url => {
  const m = /^data:([^,]*?)(;base64)?,([^#]*)/s.exec(url);
  if (!m) return null;
  let body = unescape(m[3]);
  if (m[2]) {
    body = body.replace(/[\t\n\f\r ]+/g, '');
    if (body.length % 4 === 0) body = body.replace(/={1,2}$/, '');
    if (body.length % 4 === 1 || /[^A-Za-z0-9+/]/.test(body)) return null;
  }
  const bytes = Buffer.from(body, m[2] ? 'base64' : 'latin1');
  return { status: 200, statusText: 'OK', headers: [['content-type', m[1] || 'text/plain;charset=US-ASCII']], bytes };
};

// In-memory HTTP cache per browser context (RFC 9111 subset). The limit in
// bytes is for all contexts together.
const CACHE_MAX_ENTRIES = 2048;
const CACHE_MAX_BYTES = 96 * 1024 * 1024;
const CACHE_MAX_UNCHECKED = 8 * 1024 * 1024;
const CACHE_MAX_ITEM = 12 * 1024 * 1024;
const CACHEABLE_STATUS = new Set([200, 203, 204, 206, 300, 301, 404, 405, 410, 414, 501]);

const _ccEmpty = Object.freeze({ _maxAge: null, _swr: null, _noStore: false, _noCache: false, _mustRevalidate: false, _public: false, _private: false });
const _ccCache = new Map();
const parseCC = header => {
  if (!header) return _ccEmpty;
  const cached = _ccCache.get(header);
  if (cached !== undefined) return cached;
  const out = {};
  const re = /([!#$%&'*+\-.^_`|~0-9A-Za-z]+)(?:\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^,\s]*)))?/g;
  for (let m; (m = re.exec(header)); ) {
    const k = m[1].toLowerCase();
    if (!(k in out)) out[k] = m[2] !== undefined ? m[2].replace(/\\(.)/g, '$1') : (m[3] ?? true);
  }
  const ma = out['max-age'];
  out._maxAge = typeof ma === 'string' && /^\d+$/.test(ma) ? Number(ma) : null;
  const swr = out['stale-while-revalidate'];
  out._swr = typeof swr === 'string' && /^\d+$/.test(swr) ? Number(swr) : null;
  out._noStore = !!out['no-store'];
  out._noCache = !!out['no-cache'];
  out._mustRevalidate = !!out['must-revalidate'];
  out._public = !!out.public;
  out._private = !!out.private;
  if (header.length <= 128) {
    if (_ccCache.size >= 32) _ccCache.clear();
    _ccCache.set(header, out);
  }
  return out;
};
const _mimeEmpty = Object.freeze({ mime: '', charset: '' });
const _mimeCache = new Map();
const fastExtractMime = ct => {
  if (!ct) return _mimeEmpty;
  let hit = _mimeCache.get(ct);
  if (hit !== undefined) return hit;
  const extracted = extractMime([ct]);
  hit = { mime: extracted?.essence ?? '', charset: extracted?.params.get('charset') ?? '' };
  if (ct.length <= 128) {
    if (_mimeCache.size >= 64) _mimeCache.clear();
    _mimeCache.set(ct, hit);
  }
  return hit;
};
let _lastDateStr = '', _lastDateMs = NaN;
const fastDateParse = s => {
  if (s === _lastDateStr) return _lastDateMs;
  const ms = Date.parse(s);
  _lastDateStr = s;
  _lastDateMs = ms;
  return ms;
};
const idxLookup = (idx, name) => {
  if (!idx) return null;
  const v = idx[name];
  return v === undefined ? null : (typeof v === 'string' ? v : v.join(', '));
};
let _lowHdr = Object.create(null), _lowHdrCount = 0;
const BAD_FAST_URL = /[#\\\x00-\x20\x7f-\uffff]/;
const headerIdx = list => {
  const n = list.length;
  let idx = list._hidx;
  if (idx && list._hlen === n) return idx;
  idx = Object.create(null);
  for (let i = 0; i < n; i++) {
    const pair = list[i];
    const k = pair[0];
    let low = _lowHdr[k];
    if (low === undefined) {
      low = k.toLowerCase();
      if (_lowHdrCount >= 256) { _lowHdr = Object.create(null); _lowHdrCount = 0; }
      _lowHdr[k] = low;
      _lowHdrCount++;
    }
    const prev = idx[low];
    if (prev === undefined) idx[low] = pair[1];
    else if (typeof prev === 'string') idx[low] = [prev, pair[1]];
    else prev.push(pair[1]);
  }
  list._hidx = idx;
  list._hlen = n;
  return idx;
};
// Callers use lowercase names, including Vary tokens normalized at insertion.
const headerLookup = (list, name) => {
  if (list.length === 0) return null;
  const v = headerIdx(list)[name];
  return v === undefined ? null : (typeof v === 'string' ? v : v.join(', '));
};
// The native transport already delivers an ordered list. Node provides
// a Headers-like view in addition to its wire list.
const transportHeader = (response, name) => {
  if (Array.isArray(response.headers)) return headerLookup(response.headers, name);
  return response.headers.get(name);
};
const headerLookupAll = (list, low) => {
  if (list.length === 0) return null;
  const v = headerIdx(list)[low];
  return v === undefined ? null : (typeof v === 'string' ? [v] : v.slice());
};
let _tsMs = -1, _tsStr = '', _nowStr = '';
const tsStrOf = ms => {
  if (ms !== _tsMs) { _tsMs = ms; _nowStr = String(ms); _tsStr = String(ms / 1000); }
  return _tsStr;
};
const nowStrOf = ms => {
  if (ms !== _tsMs) { _tsMs = ms; _nowStr = String(ms); _tsStr = String(ms / 1000); }
  return _nowStr;
};
const perfTsStr = p => (Math.floor(p) === p ? tsStrOf(p) : String(p / 1000));

const entryMeta = (entry) => {
  let m = entry._meta;
  if (m) return m;
  const headers = entry.headers;
  const ctVals = headerLookupAll(headers, 'content-type');
  const extracted = ctVals ? extractMime(ctVals) : null;
  const mime = extracted?.essence ?? '';
  const charset = extracted?.params.get('charset') ?? '';
  let hb = 17 + entry.statusText.length;
  for (let i = 0; i < headers.length; i++) hb += headers[i][0].length + headers[i][1].length + 4;
  const blen = entry.bytes.length;
  m = {
    extracted,
    mime,
    charset,
    isJs: javascriptMime(mime),
    isBadScriptMime: /^(?:(?:audio|image|video)\/|text\/csv$)/.test(mime) && !mime.endsWith('+json'),
    contentType: ctVals ? ctVals.join(', ') : '',
    disposition: headerLookup(headers, 'content-disposition') ?? '',
    cacheControl: headerLookup(headers, 'cache-control') ?? '',
    varyRaw: headerLookup(headers, 'vary') ?? '',
    contentEncoding: headerLookup(headers, 'content-encoding') ?? '',
    serverTiming: headerLookup(headers, 'server-timing') ?? '',
    nosniff: isNoSniff(headers),
    headerBytes: hb,
    blenStr: String(blen),
    encLenStr: String(hb + blen),
    headersObj: headerObject(headers, null),
    headersJson: null,
    urlJson: null,
    diskRespPrefix: null,
    rawHeadersObj: null,
    rawHeadersJson: null,
    headersText: null,
    headersTextJson: null,
  };
  entry._meta = m;
  return m;
};

let _lastOrig = '';
let _lastOrigInfo = null;
const fastOriginInfo = origin => {
  if (origin === _lastOrig && _lastOrigInfo !== null) return _lastOrigInfo;
  let isHttps = false;
  let off = 0;
  if (origin.startsWith('http://')) { off = 7; }
  else if (origin.startsWith('https://')) { isHttps = true; off = 8; }
  else {
    _lastOrig = origin;
    _lastOrigInfo = { ok: false, isHttps: false, trustworthy: false };
    return _lastOrigInfo;
  }
  const hostPort = origin.slice(off);
  let host = hostPort;
  let portStr = '';
  if (hostPort.charCodeAt(0) === 91) {
    const rb = hostPort.indexOf(']');
    if (rb > 0) {
      host = hostPort.slice(0, rb + 1);
      if (rb + 1 < hostPort.length && hostPort.charCodeAt(rb + 1) === 58) portStr = hostPort.slice(rb + 2);
    }
  } else {
    const col = hostPort.indexOf(':');
    if (col >= 0) {
      host = hostPort.slice(0, col);
      portStr = hostPort.slice(col + 1);
    }
  }
  if (portStr !== '' && BAD_PORTS.has(Number(portStr))) {
    _lastOrig = origin;
    _lastOrigInfo = { ok: false, isHttps, trustworthy: false };
    return _lastOrigInfo;
  }
  const trustworthy = isHttps || host === 'localhost' || host.endsWith('.localhost') || host === '127.0.0.1' || host === '[::1]';
  _lastOrig = origin;
  _lastOrigInfo = { ok: true, isHttps, trustworthy };
  return _lastOrigInfo;
};

const fastSameOriginRef = (refArg, origin, rp, defaultRef) => {
  if (refArg === undefined || refArg === 'about:client') return defaultRef;
  if (refArg === '') return null;
  if (typeof refArg !== 'string') return undefined;
  if (refArg.length <= origin.length || refArg.charCodeAt(origin.length) !== 47 || !refArg.startsWith(origin)) return undefined;
  if (refArg.indexOf('#') >= 0 || refArg.indexOf('/./') >= 0 || refArg.indexOf('/../') >= 0 || refArg.endsWith('/.') || refArg.endsWith('/..')) return undefined;
  if (rp === 'no-referrer') return null;
  if (rp === 'origin' || rp === 'strict-origin') return origin + '/';
  return refArg;
};

const fastReqProfile = (frame, page, origin, oInfo, kind, mode, dest) => {
  const siteUrl = frame.site;
  const rp = frame.referrerPolicy;
  const ua = page.userAgent;
  let cache = frame._fastReqCache;
  if (!cache || frame._fastReqSite !== siteUrl || frame._fastReqRp !== rp || frame._fastReqUa !== ua || frame._fastReqOrig !== origin) {
    let ref = null;
    if (siteUrl && (siteUrl.startsWith('http://') || siteUrl.startsWith('https://'))) {
      ref = refererFor(rp, siteUrl, { origin, protocol: oInfo.isHttps ? 'https:' : 'http:' });
    }
    cache = Object.create(null);
    frame._fastReqCache = cache;
    frame._fastReqSite = siteUrl;
    frame._fastReqRp = rp;
    frame._fastReqUa = ua;
    frame._fastReqOrig = origin;
    frame._fastReqRef = ref;
  }
  const key = kind + '|' + mode + '|' + (dest || '');
  let prof = cache[key];
  if (prof !== undefined) return prof;
  const acceptVal = ACCEPT[kind] ?? '*/*';
  const ref = frame._fastReqRef;
  const basePairs = [
    ['accept', acceptVal],
    ['accept-language', 'en-US,en;q=0.9'],
    ['user-agent', ua],
  ];
  const baseOut = [
    ['Accept', acceptVal],
    ['Accept-Language', 'en-US,en;q=0.9'],
    ['User-Agent', ua],
  ];
  const secPairs = [];
  const secOut = [];
  let jsonTail = '}';
  if (oInfo.trustworthy) {
    const script = kind === 'fetch' || kind === 'xhr' || kind === 'eventsource' || kind === 'module' ||
      ((kind === 'script' || kind === 'media' || kind === 'image' || kind === 'font' || kind === 'stylesheet') && mode === 'cors');
    const sfd = kind === 'stylesheet' ? 'style' : kind === 'media' ? 'video' : kind === 'module' ? (dest || 'script') :
      (kind === 'fetch' || kind === 'xhr' || kind === 'eventsource') ? 'empty' : kind;
    const sfm = (script || kind === 'font') ? mode : kind === 'worker' ? 'same-origin' : 'no-cors';
    secPairs.push(['sec-fetch-dest', sfd], ['sec-fetch-mode', sfm], ['sec-fetch-site', 'same-origin']);
    secOut.push(['Sec-Fetch-Dest', sfd], ['Sec-Fetch-Mode', sfm], ['Sec-Fetch-Site', 'same-origin']);
    jsonTail = ',"sec-fetch-dest":' + JSON.stringify(sfd) + ',"sec-fetch-mode":' + JSON.stringify(sfm) + ',"sec-fetch-site":"same-origin"}';
  }
  const jsonHead = '{"accept":' + JSON.stringify(acceptVal) + ',"accept-language":"en-US,en;q=0.9","user-agent":' + JSON.stringify(ua);
  const pairs = ref ? basePairs.concat([['referer', ref]], secPairs) : basePairs.concat(secPairs);
  const outbound = ref ? baseOut.concat([['Referer', ref]], secOut) : baseOut.concat(secOut);
  Object.defineProperty(outbound, '_json', { value: JSON.stringify(outbound) });
  const json = ref ? (jsonHead + ',"referer":' + JSON.stringify(ref) + jsonTail) : (jsonHead + jsonTail);
  prof = { basePairs, baseOut, secPairs, secOut, jsonHead, jsonTail, pairs, outbound, json, ref: ref || '', hasSiteRef: !!(siteUrl && (siteUrl.startsWith('http://') || siteUrl.startsWith('https://'))) };
  cache[key] = prof;
  return prof;
};

const EMPTY_COOKIES = [];

export const tryFastCacheFetch = (net, page, frame, data) => {
  const kind = data.kind;
  if (kind !== 'module' && kind !== 'script' && kind !== 'stylesheet' && kind !== 'font') return null;
  if (data.method !== undefined && data.method !== 'GET') return null;
  if (data.stream || data.body || data.integrity || data.policed || data.freshFont) return null;
  if (data.asker !== undefined || data.policy !== undefined || data.sourceSite !== undefined) return null;
  if (data.headers && data.headers.length > 0) return null;
  if (data.cache !== undefined && data.cache !== 'default') return null;
  if (net.offline || net.cacheDisabled || net.blocked.length !== 0 || net._extraKeys.length !== 0 || net._hasIntercepts) return null;
  const ctx = page.context;
  if (ctx.services || frame.serviceWorker || frame.opaque || page.browser.blockRequest || !ctx.cookies.empty || !ctx.logins.empty) return null;
  const httpCache = ctx.httpCache;
  if (!httpCache) return null;
  const origin = frame.origin;
  const url = data.url;
  if (!origin || origin === 'null' || url.length <= origin.length || url.charCodeAt(origin.length) !== 47 || !url.startsWith(origin)) return null;
  if (url.indexOf('#') >= 0) return null;
  const cookies = data.credentials !== 'omit';
  const nowMs = Date.now();
  const entry = httpCache.lookupFast(url, cookies, nowMs);
  if (!entry) return null;
  const oInfo = fastOriginInfo(origin);
  if (!oInfo.ok) return null;
  if ((kind === 'script' || kind === 'stylesheet') && (data.charset || (frame.charset && frame.charset !== 'UTF-8'))) return null;
  const mode = data.mode !== undefined ? data.mode : (kind === 'stylesheet' ? 'no-cors' : 'cors');
  const dest = data.dest;
  const prof = fastReqProfile(frame, page, origin, oInfo, kind, mode, dest);
  const resolvedRef = prof.hasSiteRef ? fastSameOriginRef(data.referrer, origin, frame.referrerPolicy, frame._fastReqRef) : null;
  if (resolvedRef === undefined) return null;
  const meta = entryMeta(entry);
  if ((kind === 'script' || kind === 'stylesheet') && meta.nosniff && !(kind === 'stylesheet' ? meta.mime === 'text/css' : meta.isJs)) return null;
  if ((kind === 'script' || (kind === 'module' && (dest === undefined || dest === 'script'))) && meta.isBadScriptMime) return null;
  const netState = page._netState;
  if (netState === null) return null;
  const bytes = entry.bytes;
  const isBin = kind === 'font' || (kind === 'module' && meta.mime === 'application/wasm');
  let bodyHandle = 0;
  let bodyText = '';
  if (bytes.length >= 256 && typeof Process !== 'undefined' && Process.cacheBody) {
    if (isBin) {
      let h = bytes._binHandle;
      if (h === undefined) {
        h = Process.cacheBody(bytes.bytes, true) || -1;
        bytes._binHandle = h;
      }
      if (h <= 0) return null;
      bodyHandle = h;
    } else {
      let h = bytes._textHandle;
      if (h === undefined && bytes._rawHandle > 0 && (kind === 'module' || kind === 'worker' || kind === 'eventsource')) {
        h = bytes._rawHandle;
        bytes._textHandle = h;
      }
      if (h === undefined) return null;
      if (h <= 0) return null;
      bodyHandle = h;
    }
  } else if (isBin) {
    bodyText = bytes.toString('latin1');
  } else if (kind === 'module') {
    let s = bytes._smallModText;
    if (s === undefined) {
      s = textOf(bytes, { type: meta.contentType, kind: 'module', label: undefined, fallback: frame.charset });
      bytes._smallModText = s;
    }
    bodyText = s;
  } else {
    bodyText = textOf(bytes, { type: meta.contentType, kind, label: undefined, fallback: frame.charset });
  }
  const id = page.id + '.' + (++net._nextId);
  if (netState !== '') {
    const reqHdrsJson = resolvedRef === frame._fastReqRef
      ? prof.json
      : (resolvedRef ? (prof.jsonHead + ',"referer":' + JSON.stringify(resolvedRef) + prof.jsonTail) : (prof.jsonHead + prof.jsonTail));
    const tsStr = perfTsStr(performance.now());
    const nowStr = nowStrOf(nowMs);
    const type = TYPES[kind];
    if (frame._fastLoaderVal !== frame.loaderId) {
      frame._fastLoaderVal = frame.loaderId;
      frame._fastLoaderJson = JSON.stringify(frame.loaderId);
    }
    if (frame._fastDocUrlVal !== frame.url) {
      frame._fastDocUrlVal = frame.url;
      frame._fastDocUrlJson = JSON.stringify(frame.url);
    }
    const urlJson = meta.urlJson ?? (meta.urlJson = JSON.stringify(entry.url));
    let rp = meta.diskRespPrefix;
    if (rp === null) {
      const mh = meta.headersJson ?? (meta.headersJson = JSON.stringify(meta.headersObj));
      rp = '{"url":' + urlJson + ',"status":200,"statusText":' + JSON.stringify(entry.statusText) + ',"headers":' + mh + ',"mimeType":' + JSON.stringify(meta.mime) + ',"charset":' + JSON.stringify(meta.charset) + ',"connectionReused":false,"connectionId":0,"fromDiskCache":true,"fromServiceWorker":false,"fromPrefetchCache":false,"encodedDataLength":' + meta.headerBytes + ',"timing":{"requestTime":';
      meta.diskRespPrefix = rp;
    }
    const proto = entry.protocol || 'http/1.1';
    const sec = oInfo.isHttps ? 'secure' : 'insecure';
    const br = page.browser;
    if (br.writeFastCacheNet) {
      br.writeFastCacheNet(netState, id, frame._fastLoaderJson, frame._fastDocUrlJson, urlJson, reqHdrsJson, type, frame.id, rp, tsStr, nowStr, proto, sec, meta.blenStr, meta.encLenStr);
    } else {
      const wtStr = tsStrOf(nowMs);
      const blen = bytes.length;
      br.write('{"sessionId":"' + netState + '","method":"Network.requestWillBeSent","params":{"requestId":"' + id + '","loaderId":' + frame._fastLoaderJson + ',"documentURL":' + frame._fastDocUrlJson + ',"request":{"url":' + urlJson + ',"method":"GET","headers":' + reqHdrsJson + ',"mixedContentType":"none","initialPriority":"High","referrerPolicy":"strict-origin-when-cross-origin","isSameSite":true},"timestamp":' + tsStr + ',"wallTime":' + wtStr + ',"initiator":{"type":"parser"},"redirectHasExtraInfo":false,"type":"' + type + '","frameId":"' + frame.id + '","hasUserGesture":false}}');
      br.write('{"sessionId":"' + netState + '","method":"Network.requestServedFromCache","params":{"requestId":"' + id + '"}}');
      br.write('{"sessionId":"' + netState + '","method":"Network.responseReceived","params":{"requestId":"' + id + '","loaderId":' + frame._fastLoaderJson + ',"timestamp":' + tsStr + ',"type":"' + type + '","response":' + rp + tsStr + ',"proxyStart":-1,"proxyEnd":-1,"dnsStart":-1,"dnsEnd":-1,"connectStart":-1,"connectEnd":-1,"sslStart":-1,"sslEnd":-1,"workerStart":-1,"workerReady":-1,"workerFetchStart":-1,"workerRespondWithSettled":-1,"sendStart":0,"sendEnd":0,"pushStart":0,"pushEnd":0,"receiveHeadersStart":0,"receiveHeadersEnd":0},"responseTime":' + nowStr + ',"protocol":"' + proto + '","alternateProtocolUsage":"unspecifiedReason","securityState":"' + sec + '"},"hasExtraInfo":false,"frameId":"' + frame.id + '"}}');
      br.write('{"sessionId":"' + netState + '","method":"Network.dataReceived","params":{"requestId":"' + id + '","timestamp":' + tsStr + ',"dataLength":' + blen + ',"encodedDataLength":' + blen + '}}');
      br.write('{"sessionId":"' + netState + '","method":"Network.loadingFinished","params":{"requestId":"' + id + '","timestamp":' + tsStr + ',"encodedDataLength":' + (meta.headerBytes + blen) + '}}');
    }
  }
  if (net._hasBodies) net.rememberBody(id, bytes, meta.mime);
  frame.networkChanged();
  const proto = entry.protocol || 'http/1.1';
  const encLen = entry.wireBytes !== undefined ? entry.wireBytes : bytes.length;
  const timed = {
    pass: true, readable: true, hops: 0, from: 0, asked: 0, headers: 0, end: 0,
    encoded: encLen, decoded: bytes.length, kept: 1, protocol: proto, status: 200,
    mime: meta.mime, encoding: meta.contentEncoding, server: meta.serverTiming, secure: oInfo.isHttps,
  };
  const out = {
    status: 200, statusText: entry.statusText, timed, headers: entry.headers, url,
    redirected: false, crossed: false, hops: undefined, cors: false, muted: false,
    body: bodyText, cookies: EMPTY_COOKIES,
  };
  if (bodyHandle > 0) attachCachedBody(out, bodyHandle, bytes, isBin, meta, kind, frame);
  return out;
}

function attachCachedBody(out, bodyHandle, bytes, isBin, meta, kind, frame) {
  out._bodyHandle = bodyHandle;
  if (isBin) {
    out._getBody = () => bytes.toString('latin1');
    out._recache = () => { const nh = Process.cacheBody(bytes.bytes, true) || -1; bytes._binHandle = nh; return nh; };
    out._onEvict = () => { bytes._binHandle = undefined; };
  } else {
    out._getBody = () => textOf(bytes, { type: meta.contentType, kind, label: undefined, fallback: frame.charset });
    out._recache = () => {
      if (bytes._rawHandle > 0) return bytes._rawHandle;
      if (typeof bytes.bytes !== 'string') return 0;
      const nh = Process.cacheBody(bytes.bytes, 2) || 0;
      if (nh > 0) bytes._textHandle = nh;
      return nh;
    };
    out._onEvict = () => { bytes._textHandle = undefined; };
  }
}

const parseNvs = raw => {
  if (!raw || typeof raw !== 'string') return null;
  let keyOrder = false, params = false, except = null;
  let seenAny = false;
  let i = 0;
  const n = raw.length;
  const skipWs = () => { while (i < n && (raw[i] === ' ' || raw[i] === '\t')) i++; };
  const readStr = () => {
    if (raw[i] !== '"') return null;
    i++;
    let s = '';
    while (i < n && raw[i] !== '"') {
      if (raw[i] === '\\' && i + 1 < n) { i++; s += raw[i++]; }
      else s += raw[i++];
    }
    if (i >= n) return null;
    i++;
    return s;
  };
  const readList = () => {
    if (raw[i] !== '(') return null;
    i++;
    const items = [];
    for (;;) {
      skipWs();
      if (i >= n) return null;
      if (raw[i] === ')') { i++; return items; }
      const s = readStr();
      if (s === null) return null;
      items.push(s);
      if (i < n && raw[i] !== ')' && raw[i] !== ' ' && raw[i] !== '\t') return null;
    }
  };
  while (i < n) {
    skipWs();
    if (i >= n) break;
    const start = i;
    while (i < n && /[a-z0-9_\-.*]/.test(raw[i])) i++;
    const key = raw.slice(start, i);
    if (!key) return null;
    let val = true;
    if (i < n && raw[i] === '=') {
      i++;
      if (raw[i] === '?') {
        if (raw[i + 1] === '1') { val = true; i += 2; }
        else if (raw[i + 1] === '0') { val = false; i += 2; }
        else return null;
      } else if (raw[i] === '(') {
        val = readList();
        if (val === null) return null;
      } else return null;
    }
    // Skip any RFC 8941 parameters on member (e.g. ;foo=bar) or reject? Wait: ignore unknown keys.
    skipWs();
    if (i < n) {
      if (raw[i] !== ',') return null;
      i++;
    }
    if (key === 'key-order') {
      if (typeof val !== 'boolean') return null;
      keyOrder = val; seenAny = true;
    } else if (key === 'params') {
      if (typeof val !== 'boolean' && !Array.isArray(val)) return null;
      params = val; seenAny = true;
    } else if (key === 'except') {
      if (!Array.isArray(val)) return null;
      except = val; seenAny = true;
    }
  }
  if (!seenAny) return null;
  if (except !== null && params !== true) return null;
  return { keyOrder, params, except };
};
const nvsBase = url => { const i = url.indexOf('?'); return i < 0 ? url : url.slice(0, i); };
const nvsPairs = (url, nvs) => {
  const i = url.indexOf('?');
  if (i < 0) return [];
  const raw = url.slice(i + 1);
  if (!raw) return [];
  const pairs = raw.split('&').map(part => {
    const eq = part.indexOf('=');
    const k = eq < 0 ? part : part.slice(0, eq);
    const v = eq < 0 ? '' : part.slice(eq + 1);
    const dk = (() => { try { return decodeURIComponent(k.replace(/\+/g, ' ')); } catch { return k; } })();
    const dv = (() => { try { return decodeURIComponent(v.replace(/\+/g, ' ')); } catch { return v; } })();
    return [dk, dv];
  });
  let kept;
  if (nvs.params === true) {
    const exc = new Set(nvs.except || []);
    kept = pairs.filter(([k]) => exc.has(k));
  } else if (Array.isArray(nvs.params)) {
    const ign = new Set(nvs.params);
    kept = pairs.filter(([k]) => !ign.has(k));
  } else {
    kept = pairs;
  }
  if (nvs.keyOrder) kept.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return kept;
};
const nvsMatches = (a, b, nvs) => {
  if (nvsBase(a) !== nvsBase(b)) return false;
  const pa = nvsPairs(a, nvs), pb = nvsPairs(b, nvs);
  if (pa.length !== pb.length) return false;
  for (let i = 0; i < pa.length; i++) if (pa[i][0] !== pb[i][0] || pa[i][1] !== pb[i][1]) return false;
  return true;
};
const parseByteRange = raw => {
  if (!raw) return null;
  const m = /^bytes=(\d*)-(\d*)$/i.exec(raw.trim());
  if (!m || (!m[1] && !m[2])) return null;
  if (!m[1]) return { suffix: Number(m[2]) };
  const start = Number(m[1]), end = m[2] ? Number(m[2]) : null;
  if (end !== null && end < start) return null;
  return { start, end };
};
const parseContentRange = raw => {
  if (!raw) return null;
  const m = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(raw.trim());
  if (!m) return null;
  return { start: Number(m[1]), end: Number(m[2]), total: m[3] === '*' ? null : Number(m[3]) };
};
const sliceForRange = (entry, range) => {
  if (entry.status === 200) {
    const total = entry.bytes.length;
    let s, e;
    if (range.suffix !== undefined) {
      if (range.suffix <= 0 || total === 0) return null;
      s = Math.max(0, total - range.suffix);
      e = total - 1;
    } else {
      s = range.start;
      e = range.end === null ? total - 1 : Math.min(range.end, total - 1);
      if (s >= total || s > e) return null;
    }
    const bytes = entry.bytes.subarray(s, e + 1);
    const headers = entry.headers.filter(([k]) => !/^(content-range|content-length)$/i.test(k));
    headers.push(['content-range', `bytes ${s}-${e}/${total}`], ['content-length', String(bytes.length)]);
    return { status: 206, statusText: 'Partial Content', headers, bytes, fromDiskCache: true };
  }
  if (entry.status === 206 && entry.contentRange) {
    const { start: S, end: E, total: T } = entry.contentRange;
    if (range.suffix !== undefined) {
      if (T === null || E !== T - 1 || range.suffix <= 0 || range.suffix > entry.bytes.length) return null;
      const bytes = entry.bytes.subarray(entry.bytes.length - range.suffix);
      const s = T - range.suffix, e = T - 1;
      const headers = entry.headers.filter(([k]) => !/^(content-range|content-length)$/i.test(k));
      headers.push(['content-range', `bytes ${s}-${e}/${T}`], ['content-length', String(bytes.length)]);
      return { status: 206, statusText: 'Partial Content', headers, bytes, fromDiskCache: true };
    }
    const s = range.start, e = range.end;
    if (s < S) return null;
    if (e === null) {
      if (T === null || E !== T - 1) return null;
      const off = s - S;
      if (off >= entry.bytes.length) return null;
      const bytes = entry.bytes.subarray(off);
      const headers = entry.headers.filter(([k]) => !/^(content-range|content-length)$/i.test(k));
      headers.push(['content-range', `bytes ${s}-${E}/${T}`], ['content-length', String(bytes.length)]);
      return { status: 206, statusText: 'Partial Content', headers, bytes, fromDiskCache: true };
    }
    if (e > E) return null;
    const off = s - S;
    if (off >= entry.bytes.length) return null;
    const bytes = entry.bytes.subarray(off, Math.min(e - S + 1, entry.bytes.length));
    const headers = entry.headers.filter(([k]) => !/^(content-range|content-length)$/i.test(k));
    headers.push(['content-range', `bytes ${s}-${e}/${T ?? '*'}`], ['content-length', String(bytes.length)]);
    return { status: 206, statusText: 'Partial Content', headers, bytes, fromDiskCache: true };
  }
  return null;
};

// Names and passwords that servers took, by origin and realm, as the header
// that carries them. A path in a folder where one was asked for gets it unasked.
export class Logins {
  #origins = new Map(); // origin -> [{realm, value, folders}]
  empty = true;
  of(url, realm) { return this.#origins.get(url.origin)?.find(l => l.realm === realm)?.value ?? null; }
  near(url) {
    if (this.empty) return null;
    let best = null, length = 0;
    for (const l of this.#origins.get(url.origin) ?? [])
      for (const folder of l.folders)
        if (folder.length > length && url.pathname.startsWith(folder)) { best = l.value; length = folder.length; }
    return best;
  }
  keep(url, realm, value) {
    let list = this.#origins.get(url.origin);
    if (!list) this.#origins.set(url.origin, list = []);
    let l = list.find(x => x.realm === realm);
    if (!l) list.push(l = {realm, value, folders:[]});
    l.value = value;
    this.empty = false;
    const folder = url.pathname.slice(0, url.pathname.lastIndexOf('/') + 1);
    if (l.folders.some(x => folder.startsWith(x))) return;
    l.folders = [...l.folders.filter(x => !x.startsWith(folder)).slice(-9), folder];
  }
  drop(url, realm, value) {
    const list = this.#origins.get(url.origin);
    if (list) {
      const next = list.filter(l => l.realm !== realm || l.value !== value);
      if (next.length) this.#origins.set(url.origin, next);
      else this.#origins.delete(url.origin);
      this.empty = this.#origins.size === 0;
    }
  }
  clearOrigin(origin) { this.#origins.delete(origin); this.empty = this.#origins.size === 0; }
  clear() { this.#origins.clear(); this.empty = true; }
}

// Caches with contents, the one that was longest without a new entry first.
const filled = new Set();
let filledBytes = 0;
// Answers that are never fresh and can't be checked with the server, oldest
// first, and their caches. Only force-cache and only-if-cached read them.
const unchecked = new Map();
let uncheckedBytes = 0;
// The native host has two bytes for each one that it read as text.
const bodySize = ({ length, _bytes, _rawHandle }) => typeof _bytes !== 'string' ? length : _rawHandle > 0 ? 3 * length : 2 * length;

// Most requests have no followers. Allocate a promise only when another
// request actually needs to wait for this representation.
class PendingLoad {
  constructor(cache, key) {
    this.pending = cache.pending;
    this.key = key;
    this.pending.set(key, this);
  }
  get promise() {
    return this.waiting ??= new Promise(resolve => { this.resolve = resolve; });
  }
  done() {
    if (this.pending.get(this.key) === this) this.pending.delete(this.key);
    this.resolve?.();
  }
}

export class HttpCache {
  _entries = new Map(); // url -> entry[] (variants by Vary/cred)
  _byBase = new Map(); // base url -> Set<url> for No-Vary-Search entries
  _bytes = 0;
  _count = 0;
  pending = new Map(); // key -> PendingLoad for cold subresource coalescing

  _resize(n) {
    this._bytes += n;
    filledBytes += n;
    if (n > 0) { if (filled.size !== 1 || !filled.has(this)) { filled.delete(this); filled.add(this); } }
    else if (this._bytes === 0) filled.delete(this);
  }
  _forget(e) {
    e.bytes.releaseRaw?.();
    this._resize(-e.size);
    this._count--;
    if (unchecked.delete(e)) uncheckedBytes -= e.size;
  }
  _dropOldest() { this._dropUrl(this._entries.keys().next().value); }
  _dropUrl(key) {
    const list = this._entries.get(key);
    if (!list) return;
    for (const e of list) this._forget(e);
    this._entries.delete(key);
    const b = nvsBase(key);
    const set = this._byBase.get(b);
    if (set) { set.delete(key); if (!set.size) this._byBase.delete(b); }
  }
  clear() {
    for (const list of this._entries.values()) {
      for (const e of list) this._forget(e);
    }
    this._entries.clear(); this._byBase.clear();
  }
  clearOrigin(origin) {
    for (const [k] of [...this._entries]) {
      try { if (new URL(k).origin === origin) this._dropUrl(k); } catch {}
    }
  }
  invalidate(url) { this._dropUrl(url); }
  lookupFast(url, cred, now) {
    const list = this._entries.get(url);
    if (!list) return null;
    for (let i = list.length - 1; i >= 0; i--) {
      const entry = list[i];
      if (entry.cred !== cred || !entry.simpleVary) continue;
      if (entry.status !== 200 || entry.noCache) return null;
      const life = entry.maxAge !== null ? entry.maxAge : (entry.expiresLifetime !== null ? entry.expiresLifetime : entry.heuristicLifetime);
      if (life === null) return null;
      const dt = now - entry.storedAt;
      const elapsed = (dt > 0 ? dt / 1000 : 0) + entry.age;
      return elapsed < life ? entry : null;
    }
    return null;
  }
  lookup(url, reqHeaders, cred = true) {
    const exact = this._entries.get(url);
    if (exact) {
      for (let i = exact.length - 1; i >= 0; i--) {
        const entry = exact[i];
        if (entry.cred !== cred) continue;
        let ok = true;
        const vary = entry.vary;
        for (let j = 0; j < vary.length; j++) {
          if ((headerLookup(reqHeaders, vary[j][0]) ?? '') !== vary[j][1]) { ok = false; break; }
        }
        if (ok) return entry;
      }
    }
    if (this._byBase.size > 0) {
      const candidates = this._byBase.get(nvsBase(url));
      if (candidates) {
        for (const u of candidates) {
          if (u === url) continue;
          const list = this._entries.get(u);
          if (!list) continue;
          for (let i = list.length - 1; i >= 0; i--) {
            const entry = list[i];
            if (entry.cred !== cred || !entry.nvs) continue;
            if (!nvsMatches(entry.url, url, entry.nvs)) continue;
            let ok = true;
            const vary = entry.vary;
            for (let j = 0; j < vary.length; j++) {
              if ((headerLookup(reqHeaders, vary[j][0]) ?? '') !== vary[j][1]) { ok = false; break; }
            }
            if (ok) return entry;
          }
        }
      }
    }
    return null;
  }
  elapsed(entry, now = Date.now()) {
    return Math.max(0, (now - entry.storedAt) / 1000) + entry.age;
  }
  lifetime(entry) {
    if (entry.maxAge !== null) return entry.maxAge;
    if (entry.expiresLifetime !== null) return entry.expiresLifetime;
    if (entry.heuristicLifetime !== null) return entry.heuristicLifetime;
    return null;
  }
  isFresh(entry, reqCC = null, now = Date.now()) {
    if (entry.noCache) return false;
    const life = this.lifetime(entry);
    if (life === null) return false;
    const elapsed = this.elapsed(entry, now);
    if (reqCC) {
      const ma = typeof reqCC['max-age'] === 'string' && /^\d+$/.test(reqCC['max-age']) ? Number(reqCC['max-age']) : null;
      const mf = typeof reqCC['min-fresh'] === 'string' && /^\d+$/.test(reqCC['min-fresh']) ? Number(reqCC['min-fresh']) : null;
      const msRaw = reqCC['max-stale'];
      const ms = msRaw === true ? true : (typeof msRaw === 'string' && /^\d+$/.test(msRaw) ? Number(msRaw) : null);
      if (ma !== null && elapsed >= ma) return false;
      if (mf !== null && elapsed + mf >= life) return false;
      if (elapsed < life) return true;
      return ms !== null && !entry.mustRevalidate && (ms === true || elapsed - life < ms);
    }
    return elapsed < life;
  }
  canSwr(entry, now = Date.now()) {
    if (entry.noCache || entry.swr === null) return false;
    const life = this.lifetime(entry);
    if (life === null) return false;
    return this.elapsed(entry, now) < life + entry.swr;
  }
  store(url, status, statusText, resHeaders, reqHeaders, bytes, cred = true, method = 'GET', protocol, preIdx = null, trustedFast = false) {
    if (status === 304 || !bytes || bytes.length > CACHE_MAX_ITEM) return;
    const rIdx = preIdx ?? (resHeaders.length ? headerIdx(resHeaders) : null);
    const cacheControl = idxLookup(rIdx, 'cache-control');
    const cc = parseCC(cacheControl);
    if (cc._noStore) { this._dropUrl(url); return; }
    const varyRaw = idxLookup(rIdx, 'vary') || '';
    const vary = [];
    let simpleVary = true;
    if (varyRaw) {
      for (const part of varyRaw.split(',')) {
        const name = part.trim().toLowerCase();
        if (!name) continue;
        if (name === '*') { this._dropUrl(url); return; }
        const value = headerLookup(reqHeaders, name) ?? '';
        vary.push([name, value]);
        if (value !== '' || (name !== 'origin' && name !== 'accept-encoding' && name !== 'cookie' &&
            name !== 'authorization' && name !== 'range')) simpleVary = false;
      }
    }
    if (!trustedFast && headerLookup(reqHeaders, 'authorization') !== null && !cc._public && !cc._mustRevalidate && cc['s-maxage'] === undefined)
      return;
    const maxAge = cc._maxAge;
    const expiresRaw = idxLookup(rIdx, 'expires');
    const dateRaw = idxLookup(rIdx, 'date');
    const dateMs = dateRaw ? fastDateParse(dateRaw) : NaN;
    const now = Date.now();
    const refMs = Number.isFinite(dateMs) ? dateMs : now;
    let expiresLifetime = null;
    if (expiresRaw !== null) {
      const expMs = fastDateParse(expiresRaw);
      expiresLifetime = Number.isFinite(expMs) ? (expMs - refMs) / 1000 : 0;
    }
    const ageRaw = idxLookup(rIdx, 'age');
    const age = Math.max((now - refMs) / 1000, ageRaw && /^\d+$/.test(ageRaw.trim()) ? Number(ageRaw.trim()) : 0);
    const etag = idxLookup(rIdx, 'etag');
    const lastModified = idxLookup(rIdx, 'last-modified');
    const explicit = maxAge !== null || expiresLifetime !== null || cc._public || cc._private || cc._noCache || etag || lastModified;
    if (method !== 'GET' && maxAge === null && expiresLifetime === null) return;
    if (!CACHEABLE_STATUS.has(status) && !explicit) return;
    const pragmaRaw = !cacheControl ? idxLookup(rIdx, 'pragma') : null;
    const noCache = cc._noCache || (pragmaRaw !== null && pragmaRaw.toLowerCase().includes('no-cache'));
    let heuristicLifetime = null;
    if (maxAge === null && expiresLifetime === null && !noCache && lastModified && (CACHEABLE_STATUS.has(status) || cc._public)) {
      const lmMs = fastDateParse(lastModified);
      if (Number.isFinite(lmMs) && lmMs < refMs) heuristicLifetime = ((refMs - lmMs) / 1000) * 0.1;
    }
    const swr = cc._swr;
    const nvsRaw = idxLookup(rIdx, 'no-vary-search');
    const nvs = nvsRaw ? parseNvs(nvsRaw) : null;
    const contentRange = status === 206 ? parseContentRange(idxLookup(rIdx, 'content-range')) : null;
    const sig = vary.length === 0 ? (cred ? '1' : '0') : vary.length === 1 ? ((cred ? '1\0' : '0\0') + vary[0][0] + '\0' + vary[0][1]) : JSON.stringify([cred, vary]);
    let cleanHeaders;
    if (trustedFast) {
      cleanHeaders = resHeaders;
    } else {
      cleanHeaders = [];
      for (let i = 0; i < resHeaders.length; i++) {
        const k = resHeaders[i][0];
        const kl = k.length;
        if (kl === 10 || kl === 11) {
          const c0 = k.charCodeAt(0);
          if ((c0 === 115 || c0 === 83) && /^set-cookie2?$/i.test(k)) continue;
        }
        cleanHeaders.push([k, resHeaders[i][1]]);
      }
    }
    const entry = {
      url, status, statusText, protocol, headers: cleanHeaders, bytes,
      storedAt: now, age, maxAge, expiresLifetime, heuristicLifetime, swr, noCache,
      mustRevalidate: cc._mustRevalidate, etag, lastModified, vary, simpleVary, cred, nvs, contentRange, sig, size: bodySize(bytes), _meta: null,
    };
    const existing = this._entries.get(url);
    const list = existing ?? [];
    // Retain before releasing any replaced variant in case bytes is reused (e.g. 304 merge).
    bytes.retainRaw?.();
    let prevIdx = -1;
    for (let i = 0; i < list.length; i++) {
      if (list[i].sig === sig) { prevIdx = i; break; }
    }
    if (prevIdx >= 0) {
      this._forget(list[prevIdx]);
      list.splice(prevIdx, 1);
    }
    list.push(entry);
    if (existing !== undefined) this._entries.delete(url);
    this._entries.set(url, list);
    if (nvs) {
      const b = nvsBase(url);
      let set = this._byBase.get(b);
      if (!set) { set = new Set(); this._byBase.set(b, set); }
      set.add(url);
    }
    this._resize(entry.size);
    this._count++;
    const canCheck = status !== 206 && (etag || lastModified), life = noCache ? null : this.lifetime(entry);
    if (!canCheck && (life === null || age >= life + (swr ?? 0))) {
      unchecked.set(entry, this);
      uncheckedBytes += entry.size;
      // The last one stays, whatever its size.
      while (uncheckedBytes > CACHE_MAX_UNCHECKED && unchecked.size > 1) {
        const [{ url }, cache] = unchecked.entries().next().value;
        // A page can still wait for them. This reads those that the native host has outside.
        for (const e of cache._entries.get(url)) void e.bytes.bytes;
        cache._dropUrl(url);
      }
    }
    while (this._count > CACHE_MAX_ENTRIES) this._dropOldest();
    while (filledBytes > CACHE_MAX_BYTES) filled.values().next().value._dropOldest();
    return entry;
  }
}

const parseIntegrity = raw => {
  if (!raw || typeof raw !== 'string') return [];
  const out = [];
  for (const tok of raw.split(/[\t\n\f\r ]+/)) {
    const dash = tok.indexOf('-');
    if (dash <= 0) continue;
    const alg = tok.slice(0, dash).toLowerCase();
    if (alg !== 'sha256' && alg !== 'sha384' && alg !== 'sha512') continue;
    const rest = tok.slice(dash + 1);
    const q = rest.indexOf('?');
    const digest = q < 0 ? rest : rest.slice(0, q);
    if (!/^[\w+/-]+=*$/.test(digest)) continue;
    out.push({ bits: Number(alg.slice(3)), digest });
  }
  return out;
};
const verifyIntegrity = (list, bytes) => {
  if (!list.length) return true;
  const maxBits = Math.max(...list.map(x => x.bits));
  const strongest = list.filter(x => x.bits === maxBits);
  const actual = shaBase64(maxBits, bytes).replace(/=+$/, '');
  for (const item of strongest) {
    if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(item.digest)) continue;
    const norm = item.digest.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
    if (norm === actual) return true;
  }
  return false;
};
const ORB_NEVER_SNIFFED = new Set([
  'application/gzip', 'application/pdf', 'application/x-gzip', 'application/x-protobuf',
  'application/zip', 'text/event-stream', 'text/vtt', 'multipart/byteranges',
]);
const isOrbNeverSniffed = mime => mime.startsWith('font/') || ORB_NEVER_SNIFFED.has(mime);
const isOrbBlocklisted = mime => mime === 'text/html' || mime === 'text/xml' || mime === 'application/xml' ||
  (mime.endsWith('+xml') && mime !== 'image/svg+xml' && mime !== 'application/dash+xml') || mime === 'application/json' || mime === 'text/json' ||
  mime.endsWith('+json') || mime === 'text/plain';
const hasMediaMagic = b => {
  if (b.length < 4) return false;
  const s = b.toString('latin1', 0, Math.min(b.length, 16));
  return s.startsWith('\x89PNG') || s.startsWith('\xff\xd8\xff') || s.startsWith('GIF87a') || s.startsWith('GIF89a') ||
    (s.startsWith('RIFF') && s.slice(8, 12) === 'WEBP') || s.startsWith('BM') || s.startsWith('\0\0\x01\0') ||
    s.startsWith('OggS') || s.startsWith('\x1a\x45\xdf\xa3') || s.startsWith('ID3') || s.startsWith('fLaC') ||
    (s.length >= 8 && s.slice(4, 8) === 'ftyp') || (s.startsWith('RIFF') && s.slice(8, 12) === 'WAVE');
};
// A prefix that is neither recognizable data nor a complete script is
// inconclusive (null). Only true permits use of the response bytes.
const orbAllowsSniffedBody = (bytes, contentType, hint) => {
  if (!bytes.length) return false;
  if (hasMediaMagic(bytes)) return true;
  const enc = sniffBom(bytes) ?? inHeader(contentType) ?? hint;
  let text;
  if (enc) {
    text = decodeAs(bytes, enc);
  } else {
    text = decodeAs(bytes, 'UTF-8');
    if (text.includes('\ufffd')) text = bytes.toString('latin1');
  }
  const trimmed = text.replace(/^\ufeff/, '').trim();
  if (!trimmed) return false;
  if (/^<(?:!doctype|html|head|script|iframe|h1|div|font|table|a|style|title|b|body|br|p|!--|\?xml)\b/i.test(trimmed)) return false;
  try { JSON.parse(trimmed); return false; } catch {}
  try { new Function(text); return true; } catch {
    // Keep incomplete markup and structured data blocked as well.
    return /^[<{\[]/.test(trimmed) ? false : null;
  }
};

const DIRECT_PENDING = {};

class FastControl {
  constructor(net, id, frame, data, streams, engine, base, navigation, prep) {
    this.net = net;
    this.id = id;
    this.frame = frame;
    this.data = data;
    this.streams = streams;
    this.engine = engine;
    this.base = base;
    this.navigation = navigation;
    this.prep = prep;
    this.reqId = -1;
    this.aborted = false;
    this.settled = false;
    this.ac = null;
  }
  abort() {
    if (this.aborted) return;
    this.aborted = true;
    if (this.reqId >= 0) {
      const rid = this.reqId;
      this.reqId = -1;
      transportFetch.cancel(rid);
      this.net._cancelFast(this);
    }
    if (this.ac) this.ac.abort();
  }
  getController() {
    if (!this.ac) {
      this.ac = new AbortController();
      if (this.aborted) this.ac.abort();
    }
    return this.ac;
  }
  onResp(r) { this.net._onFastResp(this, r, this.prep.startedMs); }
  onErr(e) { this.net._onFastErr(this, e); }
}

export class PageNetwork {
  #page;
  _nextId = 0;
  #bodies = new Map();
  _hasBodies = false;
  #paused = new Map();
  #inflight = new Map();
  bypass = new Set();
  #intercepts = new Map();
  _hasIntercepts = false;
  #extraHeaders = {};
  _extraKeys = [];
  get extraHeaders() { return this.#extraHeaders; }
  set extraHeaders(v) { this.#extraHeaders = v || {}; this._extraKeys = Object.keys(this.#extraHeaders); }
  blocked = [];
  offline = false;
  cacheDisabled = false;
  get critical() {
    for (const r of this.#inflight.values()) if (r.critical) return true;
    return false;
  }

  constructor(page) { this.#page = page; }
  // Whether the emulated conditions keep requests from a URL.
  unreachable(url) { return this.offline || isBadPort(url) || this.blocked.some(p => globToRegExp('*' + p + '*').test(url)); }

  // Does the frame's document have requests under way?
  busy(frame) {
    for (const r of this.#inflight.values()) if (r.frame === frame && !r.quiet) return true;
    return false;
  }
  rememberBody(id, bytes, mime) {
    if (this._hasBodies) this.#remember(id, bytes, mime);
  }
  // Abandons every request of the frame's document.
  cancelDocument(frame, id) {
    const current = this.#inflight.get(id);
    if (current?.frame === frame) current.control.abort();
  }
  cancel(frame, except) {
    for (const [id,r] of this.#inflight) if (r.frame === frame && id !== except && !r.keepalive) r.control.abort();
  }

  #finishLoad(prep, id, frame) {
    prep?.coalesceSlot?.done();
    this.#inflight.delete(id);
    frame.networkChanged();
  }
  // Loads a URL for a frame. Resolves to {error} or {status, statusText, headers, url, bytes, type}.
  load(frame, options) {
    const { kind, url, method = 'GET', headers = [], body, stream, integrity, referer, required, policy,
      freshFont, sourceSite, bodySourceNull, asker, cache = 'default', bypassWorkers, requestId,
      control = new AbortController(), keepalive, loaderId, mode = kind === 'stylesheet' ? 'no-cors' : 'cors',
      dest, credentials = 'same-origin', referrer } = options;
    const page = this.#page;
    const id = requestId ?? `${page.id}.${++this._nextId}`;
    const critical = kind === 'document' || kind === 'stylesheet' || kind === 'image' || kind === 'script' || kind === 'module' || kind === 'font';
    this.#inflight.set(id, { control, frame, critical, quiet: kind === 'eventsource', keepalive: !!keepalive });
    const type = TYPES[kind] ?? 'Other';
    const startedMs = performance.now();
    let prep;
    try {
      if (!frame.serviceWorker && !bypassWorkers && method === 'GET' && !body && headers.length === 0 &&
          !stream && !integrity && !referer && !required && !policy && !freshFont && !sourceSite &&
          !bodySourceNull && asker === undefined && cache === 'default') {
        prep = this.#tryFastPrep(page, frame, id, loaderId, type, url, kind, mode, dest, credentials, referrer, startedMs);
      }
      if (prep) {
        prep.asked = Math.round((performance.now() - startedMs) * 10) / 10;
        return transportFetch(url, {
          contextId: page.context.id, fresh: false, bodySourceNull: false,
          method: 'GET', headers: prep.outbound, signal: control.signal, urlJson: prep.urlJson,
        }).then(
          r => {
            const done = this.#tryFastComplete(page, frame, prep, r, control);
            if (done) {
              if (typeof done.then === 'function') {
                return done.then(
                  v => { this.#finishLoad(prep, id, frame); return v; },
                  e => { this.#finishLoad(prep, id, frame); throw e; }
                );
              }
              this.#finishLoad(prep, id, frame);
              return done;
            }
            // The general path resumes with these exact headers and unread body.
            // Interception, authentication and revalidation may change headers.
            if (prep.request.headers === prep.fastProf.pairs) prep.request.headers = prep.request.headers.slice();
            const resumed = { prep, r, coalesceSlot: prep.coalesceSlot };
            prep.coalesceSlot = null;
            return this.#loadSlow(frame, id, type, startedMs, control, resumed, options).then(
              v => { this.#finishLoad(prep, id, frame); return v; },
              e => { this.#finishLoad(prep, id, frame); throw e; }
            );
          },
          e => {
            const fail = this.#emitLoadFail(page, url, id, type, false, control.signal.aborted ? 'net::ERR_ABORTED' : errorText(e, true));
            this.#finishLoad(prep, id, frame);
            return fail;
          }
        );
      }
      return this.#loadSlow(frame, id, type, startedMs, control, undefined, options).then(
        v => { this.#finishLoad(prep, id, frame); return v; },
        e => { this.#finishLoad(prep, id, frame); throw e; }
      );
    } catch (e) {
      this.#finishLoad(prep, id, frame);
      return Promise.reject(e);
    }
  }
  async #loadSlow(frame, id, type, startedMs, control, fastResumed, { kind, url, navigation, method = 'GET', headers = [], body = null, redirect = 'follow', upload = false, charset: hint, credentials = 'same-origin', mode = kind === 'stylesheet' ? 'no-cors' : 'cors', cache = 'default', integrity = '', referer, referrer, policy, loaderId, part, progress, stream = false, bypassWorkers = false, sourceSite, keepalive = false, bodySourceNull = false, freshFont = false, dest, hops, follow, required, asker }) {
    const page = this.#page;
    const started = startedMs / 1000;
    const quietSW = !!(frame.serviceWorker || bypassWorkers);
    try {
      // What the page may know of how this went, see publishResource.
      const timed = { pass:true, hops:0, from:0, asked:0, headers:0 }, sinceStart = () => Math.round((performance.now() - startedMs) * 10) / 10;
      const emitNet = (method, params) => { if (!quietSW && page._netState !== '') page.emit('Network', method, params); };
      const emitServedFromCache = () => {
        if (quietSW || page._netState === '') return;
        const sid = page.singleNetSession();
        if (sid) page.browser.write(`{"sessionId":"${sid}","method":"Network.requestServedFromCache","params":{"requestId":"${id}"}}`);
        else page.emit('Network', 'Network.requestServedFromCache', { requestId: id });
      };
      const fail = (text, blockedReason) => {
        const msg = text || blockedReason || 'net::ERR_FAILED';
        if (!quietSW && text !== 'net::ERR_ABORTED') page.resourceError(url,id,msg);
        emitNet('Network.loadingFailed', { requestId: id, timestamp: performance.now() / 1000, type, errorText: text, canceled: text === 'net::ERR_ABORTED', ...(blockedReason ? { blockedReason } : {}) });
        return { error: msg };
      };
      // Both adapters track cancellation here, including when a native
      // transport reports only that the connection closed.
      const failed = (e, beforeHeaders = false) => fail(control.signal.aborted ? 'net::ERR_ABORTED' : errorText(e, beforeHeaders));
      const script = kind === 'fetch' || kind === 'xhr' || kind === 'eventsource' || kind === 'module' ||
        ((kind === 'script' || kind === 'media' || kind === 'image' || kind === 'font' || kind === 'stylesheet') && mode === 'cors');
      // Code from a data: URL has an origin of its own, not that of its frame.
      const origin = asker ?? frame.origin;
      const refuse = (hop, why) => {
        frame.console('error', `Access to ${kind === 'xhr' ? 'XMLHttpRequest' : kind} at '${hop}' from origin '${origin}' has been blocked by CORS policy: ${why}`);
        return fail('net::ERR_FAILED');
      };
      // Without a check that the other site shares it, only what a page can't
      // read out may come from there. This doesn't trust what the page's
      // process says about its request.
      const shared = script && mode !== 'no-cors';
      let tainted = false; // some hop left the page's origin
      let navTainted = false; // some navigation hop left its originating origin
      const reqOrigin = kind === 'document'
        ? (frame.navigationSource && /^https?:/.test(frame.navigationSource) ? new URL(frame.navigationSource).origin : origin)
        : (frame.opaque ? 'null' : origin);
      let sent = reqOrigin; // the Origin header's value
      let pass = null; // the preflight that let this request through
      const forget = () => { for (const k of pass ? [...allowed.keys()] : []) if (k.startsWith(pass)) allowed.delete(k); };
      const extraKeys = this._extraKeys;
      const fastCase = headers.length === 0 && extraKeys.length === 0;
      const cased = (k, overrides) => {
        if (fastCase && !overrides) return CASES.get(k) ?? k;
        const low = k.toLowerCase();
        return overrides?.find(([x]) => x.toLowerCase() === low)?.[0]
          ?? headers.find(([x]) => x.toLowerCase() === low)?.[0]
          ?? extraKeys.find(x => x.toLowerCase() === low)
          ?? CASES.get(low) ?? k;
      };
      let hop = url, redirected = null, redirectHasExtraInfo = false, crossed = false, droppedBody = false, prevInterceptionId = null;
      const firstFrom = kind === 'document' ? frame.navigationSource : (sourceSite || frame.site);
      let fetchSite = kind === 'document' && (!firstFrom || !(firstFrom.startsWith('http:') || firstFrom.startsWith('https:'))) ? 'none' : 'same-origin';
      for (let n = 0; n <= MAX_REDIRECTS; n++) {
        const target = new URL(hop);
        if (script && isBadPortObj(target)) return fail('net::ERR_UNSAFE_PORT');
        const isHttp = target.protocol === 'http:' || target.protocol === 'https:';
        const from = kind === 'document' ? frame.navigationSource : (sourceSite || frame.site);
        const crossOrigin = kind !== 'document' && isHttp && target.origin !== origin;
        if (crossOrigin) tainted = true;
        if (isHttp && reqOrigin && reqOrigin !== 'null' && target.origin !== reqOrigin) navTainted = true;
        if (fetchSite !== 'none' && isHttp) {
          const asker = kind === 'document' ? reqOrigin : origin;
          if (!asker || asker === 'null') fetchSite = 'cross-site';
          else if (target.origin !== asker) fetchSite = fetchSite !== 'cross-site' && sameSiteOrigin(asker, target) ? 'same-site' : 'cross-site';
        }
        if ((script || kind === 'image' || kind === 'worker') && mode === 'same-origin' && crossOrigin) return refuse(hop, 'the request\'s mode is "same-origin".');
        // Names and passwords in the addresses of a page's parts are a way to try
        // some out. Only those the page itself was opened with may be there.
        if ((target.username || target.password) && !redirected && !/^(?:document|xhr|fetch|worker|cspreport)$/.test(kind)) {
          let own = null;
          try { own = new URL(frame.url); } catch {}
          if (own?.origin !== target.origin || own.username !== target.username || own.password !== target.password)
            return refuse(hop, 'the address of a page\'s part has a name and password in it.');
        }
        const login = target.username ? 'Basic ' + Buffer.from(`${decodeURIComponent(target.username)}:${decodeURIComponent(target.password)}`).toString('base64') : null;
        if (target.username || target.password) { target.username = ''; target.password = ''; }
        const bare = target.href;
        if (this.cacheDisabled && cache === 'default') cache = 'reload';
        const cookies = !script && kind !== 'cspreport' && credentials !== 'omit' || (credentials !== 'omit' && (credentials === 'include' || !tainted));
        const cookie = !cookies || page.context.cookies.empty ? '' : page.context.cookies.header(target.href, from && (from.startsWith('http:') || from.startsWith('https:')) ? from : null, kind === 'document');
        const signs = cookies && isHttp;
        let given = signs && !page.context.logins.empty ? page.context.logins.near(target) : null;
        const own = signs && !(script && tainted) ? login : null;
        if (given && own) given = own;
        const canFastHdrs = fastCase && kind !== 'document' && method === 'GET' && !tainted && isHttp &&
          cache === 'default' && !referer && !required && !given && !cookie && !policy &&
          (!sourceSite || sourceSite === frame.site);
        let h = null, fastProf = null, fastReqJson = null, fastOutbound = null, fastRefStr = '', request;
        if (fastResumed) {
          fastProf = fastResumed.prep.fastProf;
          fastRefStr = fastResumed.prep.fastRefStr;
          if (script) referrer = fastRefStr;
          request = fastResumed.prep.request;
          fastReqJson = fastResumed.prep.fastReqJson;
          fastOutbound = fastResumed.prep.outbound;
        } else if (canFastHdrs) {
          const oInfo = fastOriginInfo(target.origin);
          const prof = fastReqProfile(frame, page, target.origin, oInfo, kind, mode, dest);
          const resolvedRef = prof.hasSiteRef ? fastSameOriginRef(referrer, target.origin, frame.referrerPolicy, frame._fastReqRef) : null;
          if (resolvedRef !== undefined) {
            fastProf = prof;
            fastRefStr = resolvedRef || '';
            if (script) referrer = fastRefStr;
            if (resolvedRef === frame._fastReqRef) {
              request = { url: hop, method, headers: prof.pairs.slice(), body };
              fastReqJson = prof.json;
              fastOutbound = prof.outbound;
            } else {
              request = { url: hop, method, headers: resolvedRef ? prof.basePairs.concat([['referer', resolvedRef]], prof.secPairs) : prof.basePairs.concat(prof.secPairs), body };
              fastReqJson = resolvedRef ? (prof.jsonHead + ',"referer":' + JSON.stringify(resolvedRef) + prof.jsonTail) : (prof.jsonHead + prof.jsonTail);
              fastOutbound = resolvedRef ? prof.baseOut.concat([['Referer', resolvedRef]], prof.secOut) : prof.baseOut.concat(prof.secOut);
            }
          }
        }
        if (!fastProf) {
          h = new Headers({ accept: ACCEPT[kind] ?? '*/*', 'accept-language': 'en-US,en;q=0.9', 'user-agent': page.userAgent });
          const seenHeaders = new Set();
          for (const [k, v] of headers) {
            if (FORBIDDEN.test(k)) continue;
            const low = k.toLowerCase();
            if (seenHeaders.has(low)) h.append(k, v);
            else { seenHeaders.add(low); h.set(k, v); }
          }
          for (const [k, v] of Object.entries(this.extraHeaders)) h.set(k, v);
          if (h.has('range') && !h.has('accept-encoding')) h.set('accept-encoding', 'identity');
          if (cache === 'default' && ['if-modified-since', 'if-none-match', 'if-unmodified-since', 'if-match', 'if-range'].some(k => h.has(k))) cache = 'no-store';
          if (cache === 'no-cache' && !h.has('cache-control')) h.set('cache-control', 'max-age=0');
          if (cache === 'no-store' || cache === 'reload') { if (!h.has('pragma')) h.set('pragma', 'no-cache'); if (!h.has('cache-control')) h.set('cache-control', 'no-cache'); }
          if (from && (from.startsWith('http:') || from.startsWith('https:'))) {
            // A navigation goes by the document that asked for it.
            const rp = policy || (kind === 'document' ? '' : frame.referrerPolicy);
            const r = referrer === '' ? null : refererFor(rp, referrer && referrer !== 'about:client' ? referrer : from, target);
            if (r) h.set('referer', r);
            if (script) referrer = r ?? '';
            if (method !== 'GET' && method !== 'HEAD') {
              let origVal = sent;
              const nonCors = kind === 'document' || mode !== 'cors';
              if (nonCors) {
                const downgrade = from.startsWith('https:') && target.protocol !== 'https:';
                if (rp === 'no-referrer' || (rp === 'same-origin' && target.origin !== reqOrigin) ||
                    ((rp === 'no-referrer-when-downgrade' || rp === 'strict-origin' || rp === 'strict-origin-when-cross-origin') && downgrade)) {
                  origVal = 'null';
                }
              }
              h.set('origin', origVal);
            }
          }
          if ((script || kind === 'font') && tainted && mode !== 'no-cors' && !h.has('origin')) h.set('origin', sent);
          if (referer) h.set('referer', referer);
          if (isHttp && isTrustworthy(target)) {
            h.set('sec-fetch-dest', kind === 'document' ? (frame.main ? 'document' : 'iframe') : kind === 'stylesheet' ? 'style' : kind === 'media' ? 'video' : kind === 'module' ? dest ?? 'script' : ['fetch','xhr','eventsource'].includes(kind) ? 'empty' : kind);
            h.set('sec-fetch-mode', kind === 'document' ? 'navigate' : (script || kind === 'font') ? mode : kind === 'worker' ? 'same-origin' : 'no-cors');
            h.set('sec-fetch-site', fetchSite);
          }
          if (given && !h.has('authorization')) h.set('authorization', given);
          else if (h.has('authorization')) given = null;
          if (cookie) h.set('cookie', cookie);
          if (required) h.set('sec-required-csp', required);
          request = { url: hop, method, headers: [...h], body };
        }
        // A canvas draw may use an already available face synchronously.
        // Never wait on interception, revalidation or I/O on this path.
        // Check the final request headers (including Vary) before emitting
        // any events. On a miss the page starts a normal async request.
        let fontHit = null;
        if (freshFont) {
          const store = page.context.httpCache;
          if (kind !== 'font' || method !== 'GET' || cache !== 'default' || frame.opaque ||
              frame.controller || target.origin !== origin || !isHttp ||
              !store || this.offline || this.cacheDisabled || this.#intercepts.size ||
              (h && (h.has('range') || h.has('cache-control') || h.has('pragma'))))
            return {error:'net::ERR_CACHE_MISS'};
          fontHit = store.lookup(bare, request.headers, cookies);
          if (!fontHit || fontHit.status !== 200 || !store.isFresh(fontHit))
            return {error:'net::ERR_CACHE_MISS'};
        }
        if (!quietSW && !fastResumed) {
          const netSt0 = page._netState;
          if (netSt0 === '') {
            // No session has Network domain enabled.
          } else if (netSt0 && !redirected && !request.body) {
            this.#emitReqWillBeSentFast(page, frame, netSt0, id, loaderId, kind, hop, bare, target, request, fastReqJson, redirectHasExtraInfo, type);
          } else {
            emitNet('Network.requestWillBeSent', {
              requestId: id, loaderId: loaderId ?? frame.loaderId, documentURL: kind === 'document' ? hop : frame.url,
              request: this.#describe(request, /^cookie2?$/i, target), timestamp: performance.now() / 1000, wallTime: Date.now() / 1000,
              initiator: { type: kind === 'document' ? 'other' : kind === 'fetch' || kind === 'xhr' ? 'script' : 'parser' }, redirectHasExtraInfo,
              ...(redirected ? { redirectResponse: redirected } : {}), type, frameId: frame.id, hasUserGesture: false,
            });
          }
        }
        if (this.offline && target.protocol !== 'data:') return fail('net::ERR_INTERNET_DISCONNECTED');
        if (kind !== 'document' && target.protocol === 'http:' && !isTrustworthy(target) &&
            /^https:/i.test(frame.site || frame.url) &&
            ['font','script','module','stylesheet','worker','xhr','fetch','eventsource'].includes(kind))
          return fail('', 'mixed-content');
        if (isHttp && page.browser.blockRequest?.(hop,type))
          return fail('net::ERR_BLOCKED_BY_CLIENT');
        if (this.blocked.length > 0 && this.blocked.some(p => globToRegExp('*' + p + '*').test(hop))) return fail('net::ERR_BLOCKED_BY_CLIENT');
        let response = null, wire = null, overrideHeaders = null, revalidated = null;
        const client = !quietSW && this.#intercepts.size ? this.#intercept(hop,type) : null;
        let interceptionId;
        if (kind === 'document' && target.protocol === 'data:') {
          response = fromData(hop);
          if (!response) return fail('net::ERR_INVALID_URL');
        } else if (kind === 'document' && target.protocol === 'blob:') {
          // Only pages of the origin that made it may go there.
          const blob = await page.context.readBlob(frame.navigationSource ? originOfURL(frame.navigationSource) : target.origin, { url: hop });
          if (blob.error) return fail('net::ERR_FILE_NOT_FOUND');
          response = { ...blob, bytes: Buffer.from(blob.body, 'latin1') };
        } else {
          if (!fontHit && page.context.services && !this.bypass.size && !bypassWorkers &&
              !frame.serviceWorker && !tainted) {
            response = await page.context.services.intercept(frame,request,kind,control.signal,loaderId,navigation);
            if (response?.error) return fail(control.signal.aborted ? 'net::ERR_ABORTED' : 'net::ERR_FAILED');
          }
          if (!response && client) {
            interceptionId = `interception-${id}-${++this._nextId}`;
            const verdict = await this.#pause(client, interceptionId, request, type, control.signal, frame, {networkId:id, ...(prevInterceptionId ? {redirectedRequestId:prevInterceptionId} : {})});
            if (verdict.action === 'fail') return fail(verdict.reason === 'Aborted' ? 'net::ERR_ABORTED' : 'net::ERR_' + verdict.reason.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase().replace(/^FAILED$/, 'FAILED'));
            if (verdict.action === 'fulfill') response = verdict.response;
            else {
              if (verdict.request.headers) {
                let vh = verdict.request.headers;
                if (droppedBody) vh = vh.filter(([k]) => !/^content-(encoding|language|location|type)$/i.test(k));
                // CDP replaces ordinary headers for one hop. The referrer
                // is separate request state, even when omitted from that list.
                const supplied = headerLookup(vh, 'referer');
                if (supplied === null) {
                  const prevRef = fastProf ? fastRefStr : (h?.get('referer') || '');
                  if (prevRef) vh.push(['Referer', prevRef]);
                } else if (supplied === '' || (/^https?:\/\//i.test(supplied) && URL.canParse(supplied))) {
                  // A debugger-supplied URL survives a redirect unless an
                  // explicit policy restricts it. Never send it on downgrade.
                  referrer = supplied;
                  referer = undefined;
                  policy ||= frame.referrerPolicy || 'no-referrer-when-downgrade';
                }
                overrideHeaders = vh;
                verdict.request = { ...verdict.request, headers: vh };
              }
              request = { ...request, ...verdict.request };
              // Always refresh cookies from the browser cookie store on continue.
              const finalUrl = request.url === hop ? target : new URL(request.url);
              const sendCookies = !script && credentials !== 'omit' || (credentials !== 'omit' && (credentials === 'include' || (!tainted && finalUrl.origin === origin)));
              const freshCookie = !sendCookies ? '' : page.context.cookies.header(finalUrl.href, from && (from.startsWith('http:') || from.startsWith('https:')) ? from : null, kind === 'document');
              request.headers = request.headers.filter(([k]) => k.toLowerCase() !== 'cookie');
              if (freshCookie) request.headers.push(['cookie', freshCookie]);
            }
          }
        }
        const httpCache = page.context.httpCache;
        const useMapH = !client;
        const reqCCRaw = fastProf && useMapH ? '' : (useMapH ? (h.get('cache-control') || '') : (headerLookup(request.headers, 'cache-control') || ''));
        const reqCC = reqCCRaw ? parseCC(reqCCRaw) : {};
        const reqNoStore = !!reqCC['no-store'];
        const reqNoCache = !!reqCC['no-cache'] || reqCC['max-age'] === '0';
        const reqOnlyIfCached = !!reqCC['only-if-cached'];
        const reqRangeRaw = fastProf && useMapH ? null : (useMapH ? (h.get('range') ?? null) : headerLookup(request.headers, 'range'));
        const reqRange = reqRangeRaw ? parseByteRange(reqRangeRaw) : null;
        const canUseCache = !response && httpCache && isHttp &&
          request.method === 'GET' && !this.cacheDisabled && !this.#intercepts.size && cache !== 'no-store' && cache !== 'reload' && !reqNoStore;
        const callerConditional = fastProf && useMapH ? false : (useMapH
          ? (h.has('if-modified-since') || h.has('if-none-match') || h.has('if-match') || h.has('if-unmodified-since') || h.has('if-range'))
          : request.headers.some(([k]) => /^if-(modified-since|none-match|match|unmodified-since|range)$/i.test(k)));
        let coalesceSlot = fastResumed ? fastResumed.coalesceSlot : null;
        if (fastResumed) fastResumed.coalesceSlot = null;
        try {
        if (canUseCache && !fastResumed) {
          const cacheUrl = request.url === hop ? bare : request.url;
          let cached = fontHit || httpCache.lookup(cacheUrl, request.headers, cookies);
          const serveCached = entry => {
            if (reqRange) {
              const sliced = sliceForRange(entry, reqRange);
              if (sliced) { sliced.protocol = entry.protocol; emitServedFromCache(); return sliced; }
              return null;
            }
            // A full read must see one complete representation, including
            // when the response is streamed before we have all its bytes.
            if (entry.status === 206) return null;
            emitServedFromCache();
            return { status: entry.status, statusText: entry.statusText, protocol: entry.protocol, headers: entry.headers, bytes: entry.bytes, fromDiskCache: true, _entry: entry };
          };
          const canCoalesce = !fontHit && !callerConditional && !reqRange && !reqNoCache && cache === 'default' && !client && !stream &&
              !page.context.services && (fastProf && useMapH ? true : (useMapH ? !h.has('authorization') : headerLookup(request.headers, 'authorization') === null)) &&
              (kind === 'module' || kind === 'script' || kind === 'stylesheet' || kind === 'font');
          const needsNetwork = !cached || (!httpCache.isFresh(cached, reqCC) && !httpCache.canSwr(cached));
          if (canCoalesce && needsNetwork) {
            const ck = `${cacheUrl}\0${cookies ? 1 : 0}`;
            const inflight = httpCache.pending.get(ck);
            if (inflight) {
              await new Promise(resolve => {
                if (control.signal.aborted) { resolve(); return; }
                const onAbort = () => resolve();
                control.signal.addEventListener('abort', onAbort, { once: true });
                inflight.promise.finally(() => { control.signal.removeEventListener?.('abort', onAbort); resolve(); });
              });
              if (control.signal.aborted) return fail('net::ERR_ABORTED');
              const sh = inflight.shared;
              if (sh && sh.cred === cookies && sh.status === 200 &&
                  sh.vary.every(([name, expected]) => (headerLookup(request.headers, name) ?? '') === expected)) {
                response = serveCached(sh);
              } else {
                cached = httpCache.lookup(cacheUrl, request.headers, cookies);
              }
            } else {
              coalesceSlot = new PendingLoad(httpCache, ck);
            }
          }
          if (response) {}
          else if (fontHit) response = serveCached(fontHit);
          else if (cache === 'only-if-cached' || reqOnlyIfCached) {
            const served = cached ? serveCached(cached) : null;
            if (!served) {
              if (reqOnlyIfCached && cache !== 'only-if-cached') {
                response = { status: 504, statusText: 'Gateway Timeout', headers: [], bytes: Buffer.alloc(0) };
              } else return fail('net::ERR_CACHE_MISS');
            } else response = served;
          } else if (cache === 'force-cache') {
            if (cached) response = serveCached(cached);
          } else if (cached && !callerConditional) {
            if (cache === 'default' && !reqNoCache && httpCache.isFresh(cached, reqCC)) {
              response = serveCached(cached);
            } else if (cache === 'default' && !reqNoCache && httpCache.canSwr(cached)) {
              response = serveCached(cached);
              if (response) {
                this.load(frame, { kind, url: bare, method: 'GET', headers, credentials, mode, cache: 'reload', bypassWorkers: true, sourceSite }).catch(() => {});
              }
            } else if (!reqRange && cached.status !== 206 && (cached.etag || cached.lastModified)) {
              revalidated = cached;
              if (cached.etag) request.headers.push(['if-none-match', cached.etag]);
              if (cached.lastModified) request.headers.push(['if-modified-since', cached.lastModified]);
            }
          }
        } else if (!response && (cache === 'only-if-cached' || reqOnlyIfCached)) {
          if (reqOnlyIfCached && cache !== 'only-if-cached') {
            response = { status: 504, statusText: 'Gateway Timeout', headers: [], bytes: Buffer.alloc(0) };
          } else return fail('net::ERR_CACHE_MISS');
        }
        if (freshFont && !response) return {error:'net::ERR_CACHE_MISS'};
        if (!response) {
          if (request.url !== hop && page.browser.blockRequest?.(request.url,type))
            return fail('net::ERR_BLOCKED_BY_CLIENT');
          if (!/^https?:$/.test(target.protocol)) return fail('net::ERR_UNKNOWN_URL_SCHEME');
          if (script && tainted && mode !== 'no-cors') {
            // An event stream's headers are the browser's own.
            const unsafe = kind === 'eventsource' ? [] : unsafeHeaders(request.headers.filter(([k]) => headers.some(([x]) => x.toLowerCase() === k.toLowerCase())));
            const plain = /^(GET|HEAD|POST)$/.test(request.method), open = credentials !== 'include', key = `${!open} ${sent} ${bare}`;
            // Upload events tell a page about the other site, so it is asked first.
            const known = (plain && !upload || isAllowed(key, 'method', request.method) || (open && isAllowed(key, 'method', '*'))) && unsafe.every(k => isAllowed(key, 'header', k) || (open && k !== 'authorization' && isAllowed(key, 'header', '*')));
            if (!known || (redirected && !plain)) {
              const preflightUrl = request.url === hop ? bare : request.url;
              const preflightTarget = new URL(preflightUrl);
              const preflightHeaders = {
                accept: '*/*', origin: sent, 'access-control-request-method': request.method,
                ...(unsafe.length ? { 'access-control-request-headers': unsafe.join(',') } : {}),
                ...(h.has('referer') ? { referer: h.get('referer') } : {}),
                ...(isTrustworthy(preflightTarget) ? {
                  'sec-fetch-dest': 'empty', 'sec-fetch-mode': 'cors',
                  'sec-fetch-site': !origin || origin === 'null' ? 'cross-site' : preflightTarget.origin === origin ? 'same-origin' : sameSiteOrigin(origin, preflightTarget) ? 'same-site' : 'cross-site',
                } : {}),
                'user-agent': page.userAgent,
              };
              let ok;
              try {
                ok = await transportFetch(preflightUrl, {
                  contextId: page.context.id,
                  method: 'OPTIONS', headers: Object.entries(preflightHeaders), signal: control.signal,
                });
                await ok.body?.cancel();
              } catch (e) { return failed(e, true); }
              const say = k => transportHeader(ok, 'access-control-' + k) ?? '';
              const methods = tokens(say('allow-methods')), names = tokens(say('allow-headers'))?.map(x => x.toLowerCase());
              const anyway = l => open && l.includes('*');
              const why = !ok.ok ? 'It does not have HTTP ok status.' : say('allow-origin') !== sent && !(open && say('allow-origin') === '*') ? `No matching 'Access-Control-Allow-Origin' header is present on the requested resource.`
                : !open && say('allow-credentials') !== 'true' ? `The value of the 'Access-Control-Allow-Credentials' header in the response is '${say('allow-credentials')}' which must be 'true'.`
                : !methods || !names ? `Cannot parse Access-Control-Allow-${methods ? 'Headers' : 'Methods'} response header field in preflight response.`
                : !plain && !methods.includes(request.method) && !anyway(methods) ? `Method ${request.method} is not allowed by Access-Control-Allow-Methods in preflight response.`
                : unsafe.some(k => !names.includes(k) && (k === 'authorization' || !anyway(names))) ? `Request header field ${unsafe.find(k => !names.includes(k))} is not allowed by Access-Control-Allow-Headers in preflight response.` : null;
              if (why) return refuse(hop, 'Response to preflight request doesn\'t pass access control check: ' + why);
              const maxAgeRaw = say('max-age').trim();
              const age = /^-?\d+$/.test(maxAgeRaw) ? Math.max(0, Math.min(Number(maxAgeRaw), 7200)) : 5;
              if (age > 0) {
                for (const m of plain && !upload ? methods : [...methods, request.method]) allowed.set(`${key} method ${m}`, Date.now() + age * 1000);
                for (const k of names) allowed.set(`${key} header ${k}`, Date.now() + age * 1000);
              }
            }
            pass = key;
          }
          let r;
          const destination = request.url === hop ? bare : request.url;
          let outbound = fastOutbound && !overrideHeaders && !revalidated ? fastOutbound : request.headers.map(([k, v]) => [cased(k, overrideHeaders), v]);
          let contextId = page.context.id, fresh = false, challenged = false, givenRealm = null;
          const offered = new Set([given]);
          for (;;) {
            if (fastResumed) {
              r = fastResumed.r;
              timed.asked = fastResumed.prep.asked;
              fastResumed = null;
            } else {
              try {
                timed.asked = sinceStart();
                r = await transportFetch(destination, {
                  contextId, fresh, bodySourceNull,
                  method: request.method, headers: outbound, signal: control.signal,
                  body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body ?? undefined,
                });
              } catch (e) { forget(); return failed(e, true); }
            }
            // Match Chromium's limit before exposing a response or reading
            // any body data. Unknown codings count toward the same limit.
            const encoding = transportHeader(r, 'content-encoding');
            if (encoding && encoding.split(',', 11).length > 10) {
              await r.body?.cancel();
              return fail('net::ERR_ABORTED');
            }
            // This server isn't the one for the request on this connection:
            // once more on another.
            if (r.status === 421 && !fresh && !bodySourceNull) {
              await r.body?.cancel();
              fresh = true;
              contextId += ' 421';
              continue;
            }
            if (r.status !== 401) {
              if (givenRealm !== null) page.context.logins.keep(target, givenRealm, given);
              break;
            }
            const challenge = transportHeader(r, 'www-authenticate') || '';
            if (!/^Basic(?:\s|$)/i.test(challenge)) break;
            const realm = /\brealm\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^,\s]+))/i.exec(challenge);
            const realmName = realm?.[1]?.replace(/\\(.)/g,'$1') ?? realm?.[2] ?? '';
            if (signs && request.url === hop && !bodySourceNull) {
              if (given) page.context.logins.drop(target, realmName, given);
              const next = [own, page.context.logins.of(target, realmName)].find(l => l && !offered.has(l));
              if (next) {
                await r.body?.cancel();
                given = next;
                givenRealm = realmName;
                offered.add(next);
                const other = list => [...list.filter(([k]) => k.toLowerCase() !== 'authorization'), ['Authorization', next]];
                outbound = other(outbound);
                request.headers = other(request.headers);
                continue;
              }
              givenRealm = null;
            }
            if (!client?.auth || challenged || !cookies || tainted ||
                this.#intercepts.get(client.session) !== client) break;
            challenged = true;
            const authChallenge = {source:'Server', origin:new URL(destination).origin, scheme:'basic', realm:realmName};
            const verdict = await this.#pause(client, interceptionId, request, type, control.signal, frame, {authChallenge});
            if (verdict.action !== 'authorize' && !control.signal.aborted) break;
            await r.body?.cancel();
            if (control.signal.aborted) return fail('net::ERR_ABORTED');
            // Only retry this challenge. Redirects reconstruct their own headers.
            outbound = outbound.filter(([key]) => key.toLowerCase() !== 'authorization');
            outbound.push(['Authorization', 'Basic ' + Buffer.from(verdict.value).toString('base64')]);
          }
          wire = r.wire;
          const clear = cookies && transportHeader(r, 'clear-site-data');
          if (clear) {
            const parts = clear.split(',').map(t => t.trim());
            const wild = parts.includes('"*"');
            const site = request.url === hop ? target : new URL(destination);
            const trustworthy = site.protocol === 'https:' || site.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(site.hostname);
            if (trustworthy) {
              if (wild || parts.includes('"storage"')) {
                page.context.services?.clear(site.origin);
                page.context.indexedDB.clear(site.origin);
                page.context.cacheStorage.clear(site.origin);
                page.context.opfs.clear(site.origin);
                page.browser.changeStorage(page.context,null,site.origin,{});
              }
              if (wild || parts.includes('"cookies"')) {
                page.context.cookies.clearOrigin(site.origin);
                page.browser.cookiesChanged(page.context);
              }
              if (wild || parts.includes('"cache"')) page.context.httpCache.clearOrigin(site.origin);
            }
          }
          const list = wire.rawResponseHeaders ?? [...[...r.headers].filter(([k]) => k.toLowerCase() !== 'set-cookie'), ...r.headers.getSetCookie().map(c => ['set-cookie', c])];
          if (r.status === 304 && revalidated) {
            if (r.body) await r.body.cancel();
            let sameMeta = true;
            const prevMeta = entryMeta(revalidated);
            for (let i = 0; i < list.length; i++) {
              const lk = list[i][0].toLowerCase();
              const lv = list[i][1];
              if (lk === 'date' || lk === 'connection' || lk === 'keep-alive') continue;
              if (lk === 'etag') { if (lv !== revalidated.etag) { sameMeta = false; break; } continue; }
              if (lk === 'cache-control') { if (lv !== prevMeta.cacheControl) { sameMeta = false; break; } continue; }
              if (lk === 'last-modified') { if (lv !== revalidated.lastModified) { sameMeta = false; break; } continue; }
              if (lk === 'vary') { if (lv !== prevMeta.varyRaw) { sameMeta = false; break; } continue; }
              sameMeta = false;
              break;
            }
            if (sameMeta) {
              revalidated.storedAt = Date.now();
              revalidated.age = 0;
              wire.rawResponseHeaders = revalidated.headers;
              wire.headersText = prevMeta.headersText ?? (prevMeta.headersText = `HTTP/1.1 ${revalidated.status} ${revalidated.statusText}\r\n` + revalidated.headers.map(([k, v]) => `${k}: ${v}\r\n`).join('') + '\r\n');
              wire.headerBytes = wire.headersText.length;
              response = { status: revalidated.status, statusText: revalidated.statusText, headers: revalidated.headers, bytes: revalidated.bytes, extraInfo: true, revalidated: true, _entry: revalidated };
            } else {
              const freshNames = new Set(list.map(([k]) => k.toLowerCase()));
              const merged = [...revalidated.headers.filter(([k]) => !freshNames.has(k.toLowerCase())), ...list];
              wire.rawResponseHeaders = merged;
              wire.headersText = `HTTP/1.1 ${revalidated.status} ${revalidated.statusText}\r\n` + merged.map(([k, v]) => `${k}: ${v}\r\n`).join('') + '\r\n';
              wire.headerBytes = wire.headersText.length;
              response = { status: revalidated.status, statusText: revalidated.statusText, headers: merged, bytes: revalidated.bytes, extraInfo: true, revalidated: true };
            }
          } else {
            response = { status: r.status, statusText: r.statusText, headers: list, stream: r, extraInfo: true };
          }
        }
        if (httpCache && /^https?:$/.test(target.protocol) && !['GET', 'HEAD', 'OPTIONS'].includes(request.method) && response.status < 400) {
          const dest = request.url === hop ? bare : request.url;
          httpCache.invalidate(dest);
          for (const hName of ['location', 'content-location']) {
            const loc = headerLookup(response.headers, hName);
            if (loc) try { const u = new URL(loc, dest); if (u.origin === target.origin) httpCache.invalidate(u.href); } catch {}
          }
        }
        let hadSetCookie = false;
        if (!response._entry) {
          const values = headerLookupAll(response.headers, 'set-cookie');
          if (values) {
            hadSetCookie = true;
            if (cookies) for (const value of values) page.context.cookies.setHeader(hop, value);
          }
        }
        const get = k => headerLookup(response.headers, k) ?? '';
        timed.headers = sinceStart();
        // https://fetch.spec.whatwg.org/#concept-tao-check
        if (timed.pass && (kind === 'document' ? navTainted : tainted)) {
          const names = (headerLookupAll(response.headers, 'timing-allow-origin') ?? []).flatMap(v => v.split(',')).map(v => v.trim());
          timed.pass = names.includes('*') || names.includes(sent || 'null');
        }
        const meta = response._entry ? entryMeta(response._entry) : null;
        let extracted, mime, charset, nosniff, headerBytes, descHeaders;
        if (meta) {
          extracted = meta.extracted;
          mime = meta.mime;
          charset = meta.charset;
          nosniff = meta.nosniff;
          headerBytes = wire?.headerBytes ?? meta.headerBytes;
          descHeaders = meta.headersObj;
        } else {
          const ctVals = headerLookupAll(response.headers, 'content-type');
          extracted = ctVals ? extractMime(ctVals) : null;
          mime = extracted?.essence ?? '';
          charset = extracted?.params.get('charset') ?? '';
          nosniff = isNoSniff(headerLookup(response.headers, 'x-content-type-options') ?? '');
          headerBytes = wire?.headerBytes ?? (17 + response.statusText.length +
            response.headers.reduce((n, [k, v]) => n + k.length + v.length + 4, 0));
          descHeaders = null;
        }
        const getDescHeaders = () => descHeaders ?? (descHeaders = headerObject(response.headers, response.extraInfo ? /^set-cookie2?$/i : null));
        const hasExtraInfo = !!response.extraInfo;
        if (hasExtraInfo && !quietSW && page._netState !== '') {
          const sidE = page.singleNetSession();
          if (sidE) {
            const cachedReqProf = fastProf && fastOutbound === fastProf.outbound && !overrideHeaders && !revalidated && request.url === hop ? fastProf : null;
            this.#emitExtraInfoFast(page, sidE, id, wire, request, response, meta, cachedReqProf);
          } else {
            emitNet('Network.requestWillBeSentExtraInfo', {
              requestId: id, associatedCookies: [],
              headers: rawHeaderObject(wire?.rawRequestHeaders ?? request.headers),
            });
            emitNet('Network.responseReceivedExtraInfo', {
              requestId: id, blockedCookies: [],
              headers: meta && wire?.rawResponseHeaders === response.headers ? (meta.rawHeadersObj ?? (meta.rawHeadersObj = rawHeaderObject(response.headers))) : rawHeaderObject(wire?.rawResponseHeaders ?? response.headers),
              headersText: wire?.protocol === 'h2' ? undefined : wire?.headersText ?? responseHeaderText(response),
              resourceIPAddressSpace: 'Local', statusCode: response.status,
            });
          }
        }
        const makeDescribed = () => ({
          url: hop, status: response.status, statusText: response.statusText,
          headers: getDescHeaders(),
          mimeType: mime, charset,
          connectionReused: wire?.connectionReused ?? false, connectionId: wire?.connectionId ?? 0, fromDiskCache: !!response.fromDiskCache, fromServiceWorker: !!response.worker, fromPrefetchCache: false, encodedDataLength: headerBytes,
          timing: { requestTime: started, proxyStart: -1, proxyEnd: -1, dnsStart: -1, dnsEnd: -1, connectStart: -1, connectEnd: -1, sslStart: -1, sslEnd: -1, workerStart: -1, workerReady: -1, workerFetchStart: -1, workerRespondWithSettled: -1, sendStart: 0, sendEnd: 0, pushStart: 0, pushEnd: 0, receiveHeadersStart: 0, receiveHeadersEnd: (performance.now() / 1000 - started) * 1000 },
          responseTime: Date.now(), protocol: wire?.protocol ?? response.protocol ?? 'http/1.1', alternateProtocolUsage: 'unspecifiedReason', securityState: target.protocol === 'https:' ? 'secure' : 'insecure',
        });
        // Checks of a response from another origin, for the redirects too.
        const barred = async why => {
          if (response.stream?.body && !response.stream.body.locked) await Promise.resolve(response.stream.body.cancel()).catch(() => {});
          emitNet('Network.responseReceived', { requestId: id, loaderId: frame.loaderId, timestamp: performance.now() / 1000, type, response: makeDescribed(), hasExtraInfo, frameId: frame.id });
          return refuse(hop, why);
        };
        if (kind !== 'document' && mode === 'no-cors' && crossOrigin && keptFrom(get('cross-origin-resource-policy'), origin, hop)) return barred('the response\'s Cross-Origin-Resource-Policy keeps it.');
        if ((kind === 'script' || kind === 'worker' || kind === 'stylesheet') && response.status < 400 && !(response.status >= 300 && get('location')) && nosniff && !(kind === 'stylesheet' ? mime === 'text/css' : javascriptMime(mime))) return barred('its MIME type isn\'t one for that, and sniffing is off.');
        // Text, JSON and style modules have rules of their own, which the page applies.
        if ((kind === 'script' || kind === 'worker' || kind === 'module' && (dest ?? 'script') === 'script') && response.status < 400 && /^(?:(?:audio|image|video)\/|text\/csv$)/.test(mime) && !mime.endsWith('+json')) return barred('its MIME type (' + mime + ') isn\'t a script\'s.');
        // A cross-origin response is readable only with the server's leave.
        if (script && tainted && mode !== 'no-cors') {
          const allow = get('access-control-allow-origin').replace(/^[\t ]+|[\t ]+$/g, ''), include = credentials === 'include';
          const why = allow !== sent && !(allow === '*' && !include) ? `No matching 'Access-Control-Allow-Origin' header is present on the requested resource.` : include && get('access-control-allow-credentials') !== 'true' ? `The value of the 'Access-Control-Allow-Credentials' header in the response is '${get('access-control-allow-credentials')}' which must be 'true' when the request's credentials mode is 'include'.` : '';
          if (why) { forget(); return barred(why); }
        }
        if (bodySourceNull && response.status === 401) {
          await response.stream?.body?.cancel();
          return fail('net::ERR_FAILED');
        }
        const locations = (response.status >= 301 && response.status <= 308 && response.status !== 304 && response.status !== 305 && response.status !== 306 && redirect !== 'manual') ? headerLookupAll(response.headers, 'location') : null;
        if (locations) {
          await response.stream?.body?.cancel();
          if (bodySourceNull && response.status !== 303) return fail('net::ERR_FAILED');
          if (httpCache && /^https?:$/.test(target.protocol) && request.method === 'GET' && !response.worker && !response.fromDiskCache && cache !== 'no-store' && !reqNoStore && !this.cacheDisabled && !client) {
            httpCache.store(request.url === hop ? bare : request.url, response.status, response.statusText, response.headers, request.headers, Buffer.from('', 'latin1'), cookies, request.method, wire?.protocol);
          }
          if (redirect === 'error' || locations.length > 1) return fail('net::ERR_FAILED');
          const location = locations[0];
          if (!location.trim()) return fail('net::ERR_FAILED');
          let next;
          try { next = new URL(location.replace(/[\x80-\xff]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase()), hop); }
          catch { return fail('net::ERR_FAILED'); }
          if ((script || kind === 'document') && !/^https?:$/.test(next.protocol)) return fail('net::ERR_UNSAFE_REDIRECT');
          if (script && mode === 'cors' && (next.username || next.password) && (tainted || next.origin !== origin)) return refuse(hop, 'the redirect has credentials in its URL.');
          redirected = makeDescribed();
          redirectHasExtraInfo = hasExtraInfo;
          prevInterceptionId = interceptionId ?? prevInterceptionId;
          const rp = get('referrer-policy');
          if (rp) policy = referrerPolicyOf(rp) || policy;
          if (next.origin !== target.origin) crossed = true;
          if ((tainted || navTainted) && next.origin !== target.origin) sent = 'null';
          if (next.origin !== target.origin) headers = headers.filter(([k]) => !/^(authorization|proxy-authorization|cookie|host)$/i.test(k));
          if (kind === 'document' && frame.repeatsAncestor(next.href))
            return { ...fail('net::ERR_ABORTED'), repeated:true };
          hop = next.href;
          hops?.push(next.origin);
          if (kind === 'document') (timed.chain ??= []).push([target.origin, get('timing-allow-origin').split(',').map(v => v.trim())]);
          timed.hops++;
          timed.from = sinceStart();
          if (follow && !await follow(next.origin).catch(() => true)) return fail('net::ERR_BLOCKED_BY_CSP');
          if (!next.hash && target.hash) hop += target.hash;
          // Redirect the effective upload, including a CDP method or byte
          // replacement. A 307/308 must never resurrect the original body.
          method = request.method;
          body = method === 'GET' || method === 'HEAD' ? null : request.body;
          if (((response.status === 301 || response.status === 302) && method === 'POST') ||
              (response.status === 303 && method !== 'GET' && method !== 'HEAD')) {
            method = 'GET';
            body = null;
            droppedBody = true;
            headers = headers.filter(([k]) => !/^content-(encoding|language|location|type)$/i.test(k));
          }
          continue;
        }
        const sri = parseIntegrity(integrity);
        const orbOpaque = kind !== 'document' && kind !== 'prefetch' && tainted && !shared && !response.worker;
        if (sri.length && orbOpaque) return barred('integrity check requires a non-opaque response.');
        // HTTP errors still resolve no-cors fetches, and hyperlink pings
        // only need delivery. Finish both with an opaque response, keeping
        // the body out of the renderer and the caches.
        let discardBody = orbOpaque && kind === 'fetch' && stream && (
          response.status >= 400 || keepalive && request.method === 'POST' &&
          headerLookup(request.headers, 'content-type') === 'text/ping' && headerLookup(request.headers, 'ping-to') !== null);
        let orbSniff = false;
        if (orbOpaque && !discardBody) {
          if (response.status === 206) {
            // An untyped initial range can produce a filtered fetch response.
            // Other consumers need a known type. Keep nosniff in force below.
            if ((!mime && (kind !== 'fetch' || get('content-type').trim())) || isOrbBlocklisted(mime) || isOrbNeverSniffed(mime))
              return barred('ORB blocked opaque 206 response.');
            const range = parseContentRange(get('content-range'));
            if (!range || range.start !== 0 || !Number.isSafeInteger(range.end) ||
                (range.total !== null && (!Number.isSafeInteger(range.total) || range.end >= range.total)))
              return barred('ORB blocked invalid opaque initial range.');
          } else if ((response.status < 200 || response.status >= 300) && (mime || kind !== 'fetch')) {
            return barred('ORB blocked opaque non-ok response.');
          }
          if (isOrbNeverSniffed(mime)) return barred('ORB blocked opaque response MIME type.');
          if (nosniff && (!mime && kind !== 'image' || isOrbBlocklisted(mime))) return barred('ORB blocked opaque response with nosniff.');
          if (isOrbBlocklisted(mime) || nosniff && !mime) orbSniff = true;
        }
        // A 204 resolves fetch at the headers. Finish its empty read before
        // delivering them so a following fetch sees the fresh cache entry.
        const bufferBeforeStream = sri.length > 0 || response.status === 204;
        let orbPending = orbSniff;
        let orbSent = false;
        const emitReceived = () => {
          if (orbSent) return;
          orbSent = true;
          if (quietSW || page._netState === '') return;
          const sidR = page.singleNetSession();
          if (sidR) {
            this.#emitRespReceivedFast(page, frame, sidR, id, loaderId, type, hop, target, response, wire, meta, getDescHeaders, mime, charset, headerBytes, startedMs, hasExtraInfo);
          } else {
            emitNet('Network.responseReceived', { requestId: id, loaderId: loaderId ?? frame.loaderId, timestamp: performance.now() / 1000, type, response: makeDescribed(), hasExtraInfo, frameId: frame.id });
          }
        };
        if (!bufferBeforeStream && !orbPending) emitReceived();
        if (!quietSW && response.status >= 400) page.resourceError(hop,id,
          'the server responded with a status of ' + response.status + ' (' + response.statusText + ')');
        const howLong = (encoded, decoded) => {
          const readable = kind === 'document' ? !navTainted : !tainted || shared;
          return { pass:timed.pass, readable, hops:timed.hops, from:timed.from, asked:Math.max(timed.from, timed.asked), headers:timed.headers, end:sinceStart(),
            ...(timed.pass || readable ? { encoded, decoded, kept:response.fromDiskCache ? 1 : response.revalidated ? 2 : 0,
              protocol:wire?.protocol ?? response.protocol ?? 'http/1.1', status:response.status, mime, encoding:get('content-encoding'), server:get('server-timing'), secure:target.protocol === 'https:' } : {}) };
        };
        // What a document hears of its own request. Of the redirects it hears if all
        // were its own site's, or each lets it.
        const ownTimes = end => {
          const chain = timed.chain ?? [], same = chain.every(([from]) => from === target.origin);
          return { start:started * 1000, hops:same || policy !== 'no-referrer' && chain.every(([, names]) => names.includes('*') || names.includes(target.origin)) ? timed.hops : 0,
            same, from:timed.from, asked:Math.max(timed.from, timed.asked), headers:timed.headers, status:response.status, protocol:wire?.protocol ?? response.protocol ?? 'http/1.1',
            secure:target.protocol === 'https:', mime, encoding:get('content-encoding'), server:get('server-timing'), kept:response.fromDiskCache ? 1 : response.revalidated ? 2 : 0, ...end };
        };
        let bytes = response.bytes;
        const cleanHeaders = response._entry ? response.headers : response.headers.filter(([k]) => !/^set-cookie/i.test(k));
        const last = { status: response.status, statusText: response.statusText, headers: cleanHeaders, url: hop, bytes, type: meta ? meta.contentType : get('content-type'), mime, disposition: meta ? meta.disposition : get('content-disposition'), redirected: hop !== url, crossed, cors: script && tainted && mode !== 'no-cors', opaque: script && tainted && mode === 'no-cors', muted: kind === 'script' && tainted && mode === 'no-cors' };
        // A sandboxed frame cannot instantiate a PDF viewer. Check the
        // incoming frame flags even on its first load, before any download.
        if (kind === 'document' && frame.parent && frame.flags && mime === 'application/pdf' &&
            !/^attachment/i.test(last.disposition)) {
          await response.stream?.body?.cancel();
          return { ...fail('net::ERR_BLOCKED_BY_RESPONSE'), sandboxedPDF:true };
        }
        // Once the response is a download, enforce the active sandbox
        // before consuming any of the attachment body or caching it.
        if (kind === 'document' && !displayable(last) && !frame.allows('downloads')) {
          await response.stream?.body?.cancel();
          return fail('net::ERR_ABORTED');
        }
        if (kind === 'document') last.times = ownTimes();
        const partial = progress && kind === 'document' && mime === 'text/html' && displayable(last);
        const streams = kind === 'eventsource' || stream;
        // The script engine only needs to know that the opaque response
        // arrived. Keep both its metadata and bytes on the host.
        const opaqueFetch = stream && kind === 'fetch' && last.opaque;
        const beginResponse = first => {
          emitReceived();
          if (!streams) return;
          if (opaqueFetch) return part({more:true, opaque:true, hops});
          part({ more:true, status:last.status, statusText:last.statusText,
            headers:kind === 'eventsource' ? response.headers : last.headers, url:hop,
            redirected:last.redirected, crossed, hops, cors:last.cors, opaque:last.opaque,
            cookies:page.context.cookies.forScript(frame.site) });
          if (stream && first?.length) part({ more:true, raw:'chunk', _rawBytes:first });
        };
        if (!bufferBeforeStream && !orbPending) beginResponse(bytes);
        if (!bytes && !streams && !partial && !orbPending && response.stream?.body?.takeWhole) {
          bytes = response.stream.body.takeWhole();
        }
        if (!bytes) {
          const parts = [];
          let size = 0;
          const orbChunks = [];
          let orbSize = 0;
          let orbBlocked = false;
          try {
            if (response.stream.body) for await (const chunk of response.stream.body) {
              if (orbPending) {
                orbChunks.push(Buffer.from(chunk));
                orbSize += chunk.length;
                if (orbSize >= 1024) {
                  const sniffBuf = Buffer.concat(orbChunks);
                  const allowed = orbAllowsSniffedBody(sniffBuf, get('content-type'), hint);
                  // A text stream may never reach EOF. Resolve only the
                  // opaque shell at the sniff limit and keep its abort
                  // signal live. No bytes go to the renderer or caches.
                  if (allowed === null && opaqueFetch && mime === 'text/plain') {
                    const length = get('content-length');
                    discardBody = !length || Number(length) > orbSize;
                  }
                  if (!allowed && !discardBody) { orbBlocked = true; break; }
                  orbPending = false;
                  if (!bufferBeforeStream) beginResponse(sniffBuf);
                  if (!discardBody) parts.push(sniffBuf);
                  size += sniffBuf.length;
                  orbChunks.length = 0;
                }
                continue;
              }
              if (streams && !bufferBeforeStream) {
                if (!quietSW && page._netState !== '') this.#emitDataReceived(page, id, chunk.length, 0);
                if (!opaqueFetch) part({ more: true, raw: 'chunk', _rawBytes: Buffer.from(chunk) });
                if (kind === 'eventsource') continue;
              }
              size += chunk.length;
              if (size > MAX_BODY) { control.abort(); return fail('net::ERR_INSUFFICIENT_RESOURCES'); }
              if (partial) progress(last, chunk);
              if (!discardBody) parts.push(chunk);
            }
          } catch (e) { return { ...failed(e), timed:howLong(size, size) }; }
          if (orbBlocked) return barred('ORB blocked opaque response body.');
          if (orbPending) {
            const sniffBuf = Buffer.concat(orbChunks);
            if (!orbAllowsSniffedBody(sniffBuf, get('content-type'), hint)) return barred('ORB blocked opaque response body.');
            orbPending = false;
            if (!bufferBeforeStream) beginResponse(sniffBuf);
            if (sniffBuf.length) parts.push(sniffBuf);
          }
          bytes = Buffer.concat(parts);
        } else if (orbPending) {
          if (!orbAllowsSniffedBody(bytes, get('content-type'), hint)) return barred('ORB blocked opaque response body.');
          orbPending = false;
          if (!bufferBeforeStream) beginResponse(bytes);
        }
        // What starts like this is data kept from being run, whatever it is called.
        if (kind === 'script' && orbOpaque && /^\s*(?:\)\]\}'|\{\} ?&&)/.test(bytes.toString('latin1', 0, 64))) return barred('ORB blocked opaque response body.');
        if (sri.length && !verifyIntegrity(sri, bytes)) {
          emitReceived();
          return fail('net::ERR_FAILED');
        }
        if (bufferBeforeStream) beginResponse(bytes);
        if (!quietSW && !discardBody) this.#remember(id, bytes, mime);
        const destUrl = request.url === hop ? bare : request.url;
        const canStorePost = (request.method === 'POST' || request.method === 'PATCH') && response.status < 400 && (() => {
          const cl = headerLookup(response.headers, 'content-location');
          if (!cl) return false;
          try { return new URL(cl, destUrl).href === destUrl; } catch { return false; }
        })();
        let stored = null;
        if (!discardBody && httpCache && /^https?:$/.test(target.protocol) && (request.method === 'GET' || canStorePost) && !response.worker && !response.fromDiskCache && cache !== 'no-store' && !reqNoStore && !this.cacheDisabled && !client) {
          stored = response._entry ?? httpCache.store(destUrl, response.status, response.statusText, response.headers, request.headers, bytes, cookies, request.method, wire?.protocol);
          if (coalesceSlot && stored && stored.status === 200 && !hadSetCookie) {
            coalesceSlot.shared = stored;
          }
        }
        coalesceSlot?.done();
        coalesceSlot = null;
        // Streams already reported each decoded chunk. Report encoded
        // bytes once, at EOF, when the complete wire count is available.
        const bodyBytes = wire ? wire.bytes + (wire.framing && get('transfer-encoding') === 'chunked' ? wire.framing : 0) : bytes.length;
        if (!quietSW && page._netState !== '') this.#emitDataReceived(page, id, streams && !response.bytes ? 0 : bytes.length, bodyBytes);
        last.bytes = bytes;
        last.timed = howLong(wire && !revalidated ? wire.bytes : response._entry?.wireBytes ?? bytes.length, kind === 'eventsource' && wire ? wire.bytes : bytes.length);
        if (kind === 'document') last.times = ownTimes({ end:last.timed.end, encoded:wire && !revalidated ? wire.bytes : response._entry?.wireBytes ?? bytes.length, decoded:bytes.length });
        if (stored && wire && !revalidated) stored.wireBytes ??= wire.bytes;
        // a document that will not be shown ends as a canceled load
        if (kind === 'document' && !displayable(last)) fail('net::ERR_ABORTED');
        else if (!quietSW && page._netState !== '') this.#emitLoadingFinished(page, id, headerBytes + bodyBytes);
        if (bytes && bytes._initialRaw) {
          if (stored) {
            bytes.dropInitialRaw();
          } else if (kind !== 'module' && kind !== 'worker' && kind !== 'eventsource') {
            if (bytes._bytes === null) void bytes.bytes;
            bytes.dropInitialRaw();
          }
        }
        return last;
        } finally {
          coalesceSlot?.done();
        }
      }
      return fail('net::ERR_TOO_MANY_REDIRECTS');
    } finally {
      fastResumed?.coalesceSlot?.done();
    }
  }

  // JIT-compiled synchronous helpers called from async PageNetwork.load / loadForPage.
  #emitDataReceived(page, id, dataLength, encodedDataLength) {
    const sid = page.singleNetSession();
    if (sid) {
      const tsStr = perfTsStr(performance.now());
      page.browser.write(`{"sessionId":"${sid}","method":"Network.dataReceived","params":{"requestId":"${id}","timestamp":${tsStr},"dataLength":${dataLength},"encodedDataLength":${encodedDataLength}}}`);
    } else {
      page.emit('Network', 'Network.dataReceived', { requestId: id, timestamp: performance.now() / 1000, dataLength, encodedDataLength });
    }
  }
  #emitLoadingFinished(page, id, encodedDataLength) {
    const sid = page.singleNetSession();
    if (sid) {
      const tsStr = perfTsStr(performance.now());
      page.browser.write(`{"sessionId":"${sid}","method":"Network.loadingFinished","params":{"requestId":"${id}","timestamp":${tsStr},"encodedDataLength":${encodedDataLength}}}`);
    } else {
      page.emit('Network', 'Network.loadingFinished', { requestId: id, timestamp: performance.now() / 1000, encodedDataLength });
    }
  }
  #emitLoadFail(page, url, id, type, quietSW, text, blockedReason) {
    const msg = text || blockedReason || 'net::ERR_FAILED';
    if (!quietSW && text !== 'net::ERR_ABORTED') page.resourceError(url, id, msg);
    if (!quietSW && page._netState !== '') {
      page.emit('Network', 'Network.loadingFailed', { requestId: id, timestamp: performance.now() / 1000, type, errorText: text, canceled: text === 'net::ERR_ABORTED', ...(blockedReason ? { blockedReason } : {}) });
    }
    return { error: msg };
  }
  #tryFastPrep(page, frame, id, loaderId, type, url, kind, mode, dest, credentials, referrer, startedMs) {
    if (kind !== 'module' && kind !== 'script' && kind !== 'stylesheet' && kind !== 'font' && kind !== 'image' && kind !== 'fetch' && kind !== 'xhr') return null;
    if (this._extraKeys.length !== 0 || this.cacheDisabled || this.offline || this.blocked.length !== 0 || this._hasIntercepts) return null;
    const ctx = page.context;
    if (ctx.services || frame.serviceWorker || frame.opaque || page.browser.blockRequest || !ctx.cookies.empty || !ctx.logins.empty) return null;
    const netSt0 = page._netState;
    if (netSt0 === null) return null;
    const origin = frame.origin;
    if (!origin || origin === 'null' || url.length <= origin.length || url.charCodeAt(origin.length) !== 47 || !url.startsWith(origin)) return null;
    if (BAD_FAST_URL.test(url)) return null;
    if (url.indexOf('/.') >= 0 && (url.indexOf('/./') >= 0 || url.indexOf('/../') >= 0 || url.endsWith('/.') || url.endsWith('/..'))) return null;
    const oInfo = fastOriginInfo(origin);
    if (!oInfo.ok) return null;
    const prof = fastReqProfile(frame, page, origin, oInfo, kind, mode, dest);
    const resolvedRef = prof.hasSiteRef ? fastSameOriginRef(referrer, origin, frame.referrerPolicy, frame._fastReqRef) : null;
    if (resolvedRef === undefined) return null;
    const fastRefStr = resolvedRef || '';
    let request, fastReqJson, outbound;
    if (resolvedRef === frame._fastReqRef) {
      request = { url, method: 'GET', headers: prof.pairs, body: null };
      fastReqJson = prof.json;
      outbound = prof.outbound;
    } else {
      request = { url, method: 'GET', headers: resolvedRef ? prof.basePairs.concat([['referer', resolvedRef]], prof.secPairs) : prof.basePairs.concat(prof.secPairs), body: null };
      fastReqJson = resolvedRef ? (prof.jsonHead + ',"referer":' + JSON.stringify(resolvedRef) + prof.jsonTail) : (prof.jsonHead + prof.jsonTail);
      outbound = resolvedRef ? prof.baseOut.concat([['Referer', resolvedRef]], prof.secOut) : prof.baseOut.concat(prof.secOut);
    }
    const cookies = credentials !== 'omit';
    const httpCache = ctx.httpCache;
    if (httpCache) {
      if (httpCache.lookup(url, request.headers, cookies) !== null) return null;
    }
    const canCoalesce = !!httpCache && (kind === 'module' || kind === 'script' || kind === 'stylesheet' || kind === 'font');
    let coalesceSlot = null;
    if (canCoalesce) {
      const ck = url + '\0' + (cookies ? '1' : '0');
      if (httpCache.pending.has(ck)) return null;
      coalesceSlot = new PendingLoad(httpCache, ck);
    }
    const startedStr = perfTsStr(startedMs);
    const urlJson = JSON.stringify(url);
    if (netSt0 !== '') {
      const initType = kind === 'fetch' || kind === 'xhr' ? 'script' : 'parser';
      const wtStr = tsStrOf(Date.now());
      const ldr = loaderId ?? frame.loaderId;
      let ldrJson;
      if (ldr === frame._fastLoaderVal) ldrJson = frame._fastLoaderJson;
      else { ldrJson = JSON.stringify(ldr); if (ldr === frame.loaderId) { frame._fastLoaderVal = ldr; frame._fastLoaderJson = ldrJson; } }
      let docJson;
      if (frame.url === frame._fastDocUrlVal) docJson = frame._fastDocUrlJson;
      else { docJson = JSON.stringify(frame.url); frame._fastDocUrlVal = frame.url; frame._fastDocUrlJson = docJson; }
      if (page.browser.writeFastReqSent) {
        page.browser.writeFastReqSent(netSt0, id, ldrJson, docJson, urlJson, fastReqJson, startedStr, wtStr, initType, type, frame.id);
      } else {
        page.browser.write('{"sessionId":"' + netSt0 + '","method":"Network.requestWillBeSent","params":{"requestId":"' + id + '","loaderId":' + ldrJson + ',"documentURL":' + docJson + ',"request":{"url":' + urlJson + ',"method":"GET","headers":' + fastReqJson + ',"mixedContentType":"none","initialPriority":"High","referrerPolicy":"strict-origin-when-cross-origin","isSameSite":true},"timestamp":' + startedStr + ',"wallTime":' + wtStr + ',"initiator":{"type":"' + initType + '"},"redirectHasExtraInfo":false,"type":"' + type + '","frameId":"' + frame.id + '","hasUserGesture":false}}');
      }
    }
    return {
      id, loaderId, type, url, urlJson, kind, dest, cookies, origin, oInfo, httpCache,
      fastProf: prof, fastReqJson, fastRefStr, request, outbound,
      coalesceSlot, startedMs, startedStr, asked: 0,
    };
  }
  #tryFastComplete(page, frame, prep, r, control, direct = false) {
    if (r.status !== 200 || !r.wire || !r.body) return null;
    const list = r.wire.rawResponseHeaders;
    if (!list) return null;
    const kind = prep.kind;
    // Only buffered subresources. Recheck mutable policy after waiting
    // for headers, before consuming any bytes or emitting a response.
    if (kind !== 'module' && kind !== 'script' && kind !== 'stylesheet' && kind !== 'font') return null;
    if (this.offline || this.cacheDisabled || this.blocked.length || this._hasIntercepts ||
        page.browser.blockRequest || page.context.services || frame.opaque ||
        frame.origin !== prep.origin || !page.context.cookies.empty || !page.context.logins.empty) return null;
    if (!prep.oInfo.trustworthy && /^https:/i.test(frame.site || frame.url)) return null;
    // Preparation excluded fragments, backslashes, dot segments and
    // non-ASCII. Check possible escapes and encoded/query-adjacent dot segments as URLs.
    if ((/[%"'<>`{}^]/.test(prep.url) || (prep.url.indexOf('/.') >= 0 && /\/\.\.?(?:[/?]|$)/.test(prep.url))) && new URL(prep.url).href !== prep.url) return null;
    const idx = headerIdx(list);
    if (idx['clear-site-data'] !== undefined || Array.isArray(idx['content-type'])) return null;
    const ct = idx['content-type'] ?? '';
    const ce = idxLookup(idx, 'content-encoding') ?? '';
    if (ce && ce.split(',', 11).length > 10) return null;
    const { mime, charset } = fastExtractMime(ct);
    if ((kind === 'script' || kind === 'stylesheet') && isNoSniff(idxLookup(idx, 'x-content-type-options') ?? '') &&
        !(kind === 'stylesheet' ? mime === 'text/css' : javascriptMime(mime))) return null;
    if ((kind === 'script' || (kind === 'module' && (prep.dest ?? 'script') === 'script')) &&
        mime !== 'text/javascript' && mime !== 'application/javascript' &&
        /^(?:(?:audio|image|video)\/|text\/csv$)/.test(mime) && !mime.endsWith('+json')) return null;
    let hdrObj = null;
    let dupKey = false;
    const netSt = page._netState;
    if (netSt !== '' && !(netSt && page.browser.writeFastLiveNet)) {
      hdrObj = {};
      for (let i = 0; i < list.length; i++) {
        const k = list[i][0], v = list[i][1];
        const c0 = k.charCodeAt(0);
        if (k.length >= 10 && (c0 === 115 || c0 === 83) && k.slice(0, 10).toLowerCase() === 'set-cookie') return null;
        if (k in hdrObj) { dupKey = true; hdrObj[k] += ', ' + v; }
        else hdrObj[k] = v;
      }
    } else {
      for (let i = 0; i < list.length; i++) {
        const k = list[i][0];
        const c0 = k.charCodeAt(0);
        if (k.length >= 10 && (c0 === 115 || c0 === 83) && k.slice(0, 10).toLowerCase() === 'set-cookie') return null;
      }
    }
    const info = {ct, ce, mime, charset, hdrObj, dupKey, idx};
    if (!r.body.takeWhole) {
      if (direct && r.body.readDirect) {
        this.#readFastBodyDirect(control, page, frame, prep, r, info);
        return DIRECT_PENDING;
      }
      return this.#readFastBody(page, frame, prep, r, info, control.getController ? control.getController() : control);
    }
    const bytes = r.body.takeWhole();
    if (!bytes) return null;
    return this.#finishFast(page, frame, prep, r, info, bytes);
  }
  #readFastBodyDirect(ctrl, page, frame, prep, r, info) {
    const now = performance.now();
    info.headers = Math.round((now - prep.startedMs) * 10) / 10;
    this.#emitFastResponse(page, frame, prep, r, info, now, info.headers);
    let first = null, parts = null, size = 0;
    const dropParts = chunk => {
      chunk?.dropInitialRaw?.();
      first?.dropInitialRaw?.();
      if (parts) for (let i = 0; i < parts.length; i++) parts[i]?.dropInitialRaw?.();
      first = null;
      parts = null;
    };
    const onErr = e => {
      ctrl.reqId = -1;
      dropParts(null);
      if (ctrl.settled) return;
      ctrl.settled = true;
      prep.coalesceSlot?.done();
      prep.coalesceSlot = null;
      this.#inflight.delete(ctrl.id);
      frame.networkChanged();
      const result = this.#emitLoadFail(page, prep.url, prep.id, prep.type, false, ctrl.aborted ? 'net::ERR_ABORTED' : errorText(e));
      result.timed = this.#fastTiming(prep, r, info, Math.round((performance.now() - prep.startedMs) * 10) / 10, size, size);
      this.#deliverFast(ctrl, this.#finishLoadForPage(frame, ctrl.data, result, true, undefined));
    };
    const onChunk = res => {
      ctrl.reqId = -1;
      const chunk = res.done ? null : res.value;
      if (ctrl.settled || ctrl.aborted) {
        dropParts(chunk);
        if (!ctrl.settled) this._cancelFast(ctrl);
        return;
      }
      if (chunk) {
        size += chunk.length;
        if (size > MAX_BODY) {
          dropParts(chunk);
          transportFetch.cancel(r.body.id);
          ctrl.settled = true;
          prep.coalesceSlot?.done();
          prep.coalesceSlot = null;
          this.#inflight.delete(ctrl.id);
          frame.networkChanged();
          const fail = this.#emitLoadFail(page, prep.url, prep.id, prep.type, false, 'net::ERR_INSUFFICIENT_RESOURCES');
          this.#deliverFast(ctrl, { error: fail.error, hops: undefined, timed: fail.timed });
          return;
        }
        if (!first) first = chunk;
        else (parts ??= [first]).push(chunk);
      }
      if (res.done || r.body._eof) {
        let bytes = first;
        if (parts) bytes = Buffer.concat(parts);
        else if (!bytes) bytes = Buffer.alloc(0);
        const done = this.#finishFast(page, frame, prep, r, info, bytes);
        ctrl.settled = true;
        prep.coalesceSlot?.done();
        prep.coalesceSlot = null;
        this.#inflight.delete(ctrl.id);
        frame.networkChanged();
        this.#deliverFast(ctrl, this.#finishLoadForPage(frame, ctrl.data, done, true, undefined));
        return;
      }
      ctrl.reqId = r.body.id;
      r.body.readDirect(onChunk, onErr);
    };
    ctrl.reqId = r.body.id;
    r.body.readDirect(onChunk, onErr);
  }
  async #readFastBody(page, frame, prep, r, info, control) {
    const now = performance.now();
    info.headers = Math.round((now - prep.startedMs) * 10) / 10;
    this.#emitFastResponse(page, frame, prep, r, info, now, info.headers);
    let first, parts, size = 0;
    try {
      for await (const chunk of r.body) {
        size += chunk.length;
        if (size > MAX_BODY) {
          control.abort();
          return this.#emitLoadFail(page, prep.url, prep.id, prep.type, false, 'net::ERR_INSUFFICIENT_RESOURCES');
        }
        if (!first) first = chunk;
        else (parts ??= [first]).push(chunk);
      }
    } catch (e) {
      const result = this.#emitLoadFail(page, prep.url, prep.id, prep.type, false, control.signal.aborted ? 'net::ERR_ABORTED' : errorText(e));
      result.timed = this.#fastTiming(prep, r, info, Math.round((performance.now() - prep.startedMs) * 10) / 10, size, size);
      return result;
    }
    let bytes = first;
    if (parts) bytes = Buffer.concat(parts);
    else if (!bytes) bytes = Buffer.alloc(0);
    return this.#finishFast(page, frame, prep, r, info, bytes);
  }
  #fastTiming(prep, r, info, end, encoded, decoded) {
    return {
      pass:true, readable:true, hops:0, from:0, asked:prep.asked, headers:info.headers ?? end, end,
      encoded, decoded, kept:0, protocol:r.wire.protocol ?? 'http/1.1', status:200, mime:info.mime,
      encoding:info.ce, server:idxLookup(info.idx, 'server-timing') ?? '', secure:prep.oInfo.isHttps,
    };
  }
  #finishFast(page, frame, prep, r, info, bytes) {
    const wire = r.wire, list = wire.rawResponseHeaders;
    const {mime, ct, idx} = info;
    const kind = prep.kind;
    const id = prep.id;
    if (this._hasBodies) this.#remember(id, bytes, mime);
    let stored = null;
    if (prep.httpCache && !this.cacheDisabled) {
      stored = prep.httpCache.store(prep.url, 200, r.statusText, list, prep.request.headers, bytes, prep.cookies, 'GET', wire.protocol, idx, true);
      if (prep.coalesceSlot && stored && stored.status === 200) prep.coalesceSlot.shared = stored;
    }
    prep.coalesceSlot?.done();
    prep.coalesceSlot = null;
    const pNow = performance.now();
    const endMs = Math.round((pNow - prep.startedMs) * 10) / 10;
    let bodyBytes = wire.bytes;
    if (wire.framing && (info.headers === undefined || idxLookup(idx, 'transfer-encoding') === 'chunked')) bodyBytes += wire.framing;
    if (info.headers === undefined) {
      this.#emitFastResponse(page, frame, prep, r, info, pNow, endMs, bytes, bodyBytes);
    } else if (page._netState !== '') {
      this.#emitDataReceived(page, id, bytes.length, bodyBytes);
      this.#emitLoadingFinished(page, id, (wire.headerBytes ?? 0) + bodyBytes);
    }
    if (stored) stored.wireBytes ??= wire.bytes;
    const timed = this.#fastTiming(prep, r, info, endMs, wire.bytes, bytes.length);
    const cd = idxLookup(idx, 'content-disposition') ?? '';
    const last = {
      status: 200, statusText: r.statusText, headers: list, url: prep.url, bytes, type: ct,
      mime, disposition: cd, redirected: false, crossed: false, cors: false, opaque: false, muted: false, timed,
    };
    if (bytes._initialRaw) {
      if (stored) {
        bytes.dropInitialRaw();
      } else if (kind !== 'module') {
        if (bytes._bytes === null) void bytes.bytes;
        bytes.dropInitialRaw();
      }
    }
    return last;
  }
  #emitFastResponse(page, frame, prep, r, info, pNow, endMs, bytes, bodyBytes) {
    const wire = r.wire, list = wire.rawResponseHeaders;
    const {mime, charset, hdrObj, dupKey} = info;
    const id = prep.id, proto = wire.protocol ?? 'http/1.1', headerBytes = wire.headerBytes ?? 0;
    const netSt = page._netState;
    if (netSt !== '') {
      const tsStr = perfTsStr(pNow);
      const nowMs = Date.now();
      const nowStr = nowStrOf(nowMs);
      const sec = prep.oInfo.isHttps ? 'secure' : 'insecure';
      if (netSt) {
        const reqRawJ = wireRequestJson(wire, prep.request, prep.outbound === prep.fastProf.outbound && prep.fastProf);
        const ldr = prep.loaderId ?? frame.loaderId;
        const ldrJson = ldr === frame._fastLoaderVal ? frame._fastLoaderJson : JSON.stringify(ldr);
        if (page.browser.writeFastLiveNet) {
          const flags = (wire.connectionReused ? 1 : 0) | (prep.oInfo.isHttps ? 2 : 0) | (proto === 'h2' ? 4 : 0) | (bytes ? 8 : 0) | (proto === 'http/1.0' ? 16 : 0);
          if (page.browser.writeFastLiveNet(
            netSt, id, ldrJson, prep.urlJson, reqRawJ, list, prep.type, frame.id,
            r.statusText, mime, charset, flags, wire.connectionId ?? 0, headerBytes,
            prep.startedStr, endMs, tsStr, nowStr, bytes ? bytes.length : 0, bytes ? bodyBytes : 0
          )) return;
        }
        let hObj = hdrObj, dKey = dupKey;
        if (hObj === null) {
          hObj = {};
          for (let i = 0; i < list.length; i++) {
            const k = list[i][0], v = list[i][1];
            if (k in hObj) { dKey = true; hObj[k] += ', ' + v; }
            else hObj[k] = v;
          }
        }
        const hdrsJson = JSON.stringify(hObj);
        const rawHdrsJson = dKey ? JSON.stringify(rawHeaderObject(list)) : hdrsJson;
        const stJson = r.statusText === 'OK' ? '"OK"' : JSON.stringify(r.statusText);
        const mimeJson = mime === 'text/javascript' ? '"text/javascript"' : mime === 'text/css' ? '"text/css"' : mime === 'application/json' ? '"application/json"' : JSON.stringify(mime);
        const csJson = charset === '' ? '""' : charset === 'utf-8' ? '"utf-8"' : JSON.stringify(charset);
        const f1 = '{"sessionId":"' + netSt + '","method":"Network.requestWillBeSentExtraInfo","params":{"requestId":"' + id + '","associatedCookies":[],"headers":' + reqRawJ + '}}';
        let f2;
        if (proto === 'h2') {
          f2 = '{"sessionId":"' + netSt + '","method":"Network.responseReceivedExtraInfo","params":{"requestId":"' + id + '","blockedCookies":[],"headers":' + rawHdrsJson + ',"resourceIPAddressSpace":"Local","statusCode":200}}';
        } else {
          f2 = '{"sessionId":"' + netSt + '","method":"Network.responseReceivedExtraInfo","params":{"requestId":"' + id + '","blockedCookies":[],"headers":' + rawHdrsJson + ',"headersText":' + JSON.stringify(wire.headersText) + ',"resourceIPAddressSpace":"Local","statusCode":200}}';
        }
        const f3 = '{"sessionId":"' + netSt + '","method":"Network.responseReceived","params":{"requestId":"' + id + '","loaderId":' + ldrJson + ',"timestamp":' + tsStr + ',"type":"' + prep.type + '","response":{"url":' + prep.urlJson + ',"status":200,"statusText":' + stJson + ',"headers":' + hdrsJson + ',"mimeType":' + mimeJson + ',"charset":' + csJson + ',"connectionReused":' + (wire.connectionReused ? 'true' : 'false') + ',"connectionId":' + (wire.connectionId ?? 0) + ',"fromDiskCache":false,"fromServiceWorker":false,"fromPrefetchCache":false,"encodedDataLength":' + headerBytes + ',"timing":{"requestTime":' + prep.startedStr + ',"proxyStart":-1,"proxyEnd":-1,"dnsStart":-1,"dnsEnd":-1,"connectStart":-1,"connectEnd":-1,"sslStart":-1,"sslEnd":-1,"workerStart":-1,"workerReady":-1,"workerFetchStart":-1,"workerRespondWithSettled":-1,"sendStart":0,"sendEnd":0,"pushStart":0,"pushEnd":0,"receiveHeadersStart":0,"receiveHeadersEnd":' + endMs + '},"responseTime":' + nowStr + ',"protocol":"' + proto + '","alternateProtocolUsage":"unspecifiedReason","securityState":"' + sec + '"},"hasExtraInfo":true,"frameId":"' + frame.id + '"}}';
        if (!bytes) {
          if (page.browser.writeBatch) page.browser.writeBatch(f1 + '\n' + f2 + '\n' + f3);
          else {
            page.browser.write(f1);
            page.browser.write(f2);
            page.browser.write(f3);
          }
          return;
        }
        const f4 = '{"sessionId":"' + netSt + '","method":"Network.dataReceived","params":{"requestId":"' + id + '","timestamp":' + tsStr + ',"dataLength":' + bytes.length + ',"encodedDataLength":' + bodyBytes + '}}';
        const f5 = '{"sessionId":"' + netSt + '","method":"Network.loadingFinished","params":{"requestId":"' + id + '","timestamp":' + tsStr + ',"encodedDataLength":' + (headerBytes + bodyBytes) + '}}';
        if (page.browser.writeBatch) {
          page.browser.writeBatch(f1 + '\n' + f2 + '\n' + f3 + '\n' + f4 + '\n' + f5);
        } else {
          page.browser.write(f1);
          page.browser.write(f2);
          page.browser.write(f3);
          page.browser.write(f4);
          page.browser.write(f5);
        }
      } else {
        page.emit('Network', 'Network.requestWillBeSentExtraInfo', { requestId: id, associatedCookies: [], headers: rawHeaderObject(wire.rawRequestHeaders ?? prep.request.headers) });
        page.emit('Network', 'Network.responseReceivedExtraInfo', {
          requestId: id, blockedCookies: [], headers: dupKey ? rawHeaderObject(list) : hdrObj,
          headersText: proto === 'h2' ? undefined : wire.headersText,
          resourceIPAddressSpace: 'Local', statusCode: 200,
        });
        page.emit('Network', 'Network.responseReceived', {
          requestId: id, loaderId: prep.loaderId ?? frame.loaderId, timestamp: pNow / 1000, type: prep.type,
          response: {
            url: prep.url, status: 200, statusText: r.statusText, headers: hdrObj, mimeType: mime, charset,
            connectionReused: wire.connectionReused ?? false, connectionId: wire.connectionId ?? 0,
            fromDiskCache: false, fromServiceWorker: false, fromPrefetchCache: false, encodedDataLength: headerBytes,
            timing: { requestTime: prep.startedMs / 1000, proxyStart: -1, proxyEnd: -1, dnsStart: -1, dnsEnd: -1, connectStart: -1, connectEnd: -1, sslStart: -1, sslEnd: -1, workerStart: -1, workerReady: -1, workerFetchStart: -1, workerRespondWithSettled: -1, sendStart: 0, sendEnd: 0, pushStart: 0, pushEnd: 0, receiveHeadersStart: 0, receiveHeadersEnd: endMs },
            responseTime: nowMs, protocol: proto, alternateProtocolUsage: 'unspecifiedReason', securityState: sec,
          },
          hasExtraInfo: true, frameId: frame.id,
        });
        if (!bytes) return;
        page.emit('Network', 'Network.dataReceived', { requestId: id, timestamp: pNow / 1000, dataLength: bytes.length, encodedDataLength: bodyBytes });
        page.emit('Network', 'Network.loadingFinished', { requestId: id, timestamp: pNow / 1000, encodedDataLength: headerBytes + bodyBytes });
      }
    }
  }
  #emitReqWillBeSentFast(page, frame, netSt0, id, loaderId, kind, hop, bare, target, request, fastReqJson, redirectHasExtraInfo, type) {
    const reqHdrs = fastReqJson ?? JSON.stringify(headerObject(request.headers, /^cookie2?$/i));
    const hash = target.hash;
    const rUrl = hash ? bare.slice(0, bare.length - hash.length) : bare;
    const fragPart = hash ? ',"urlFragment":' + JSON.stringify(hash) : '';
    const docUrl = kind === 'document' ? hop : frame.url;
    const initType = kind === 'document' ? 'other' : kind === 'fetch' || kind === 'xhr' ? 'script' : 'parser';
    const tsStr = perfTsStr(performance.now());
    const wtStr = tsStrOf(Date.now());
    const ldr = loaderId ?? frame.loaderId;
    let ldrJson;
    if (ldr === frame._fastLoaderVal) ldrJson = frame._fastLoaderJson;
    else { ldrJson = JSON.stringify(ldr); if (ldr === frame.loaderId) { frame._fastLoaderVal = ldr; frame._fastLoaderJson = ldrJson; } }
    let docJson;
    if (docUrl === frame._fastDocUrlVal) docJson = frame._fastDocUrlJson;
    else { docJson = JSON.stringify(docUrl); if (docUrl === frame.url) { frame._fastDocUrlVal = docUrl; frame._fastDocUrlJson = docJson; } }
    page.browser.write('{"sessionId":"' + netSt0 + '","method":"Network.requestWillBeSent","params":{"requestId":"' + id + '","loaderId":' + ldrJson + ',"documentURL":' + docJson + ',"request":{"url":' + JSON.stringify(rUrl) + fragPart + ',"method":"' + request.method + '","headers":' + reqHdrs + ',"mixedContentType":"none","initialPriority":"High","referrerPolicy":"strict-origin-when-cross-origin","isSameSite":true},"timestamp":' + tsStr + ',"wallTime":' + wtStr + ',"initiator":{"type":"' + initType + '"},"redirectHasExtraInfo":' + (redirectHasExtraInfo ? 'true' : 'false') + ',"type":"' + type + '","frameId":"' + frame.id + '","hasUserGesture":false}}');
  }
  #emitExtraInfoFast(page, sidE, id, wire, request, response, meta, fastProf) {
    const reqRawJ = wireRequestJson(wire, request, fastProf);
    const f1 = '{"sessionId":"' + sidE + '","method":"Network.requestWillBeSentExtraInfo","params":{"requestId":"' + id + '","associatedCookies":[],"headers":' + reqRawJ + '}}';
    const sameRaw = meta && wire?.rawResponseHeaders === response.headers;
    const rj = sameRaw
      ? (meta.rawHeadersJson ?? (meta.rawHeadersJson = JSON.stringify(meta.rawHeadersObj ?? (meta.rawHeadersObj = rawHeaderObject(response.headers)))))
      : JSON.stringify(rawHeaderObject(wire?.rawResponseHeaders ?? response.headers));
    let f2;
    if (wire?.protocol === 'h2') {
      f2 = '{"sessionId":"' + sidE + '","method":"Network.responseReceivedExtraInfo","params":{"requestId":"' + id + '","blockedCookies":[],"headers":' + rj + ',"resourceIPAddressSpace":"Local","statusCode":' + response.status + '}}';
    } else {
      const htj = sameRaw
        ? (meta.headersTextJson ?? (meta.headersTextJson = JSON.stringify(wire.headersText)))
        : JSON.stringify(wire?.headersText ?? responseHeaderText(response));
      f2 = '{"sessionId":"' + sidE + '","method":"Network.responseReceivedExtraInfo","params":{"requestId":"' + id + '","blockedCookies":[],"headers":' + rj + ',"headersText":' + htj + ',"resourceIPAddressSpace":"Local","statusCode":' + response.status + '}}';
    }
    if (page.browser.writeBatch) page.browser.writeBatch(f1 + '\n' + f2);
    else { page.browser.write(f1); page.browser.write(f2); }
  }
  #emitRespReceivedFast(page, frame, sidR, id, loaderId, type, hop, target, response, wire, meta, getDescHeaders, mime, charset, headerBytes, startedMs, hasExtraInfo) {
    const mh = meta ? (meta.headersJson ?? (meta.headersJson = JSON.stringify(meta.headersObj))) : JSON.stringify(getDescHeaders());
    const pNow = performance.now();
    const tsStr = perfTsStr(pNow);
    const startedStr = perfTsStr(startedMs);
    const recvEnd = Math.round((pNow - startedMs) * 10) / 10;
    const nowStr = nowStrOf(Date.now());
    const proto = wire?.protocol ?? response.protocol ?? 'http/1.1';
    const sec = target.protocol === 'https:' ? 'secure' : 'insecure';
    const ldr = loaderId ?? frame.loaderId;
    const ldrJson = ldr === frame._fastLoaderVal ? frame._fastLoaderJson : JSON.stringify(ldr);
    page.browser.write('{"sessionId":"' + sidR + '","method":"Network.responseReceived","params":{"requestId":"' + id + '","loaderId":' + ldrJson + ',"timestamp":' + tsStr + ',"type":"' + type + '","response":{"url":' + JSON.stringify(hop) + ',"status":' + response.status + ',"statusText":' + JSON.stringify(response.statusText) + ',"headers":' + mh + ',"mimeType":' + JSON.stringify(mime) + ',"charset":' + JSON.stringify(charset) + ',"connectionReused":' + (wire?.connectionReused ? 'true' : 'false') + ',"connectionId":' + (wire?.connectionId ?? 0) + ',"fromDiskCache":' + (response.fromDiskCache ? 'true' : 'false') + ',"fromServiceWorker":' + (response.worker ? 'true' : 'false') + ',"fromPrefetchCache":false,"encodedDataLength":' + headerBytes + ',"timing":{"requestTime":' + startedStr + ',"proxyStart":-1,"proxyEnd":-1,"dnsStart":-1,"dnsEnd":-1,"connectStart":-1,"connectEnd":-1,"sslStart":-1,"sslEnd":-1,"workerStart":-1,"workerReady":-1,"workerFetchStart":-1,"workerRespondWithSettled":-1,"sendStart":0,"sendEnd":0,"pushStart":0,"pushEnd":0,"receiveHeadersStart":0,"receiveHeadersEnd":' + recvEnd + '},"responseTime":' + nowStr + ',"protocol":"' + proto + '","alternateProtocolUsage":"unspecifiedReason","securityState":"' + sec + '"},"hasExtraInfo":' + (hasExtraInfo ? 'true' : 'false') + ',"frameId":"' + frame.id + '"}}');
  }

  // Loads for the page's scripts, in the form the engine expects: bodies are
  // strings with one unit per byte, except that the host decodes the kinds
  // Synchronous JIT-compiled fast path for subresource page fetches (avoids
  // nested async frames, AbortController and extra microtasks on native host).
  tryFastFetch(frame, data, streams, engine, base, navigation) {
    const kind = data.kind;
    if (kind !== 'module' && kind !== 'script' && kind !== 'stylesheet' && kind !== 'font' && kind !== 'image' && kind !== 'fetch' && kind !== 'xhr') return false;
    if (data.policed || data.body || data.stream || data.integrity || data.referer || data.required ||
        data.policy || data.freshFont || data.sourceSite || data.bodySourceNull || data.asker !== undefined ||
        (data.method !== undefined && data.method !== 'GET') ||
        (data.headers !== undefined && data.headers.length !== 0) ||
        (data.cache !== undefined && data.cache !== 'default') ||
        frame.serviceWorker) return false;
    const url = data.url;
    if (url.startsWith('blob:')) return false;
    const page = this.#page;
    const id = `${page.id}.${++this._nextId}`;
    const type = TYPES[kind] ?? 'Other';
    const mode = data.mode ?? (kind === 'stylesheet' ? 'no-cors' : 'cors');
    const credentials = data.credentials ?? 'same-origin';
    const startedMs = performance.now();
    const prep = this.#tryFastPrep(page, frame, id, undefined, type, url, kind, mode, data.dest, credentials, data.referrer, startedMs);
    if (!prep) return false;
    const critical = kind === 'stylesheet' || kind === 'image' || kind === 'script' || kind === 'module' || kind === 'font';
    const ctrl = new FastControl(this, id, frame, data, streams, engine, base, navigation, prep);
    this.#inflight.set(id, { control: ctrl, frame, critical, quiet: false, keepalive: !!data.keepalive });
    streams.set(data.id, ctrl);
    prep.asked = Math.round((performance.now() - startedMs) * 10) / 10;
    if (transportFetch.direct) {
      const wantWhole = kind === 'module' || kind === 'script' || kind === 'stylesheet' || kind === 'font';
      const omitReqHeaders = prep.outbound === prep.fastProf.outbound && !!prep.fastProf._wireReqHeaders;
      ctrl.reqId = transportFetch.direct(url, {
        contextId: page.context.id, method: 'GET', headers: prep.outbound, urlJson: prep.urlJson,
        whole: wantWhole, omitReqHeaders,
      }, ctrl);
    } else {
      transportFetch(url, {
        contextId: page.context.id, fresh: false, bodySourceNull: false,
        method: 'GET', headers: prep.outbound, signal: ctrl.getController().signal, urlJson: prep.urlJson,
      }).then(r => this._onFastResp(ctrl, r, startedMs), e => this._onFastErr(ctrl, e));
    }
    return true;
  }
  _cancelFast(ctrl) {
    if (ctrl.settled) return;
    ctrl.settled = true;
    const prep = ctrl.prep;
    prep.coalesceSlot?.done();
    prep.coalesceSlot = null;
    this.#inflight.delete(ctrl.id);
    ctrl.frame.networkChanged();
    const fail = this.#emitLoadFail(this.#page, prep.url, ctrl.id, prep.type, false, 'net::ERR_ABORTED');
    this.#deliverFast(ctrl, { error: fail.error, hops: undefined, timed: fail.timed });
  }
  #deliverFast(ctrl, out) {
    if (ctrl.streams.get(ctrl.data.id) === ctrl) ctrl.streams.delete(ctrl.data.id);
    if (ctrl.base === ctrl.frame.base && ctrl.engine === ctrl.frame.engine && ctrl.navigation === ctrl.frame.navSeq) {
      ctrl.engine?.fetched(ctrl.data.id, out);
    }
  }
  _onFastErr(ctrl, e) {
    ctrl.reqId = -1;
    if (ctrl.settled) return;
    ctrl.settled = true;
    const prep = ctrl.prep;
    prep.coalesceSlot?.done();
    prep.coalesceSlot = null;
    this.#inflight.delete(ctrl.id);
    ctrl.frame.networkChanged();
    const fail = this.#emitLoadFail(this.#page, prep.url, ctrl.id, prep.type, false, ctrl.aborted ? 'net::ERR_ABORTED' : errorText(e, true));
    this.#deliverFast(ctrl, { error: fail.error, hops: undefined, timed: fail.timed });
  }
  _onFastResp(ctrl, r, startedMs) {
    ctrl.reqId = -1;
    if (ctrl.settled) {
      if (r.body?.takeWhole) r.body.takeWhole()?.dropInitialRaw?.();
      else r.body?.cancel?.();
      return;
    }
    if (ctrl.aborted) {
      if (r.body?.takeWhole) r.body.takeWhole()?.dropInitialRaw?.();
      else r.body?.cancel?.();
      this._cancelFast(ctrl);
      return;
    }
    const page = this.#page, frame = ctrl.frame, prep = ctrl.prep;
    if (r.wire) {
      if (!r.wire.rawRequestHeaders && prep.fastProf._wireReqHeaders) {
        r.wire.rawRequestHeaders = prep.fastProf._wireReqHeaders;
      } else if (r.wire.rawRequestHeaders && prep.outbound === prep.fastProf.outbound && r.wire.protocol !== 'h2') {
        prep.fastProf._wireReqHeaders ??= r.wire.rawRequestHeaders;
      }
    }
    const done = this.#tryFastComplete(page, frame, prep, r, ctrl, true);
    if (done === DIRECT_PENDING) return;
    if (done && !(done instanceof Promise)) {
      ctrl.settled = true;
      prep.coalesceSlot?.done();
      prep.coalesceSlot = null;
      this.#inflight.delete(ctrl.id);
      frame.networkChanged();
      this.#deliverFast(ctrl, this.#finishLoadForPage(frame, ctrl.data, done, true, undefined));
      return;
    }
    this.#resumeFastFetch(ctrl, r, done, startedMs);
  }
  async #resumeFastFetch(ctrl, r, done, startedMs) {
    const frame = ctrl.frame, prep = ctrl.prep, data = ctrl.data;
    let res;
    try {
      if (done) {
        res = await done;
      } else {
        if (prep.request.headers === prep.fastProf.pairs) prep.request.headers = prep.request.headers.slice();
        const resumed = { prep, r, coalesceSlot: prep.coalesceSlot };
        prep.coalesceSlot = null;
        const part = p => {
          if (ctrl.base === frame.base && ctrl.engine === frame.engine && ctrl.navigation === frame.navSeq) {
            ctrl.engine?.fetched(data.id, p);
          }
        };
        res = await this.#loadSlow(frame, ctrl.id, prep.type, startedMs, ctrl.getController(), resumed, {
          ...data, control: ctrl.getController(), part, required: undefined,
          navigation: undefined, loaderId: undefined, requestId: undefined, referer: undefined, bypassWorkers: undefined,
        });
      }
    } finally {
      ctrl.settled = true;
      prep.coalesceSlot?.done();
      prep.coalesceSlot = null;
      this.#inflight.delete(ctrl.id);
      frame.networkChanged();
    }
    this.#deliverFast(ctrl, this.#finishLoadForPage(frame, data, res, true, undefined));
  }

  // Loads a resource for a page: fetches it, drops the host's own fields,
  // decodes text when the page needs text, and keeps binary for fetch/xhr/
  // image/font (and wasm modules). Images carry their size, and scripts
  // follow charset precedence. Everything else goes straight to the page,
  // which are always text.
  // `part` gets the pieces of a response that streams, and `control` the
  // means to abort it.
  async loadForPage(frame, o, { control, part, response, allowCachedBody = false, sourceSite, follow, asker }) {
    // Documents are for the host to load. Their text goes to their own site.
    if (o.kind === 'document' || !Object.hasOwn(TYPES,o.kind)) return {error:'net::ERR_ABORTED'};
    if (o.url.startsWith('blob:')) return this.#page.context.readBlob(asker ?? frame.origin,o,asker === undefined ? frame.originKey : undefined);
    const abort = new AbortController();
    control(abort);
    // Where redirects led, for a page whose policies may have a say in it.
    const hops = o.policed ? [] : undefined;
    const r = response || await this.load(frame, { ...o, control: abort, part, sourceSite, asker, hops, follow:hops && follow, required:undefined,
      navigation:undefined, loaderId:undefined, requestId:undefined, referer:undefined, bypassWorkers:undefined, // the host's own
      body: o.body instanceof Buffer ? o.body : o.body && Buffer.from(o.body, 'latin1') });
    return this.#finishLoadForPage(frame, o, r, allowCachedBody, hops);
  }
  #finishLoadForPage(frame, o, r, allowCachedBody, hops) {
    if (r.error) return { error: r.error, hops, timed: r.timed };
    if (frame.serviceWorker && o.kind === 'worker' && !javascriptMime(r.mime)) {
      if (r.bytes?._initialRaw) r.bytes.dropInitialRaw();
      return {error:'Unsupported script MIME type'};
    }
    if (o.stream) {
      if (r.bytes?._initialRaw) r.bytes.dropInitialRaw();
      return { end: true, timed: r.timed };
    }
    const out = { status: r.status, statusText: r.statusText, timed: r.timed, headers: r.headers, url: r.url, redirected: r.redirected, crossed: r.crossed, hops, cors: r.cors, muted: r.muted, body: '', cookies: this.#page.context.cookies.empty ? EMPTY_COOKIES : this.#page.context.cookies.forScript(frame.site) };
    if (r.opaque) {
      if (r.bytes?._initialRaw) r.bytes.dropInitialRaw();
      return { opaque: true, hops, timed: r.timed };
    }
    if (o.kind === 'prefetch') {
      if (r.bytes?._initialRaw) r.bytes.dropInitialRaw();
      return { ...out, headers: [] }; // only fills the cache
    }
    const isBin = o.kind === 'fetch' || o.kind === 'xhr' || o.kind === 'image' || o.kind === 'font' || (o.kind === 'module' && r.mime === 'application/wasm');
    // Text that can't be read fails its own load. Without an answer the page
    // would wait for it for ever.
    try {
      if (o.kind === 'image') {
        out.mime = r.mime;
        [out.width, out.height] = imageSize(r.bytes, r.mime);
      }
      if (allowCachedBody && r.bytes.length >= 256 && typeof Process !== 'undefined' && Process.cacheBody)
        return this.#withCachedBody(frame, o, r, out, isBin);
      if (allowCachedBody && r.bytes.length >= 256 && isBin) return this.#rawBody(r, out);
      return this.#inlineBody(frame, o, r, out, isBin);
    } catch {
      if (r.bytes?._initialRaw) r.bytes.dropInitialRaw();
      return { error: 'net::ERR_FAILED', hops, timed: r.timed };
    }
  }
  #rawBody(r, out) {
    out.raw = 'body';
    out._rawBytes = r.bytes;
    return out;
  }
  #tryRawBodyHandle(o, r, alwaysUtf8) {
    if (r.bytes._rawHandle > 0) {
      if (!alwaysUtf8) {
        if (o.kind !== 'script') return 0;
        const ih = inHeader(r.type);
        if (ih !== null && ih !== 'UTF-8') return 0;
      }
      return r.bytes._rawHandle;
    }
    if (typeof r.bytes.bytes !== 'string') return 0;
    if (!alwaysUtf8) {
      if (o.kind !== 'script') return 0;
      const bm = sniffBom(r.bytes);
      if (bm !== null && bm !== 'UTF-8') return 0;
      const ih = inHeader(r.type);
      if (ih !== null && ih !== 'UTF-8') return 0;
    }
    return Process.cacheBody(r.bytes.bytes, 2) || 0;
  }
  #attachBinBody(out, h, bytes) {
    out._bodyHandle = h;
    out._getBody = () => bytes.toString('latin1');
    out._recache = () => { const nh = Process.cacheBody(bytes.bytes, true) || -1; bytes._binHandle = nh; return nh; };
    out._onEvict = () => { bytes._binHandle = undefined; };
    return out;
  }
  #attachTextBody(out, h, frame, o, r, alwaysUtf8) {
    const bytes = r.bytes;
    out._bodyHandle = h;
    out._bodyDrop = bytes._initialRaw ? bytes : null;
    out._bodyFallback = { net: this, frame, o, r, alwaysUtf8 };
    return out;
  }
  _recacheTextBody(fb) {
    const nh = this.#tryRawBodyHandle(fb.o, fb.r, fb.alwaysUtf8);
    if (nh > 0) fb.r.bytes._textHandle = nh;
    return nh;
  }
  _getTextBody(fb) {
    return textOf(fb.r.bytes, { type: fb.r.type, kind: fb.o.kind, label: fb.o.charset, fallback: fb.frame.charset });
  }
  #withCachedBody(frame, o, r, out, isBin) {
    if (isBin) {
      let h = r.bytes._binHandle;
      if (h === undefined) {
        h = Process.cacheBody(r.bytes.bytes, true) || -1;
        r.bytes._binHandle = h;
      }
      if (r.bytes._initialRaw) r.bytes.dropInitialRaw();
      return h > 0 ? this.#attachBinBody(out, h, r.bytes) : this.#rawBody(r, out);
    } else if (o.kind === 'module' || o.kind === 'worker' || o.kind === 'eventsource' ||
               ((o.kind === 'script' || o.kind === 'stylesheet') && !o.charset && (!frame.charset || frame.charset === 'UTF-8'))) {
      let h = r.bytes._textHandle;
      const alwaysUtf8 = o.kind === 'module' || o.kind === 'worker' || o.kind === 'eventsource';
      if (h === undefined) {
        h = this.#tryRawBodyHandle(o, r, alwaysUtf8);
        if (!h) {
          const text = textOf(r.bytes, { type: r.type, kind: o.kind, label: o.charset, fallback: frame.charset });
          if (r.bytes._initialRaw) r.bytes.dropInitialRaw();
          h = Process.cacheBody(text, false) || -1;
          if (h <= 0) { r.bytes._textHandle = h; out.body = text; return out; }
        }
        r.bytes._textHandle = h;
      }
      if (h > 0) return this.#attachTextBody(out, h, frame, o, r, alwaysUtf8);
    }
    return this.#inlineBody(frame, o, r, out, isBin);
  }
  #inlineBody(frame, o, r, out, isBin) {
    out.body = isBin ? r.bytes.toString('latin1') : textOf(r.bytes, { type: r.type, kind: o.kind, label: o.charset, fallback: frame.charset });
    if (r.bytes?._initialRaw) r.bytes.dropInitialRaw();
    return out;
  }
  text(frame, r, kind) { return textOf(r.bytes, { type: r.type, kind, fallback: frame.charset }); }

  // The byte storage is shared. Each inspecting session owns its eviction
  // order and limits, independently of other clients attached to this tab.
  enableBodies(session, {maxTotalBufferSize = 16 * 1024 * 1024, maxResourceBufferSize = MAX_BODY}) {
    if (![maxTotalBufferSize, maxResourceBufferSize].every(n => Number.isSafeInteger(n) && n >= 0))
      throw new Error('Invalid response buffer size');
    const cache = this.#bodies.get(session) ?? {entries:new Map(), size:0};
    cache.limit = maxTotalBufferSize;
    cache.resource = Math.min(maxResourceBufferSize, maxTotalBufferSize);
    this.#bodies.set(session, cache);
    this._hasBodies = true;
    for (const [id, entry] of cache.entries) {
      if (entry.bytes.length > cache.resource) {
        entry.bytes?.releaseRaw?.();
        cache.size -= entry.bytes.length;
        cache.entries.delete(id);
      }
    }
    this.#trim(cache);
  }
  disableBodies(session) {
    const cache = this.#bodies.get(session);
    if (cache) {
      for (const entry of cache.entries.values()) entry.bytes?.releaseRaw?.();
      this.#bodies.delete(session);
    }
    this._hasBodies = this.#bodies.size > 0;
  }
  clearBodies() {
    for (const cache of this.#bodies.values()) {
      for (const entry of cache.entries.values()) entry.bytes?.releaseRaw?.();
    }
    this.#bodies.clear();
    this._hasBodies = false;
  }
  #trim(cache) {
    while (cache.entries.size > KEEP_BODIES || cache.size > cache.limit) {
      const oldest = cache.entries.keys().next().value;
      const e = cache.entries.get(oldest);
      e.bytes?.releaseRaw?.();
      cache.size -= e.bytes.length;
      cache.entries.delete(oldest);
    }
  }
  #remember(id, bytes, mime) {
    const entry = {bytes, mime};
    for (const cache of this.#bodies.values()) {
      if (bytes.length > cache.resource) continue;
      bytes.retainRaw?.();
      const prev = cache.entries.get(id);
      if (prev) prev.bytes?.releaseRaw?.();
      cache.size += bytes.length - (prev?.bytes.length ?? 0);
      cache.entries.set(id, entry);
      this.#trim(cache);
    }
  }
  // The committed document request uses the loader ID as its request ID.
  committed(loaderId) {
    for (const cache of this.#bodies.values()) {
      const current = cache.entries.get(loaderId);
      for (const [k, e] of cache.entries) {
        if (k !== loaderId) e.bytes?.releaseRaw?.();
      }
      cache.entries.clear();
      cache.size = current?.bytes.length ?? 0;
      if (current) cache.entries.set(loaderId, current);
    }
  }
  body(session, requestId) {
    const b = this.#bodies.get(session)?.entries.get(requestId);
    if (!b) throw new Error('No resource with given identifier found');
    const text = /^text\/|json|javascript|xml/.test(b.mime) && isValidUtf8(b.bytes);
    return { body: b.bytes.toString(text ? 'utf8' : 'base64'), base64Encoded: !text };
  }

  #describe(r, omit, parsedTarget = null) {
    const u = parsedTarget && parsedTarget.href === r.url ? parsedTarget : new URL(r.url);
    const href = u.href;
    const hash = u.hash;
    return {
      url: hash ? href.slice(0, href.length - hash.length) : href, ...(hash ? { urlFragment: hash } : {}), method: r.method, headers: headerObject(r.headers, omit),
      ...(r.body ? { postData: r.body.toString(), hasPostData: true, postDataEntries: [{ bytes: r.body.toString('base64') }] } : {}),
      mixedContentType: 'none', initialPriority: 'High', referrerPolicy: 'strict-origin-when-cross-origin', isSameSite: true,
    };
  }

  // ------------------------------------------------------ Fetch domain
  enableFetch(session, {patterns, handleAuthRequests}) {
    const active = (patterns ?? [{}]).filter(p => !p.requestStage || p.requestStage === 'Request')
      .map(p => ({type:p.resourceType, url:globToRegExp(p.urlPattern ?? '*')}));
    this.#intercepts.set(session, {session, patterns:active, auth:!!handleAuthRequests});
    this._hasIntercepts = true;
  }
  #intercept(url,type) {
    for (const client of this.#intercepts.values()) {
      if (client.patterns.some(p => (!p.type || p.type === type) && p.url.test(url))) return client;
    }
  }
  #pause(client, requestId, request, type, signal, frame, details) {
    const auth = !!details.authChallenge;
    return new Promise(resolve => {
      const cancel = () => done({action:'fail', reason:'Aborted'});
      const done = v => {
        if (this.#paused.get(requestId)?.done !== done) return;
        this.#paused.delete(requestId);
        signal.removeEventListener?.('abort',cancel);
        resolve(v);
      };
      this.#paused.set(requestId, {session:client.session, auth, done});
      if (signal.aborted) { cancel(); return; }
      signal.addEventListener('abort', cancel, {once:true});
      const params = {requestId, request:this.#describe(request), frameId:frame.id,
        resourceType:type === 'Fetch' ? 'XHR' : type, ...details};
      this.#page.browser.send({sessionId:client.session, method:auth ? 'Fetch.authRequired' : 'Fetch.requestPaused', params});
    });
  }
  #resume(session, id, verdict, auth = false) {
    const p = this.#paused.get(id);
    if (!p || p.session !== session || p.auth !== auth)
      throw Object.assign(new Error('Invalid InterceptionId.'), {code:-32602});
    p.done(verdict);
    return {};
  }
  continueWithAuth(session, {requestId,authChallengeResponse:answer}) {
    if (answer?.response === 'Default' || answer?.response === 'CancelAuth')
      return this.#resume(session,requestId,{action:'pass'},true);
    if (answer?.response !== 'ProvideCredentials' || typeof answer.username !== 'string' || typeof answer.password !== 'string')
      throw new Error('Invalid authChallengeResponse');
    return this.#resume(session,requestId,{action:'authorize',value:answer.username + ':' + answer.password},true);
  }
  continueRequest(session,p) {
    const request = {};
    if (p.url) request.url = p.url;
    if (p.method) request.method = p.method;
    if (p.postData !== undefined) request.body = Buffer.from(p.postData, 'base64');
    if (p.headers) request.headers = p.headers.filter(h => !/^(host|content-length|connection|cookie)$/i.test(h.name)).map(h => [h.name, h.value]);
    return this.#resume(session,p.requestId, { action: 'continue', request });
  }
  fulfillRequest(session,p) {
    const headers = (p.responseHeaders ?? []).map(h => [h.name.toLowerCase(), h.value]);
    return this.#resume(session,p.requestId, { action: 'fulfill', response: { status: p.responseCode, statusText: p.responsePhrase ?? '', headers, bytes: Buffer.from(p.body ?? '', 'base64') } });
  }
  failRequest(session,p) { return this.#resume(session,p.requestId, { action: 'fail', reason: p.errorReason }); }
  disableFetch(session) {
    if (!this.#intercepts.delete(session)) return;
    this._hasIntercepts = this.#intercepts.size > 0;
    for (const p of [...this.#paused.values()]) if (p.session === session)
      p.done({action:'continue', request:{}});
  }
}
