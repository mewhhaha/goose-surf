// Page-initiated HTTP: redirects, cookies, interception, CDP Network events.
import { textOf, extractMime, isNoSniff, shaBase64, sniffBom, decodeAs, inHeader, inCSS } from './encoding.mjs';
import { partitionOf, site } from './cookies.mjs';
import { bytesOf } from './common.mjs';
import { transportFetch } from './raw-http.mjs';
import { prohibitsMixedContent } from './policy.mjs';

// Ports no page may reach.
const BAD_PORTS = new Set([0, 1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);
const isBadPortObj = u => { const p = u.port; return p !== '' && BAD_PORTS.has(Number(p)); };
const isBadPort = url => isBadPortObj(new URL(url));
const MAX_REDIRECTS = 20;
const MAX_BODY = 64 * 1024 * 1024;
const KEEP_BODIES = 128;
export const javascriptMime = mime =>
  /^(?:(?:text|application)\/(?:x-)?(?:java|ecma)script|text\/(?:javascript1\.[0-5]|jscript|livescript))$/i.test(mime);
const TYPES = { document: 'Document', stylesheet: 'Stylesheet', image: 'Image', script: 'Script', module: 'Script', font: 'Font', fetch: 'Fetch', xhr: 'XHR', eventsource: 'EventSource', worker: 'Script', prefetch: 'Other', media: 'Media', cspreport: 'CSPViolationReport' };
// What a request is for, in the web's words. Modules and the scripts of workers are for more than one
// thing, and say so in `dest`.
const destinationOf = (kind, dest) => kind === 'stylesheet' ? 'style' : kind === 'media' ? 'video' : kind === 'module' ? dest || 'script' :
  kind === 'worker' ? dest || 'worker' : kind === 'cspreport' ? 'report' : kind === 'image' ? dest || 'image' : kind === 'script' || kind === 'font' ? kind : '';
// The mode that goes with it. importScripts() asks like a <script>.
const fetchModeOf = (kind, dest, mode, script) => script || kind === 'font' ? mode : kind === 'worker' && dest !== 'script' ? 'same-origin' : 'no-cors';
const ACCEPT = {
  document: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  stylesheet: 'text/css,*/*;q=0.1', image: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
};
// Methods that a cookie with SameSite=Lax goes along with, from another site.
const SAFE = /^(?:GET|HEAD|OPTIONS|TRACE)$/i;
// The headers that a client adds to requests. Like Chrome, this refuses what is
// no header at once. Later on no request could be made with it.
export const clientHeaders = headers => {
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (!/^[!#$%&'*+\-.^_`|~\w]+$/.test(name)) throw new Error('Invalid header name');
    if (typeof value !== 'string') throw new Error('Invalid header value, string expected');
    if (/[\0\r\n]|[^\0-\xff]/.test(value)) throw new Error('Invalid header value');
  }
  return headers;
};
// Headers a page may not set.
const FORBIDDEN = /^(accept-charset|accept-encoding|access-control-request-.*|connection|content-length|cookie2?|date|dnt|expect|host|keep-alive|origin|referer|set-cookie|te|trailer|transfer-encoding|upgrade|via|proxy-.*|sec-.*)$/i;

const errorText = (e, beforeHeaders = false) => {
  const code = e?.cause?.code ?? e?.code;
  if (/^net::/.test(code)) return code;
  if (code === 'ZSTD_WINDOW_SIZE_TOO_BIG') return 'net::ERR_ZSTD_WINDOW_SIZE_TOO_BIG';
  if (code === 'CONTENT_DECODING_FAILED') return 'net::ERR_CONTENT_DECODING_FAILED';
  if (code === 'EMPTY_RESPONSE' || (beforeHeaders && code === 'UND_ERR_SOCKET'))
    return 'net::ERR_EMPTY_RESPONSE';
  if (code === 'ECONNREFUSED') return 'net::ERR_CONNECTION_REFUSED';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'net::ERR_NAME_NOT_RESOLVED';
  if (code === 'ECONNRESET' || code === 'UND_ERR_SOCKET') return 'net::ERR_CONNECTION_RESET';
  if (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') return 'net::ERR_CONNECTION_TIMED_OUT';
  if (code === 'ERR_TLS_CERT_ALTNAME_INVALID') return 'net::ERR_CERT_COMMON_NAME_INVALID';
  if (code === 'CERT_HAS_EXPIRED' || code === 'CERT_NOT_YET_VALID') return 'net::ERR_CERT_DATE_INVALID';
  if (code === 'ERR_TUNNEL') return 'net::ERR_TUNNEL_CONNECTION_FAILED';
  if (/^ERR_SSL_/.test(String(code))) return 'net::ERR_SSL_PROTOCOL_ERROR';
  if (/CERT|SIGNED|SSL|TLS|UNABLE_TO_VERIFY/.test(String(code))) return 'net::ERR_CERT_AUTHORITY_INVALID';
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
const formHeader = (kind, name, value) => /^(?:accept|accept-language|content-language|range|ping-from|ping-to)$/.test(name) ||
  name === 'content-type' && (SIMPLE_TYPE.test(value) || value === 'text/ping' || kind === 'cspreport');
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
const CASES = new Map(['Accept', 'Accept-Encoding', 'Accept-Language', 'Authorization', 'Cache-Control', 'Content-Type', 'Cookie', 'Origin', 'Pragma', 'Referer', 'Sec-Fetch-Dest', 'Sec-Fetch-Mode', 'Sec-Fetch-Site', 'Sec-Fetch-User', 'Sec-GPC', 'User-Agent'].map(n => [n.toLowerCase(), n]));
// The last policy a Referrer-Policy header names that is one.
export const referrerPolicyOf = header => header.split(',').map(t => t.trim().toLowerCase()).findLast(t => VALID_RP.has(t)) ?? '';
const VALID_RP = new Set(['no-referrer', 'no-referrer-when-downgrade', 'same-origin', 'origin', 'strict-origin', 'origin-when-cross-origin', 'strict-origin-when-cross-origin', 'unsafe-url']);
const isTrustworthy = u => u.protocol === 'https:' || (typeof u.hostname === 'string' && (u.hostname === 'localhost' || u.hostname === 'localhost.' || u.hostname.endsWith('.localhost') || u.hostname.endsWith('.localhost.') || u.hostname === '[::1]' || /^127(?:\.\d+){3}$/.test(u.hostname)));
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
  return { status: 200, statusText: 'OK', headers: [['Content-Type', m[1] || 'text/plain;charset=US-ASCII']], bytes };
};

// In-memory HTTP cache per browser context (RFC 9111 subset). The limit in
// bytes is for all contexts together. Raw-handle bodies are deduplicated by
// content hash in native storage; JS-heap bodies keep a tighter cap.
const CACHE_MAX_ENTRIES = 8192;
const CACHE_MAX_BYTES = 512 * 1024 * 1024;
const CACHE_MAX_HEAP_BYTES = 64 * 1024 * 1024;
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
const _mimeEmpty = Object.freeze({ extracted: null, mime: '', charset: '', isJs: false, isBadScriptMime: false, utf8Ok: true });
const _mimeCache = new Map();
const fastExtractMime = ct => {
  if (!ct) return _mimeEmpty;
  let hit = _mimeCache.get(ct);
  if (hit !== undefined) return hit;
  const extracted = extractMime([ct]);
  const mime = extracted?.essence ?? '';
  const charset = extracted?.params.get('charset') ?? '';
  const ih = inHeader(ct);
  hit = {
    extracted,
    mime,
    charset,
    isJs: javascriptMime(mime),
    isBadScriptMime: /^(?:(?:audio|image|video)\/|text\/csv$)/.test(mime) && !mime.endsWith('+json'),
    utf8Ok: ih === null || ih === 'UTF-8',
  };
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
const _lowHdr = new Map([
  ['etag', 'etag'], ['ETag', 'etag'],
  ['cache-control', 'cache-control'], ['Cache-Control', 'cache-control'],
  ['date', 'date'], ['Date', 'date'],
  ['connection', 'connection'], ['Connection', 'connection'],
  ['keep-alive', 'keep-alive'], ['Keep-Alive', 'keep-alive'],
  ['content-type', 'content-type'], ['Content-Type', 'content-type'],
  ['content-length', 'content-length'], ['Content-Length', 'content-length'],
  ['content-encoding', 'content-encoding'], ['Content-Encoding', 'content-encoding'],
  ['vary', 'vary'], ['Vary', 'vary'],
  ['last-modified', 'last-modified'], ['Last-Modified', 'last-modified'],
  ['expires', 'expires'], ['Expires', 'expires'],
  ['age', 'age'], ['Age', 'age'],
  ['set-cookie', 'set-cookie'], ['Set-Cookie', 'set-cookie'],
  ['set-cookie2', 'set-cookie2'], ['Set-Cookie2', 'set-cookie2'],
  ['clear-site-data', 'clear-site-data'], ['Clear-Site-Data', 'clear-site-data'],
  ['access-control-allow-origin', 'access-control-allow-origin'], ['Access-Control-Allow-Origin', 'access-control-allow-origin'],
  ['x-content-type-options', 'x-content-type-options'], ['X-Content-Type-Options', 'x-content-type-options'],
  ['server-timing', 'server-timing'], ['Server-Timing', 'server-timing'],
  ['content-disposition', 'content-disposition'], ['Content-Disposition', 'content-disposition'],
  ['transfer-encoding', 'transfer-encoding'], ['Transfer-Encoding', 'transfer-encoding'],
  ['no-vary-search', 'no-vary-search'], ['No-Vary-Search', 'no-vary-search'],
  ['accept-ranges', 'accept-ranges'], ['Accept-Ranges', 'accept-ranges'],
]);
const lowHdr = k => {
  let low = _lowHdr.get(k);
  if (low === undefined) {
    low = k.toLowerCase();
    if (_lowHdr.size < 256) _lowHdr.set(k, low);
  }
  return low;
};
// Returns 0 = reject fast path, 1 = clean canonical fast URL, 2 = fast URL needing new URL() verify on 200.
const checkFastUrl = (url, from) => {
  const n = url.length;
  let prev = 0;
  let status = 1;
  for (let i = from; i < n; i++) {
    const c = url.charCodeAt(i);
    if (c <= 0x20 || c >= 0x7f || c === 35 || c === 92) return 0;
    if (c === 46 && prev === 47) {
      if (i + 1 === n) return 0;
      const c1 = url.charCodeAt(i + 1);
      if (c1 === 47 || c1 === 63) return 0;
      if (c1 === 46 && (i + 2 === n || url.charCodeAt(i + 2) === 47 || url.charCodeAt(i + 2) === 63)) return 0;
    } else if (c === 37 || c === 34 || c === 39 || c === 60 || c === 62 || c === 96 || c === 123 || c === 125 || c === 94) {
      status = 2;
    }
    prev = c;
  }
  return status;
};
const buildHeadersText = (status, statusText, headers) => {
  let ht = 'HTTP/1.1 ' + status + ' ' + statusText + '\r\n';
  for (let i = 0; i < headers.length; i++) ht += headers[i][0] + ': ' + headers[i][1] + '\r\n';
  return ht + '\r\n';
};
const headerIdx = list => {
  const n = list.length;
  let idx = list._hidx;
  if (idx && list._hlen === n) return idx;
  idx = Object.create(null);
  for (let i = 0; i < n; i++) {
    const pair = list[i];
    const low = lowHdr(pair[0]);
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
const perfTsStr = p => (p % 1 === 0 ? tsStrOf(p) : String(p / 1000));
const roundTenth = dt => (dt >= 0 && dt % 1 === 0 ? dt : Math.round(dt * 10) / 10);

// Whether `textOf` for (kind, bytes, contentType) resolves to pure UTF-8
// (given no caller charset override and a UTF-8 document fallback). Only pure
// UTF-8 consumers may read or write `bytes._textHandle`, preventing mixed-kind
// HTTP cache hits (e.g. a windows-1252/UTF-16 <script> or @charset stylesheet
// sharing a cached URL with a UTF-8 text/JS module) from poisoning each other.
const isUtf8Text = (kind, bytes, utf8Ok, contentType) => {
  if (kind === 'module' || kind === 'worker' || kind === 'eventsource') return true;
  const bm = bytes._rawHandle > 0 ? null : sniffBom(bytes);
  if (bm !== null) return bm === 'UTF-8';
  if (!utf8Ok) return false;
  if (kind !== 'stylesheet') return true;
  if (inHeader(contentType) === 'UTF-8') return true;
  const css = inCSS(bytes);
  return css === null || css === 'UTF-8';
};

const entryMeta = (entry) => {
  let m = entry._meta;
  if (m) return m;
  const headers = entry.headers;
  const hdrIdx = entry._hdrIdx ?? (entry._hdrIdx = headerIdx(headers));
  const ctRaw = hdrIdx['content-type'];
  let extracted, mime, charset, isJs, isBadScriptMime, utf8Ok, contentType;
  if (typeof ctRaw === 'string') {
    const mf = fastExtractMime(ctRaw);
    extracted = mf.extracted;
    mime = mf.mime;
    charset = mf.charset;
    isJs = mf.isJs;
    isBadScriptMime = mf.isBadScriptMime;
    utf8Ok = mf.utf8Ok;
    contentType = ctRaw;
  } else if (ctRaw === undefined) {
    extracted = null;
    mime = '';
    charset = '';
    isJs = false;
    isBadScriptMime = false;
    utf8Ok = true;
    contentType = '';
  } else {
    const ctVals = ctRaw.slice();
    extracted = extractMime(ctVals);
    mime = extracted?.essence ?? '';
    charset = extracted?.params.get('charset') ?? '';
    isJs = javascriptMime(mime);
    isBadScriptMime = /^(?:(?:audio|image|video)\/|text\/csv$)/.test(mime) && !mime.endsWith('+json');
    const ih = inHeader(ctVals);
    utf8Ok = ih === null || ih === 'UTF-8';
    contentType = ctVals.join(', ');
  }
  let hb = 17 + entry.statusText.length;
  const headersObj = {};
  let dupKey = false;
  for (let i = 0; i < headers.length; i++) {
    const k = headers[i][0], v = headers[i][1];
    hb += k.length + v.length + 4;
    if (k in headersObj) { dupKey = true; headersObj[k] += (lowHdr(k) === 'set-cookie' ? '\n' : ', ') + v; }
    else headersObj[k] = v;
  }
  const blen = entry.bytes.length;
  m = {
    hdrIdx,
    extracted,
    mime,
    charset,
    isJs,
    isBadScriptMime,
    utf8Ok,
    contentType,
    disposition: idxLookup(hdrIdx, 'content-disposition') ?? '',
    cacheControl: idxLookup(hdrIdx, 'cache-control') ?? '',
    varyRaw: idxLookup(hdrIdx, 'vary') ?? '',
    contentEncoding: idxLookup(hdrIdx, 'content-encoding') ?? '',
    serverTiming: idxLookup(hdrIdx, 'server-timing') ?? '',
    nosniff: isNoSniff(idxLookup(hdrIdx, 'x-content-type-options') ?? ''),
    headerBytes: hb,
    blenStr: String(blen),
    encLenStr: String(hb + blen),
    headersObj,
    dupKey,
    headersJson: null,
    headersPairsJson: null,
    urlJson: entry._urlJson ?? null,
    diskRespPrefix: null,
    rawHeadersObj: null,
    rawHeadersJson: null,
    headersText: null,
    headersTextJson: null,
    fastWireBytes: -1,
    fastProto: '',
    fastHitR: null,
    fast304Head: null,
    fast304Tail: null,
  };
  entry._meta = m;
  return m;
};

const ensureFastHitR = (entry, meta, proto, isHttps) => {
  const encLen = entry.wireBytes !== undefined ? entry.wireBytes : entry.bytes.length;
  if (meta.fastHitR !== null && meta.fastWireBytes === encLen && meta.fastProto === proto) return meta.fastHitR;
  const urlJson = meta.urlJson ?? (meta.urlJson = JSON.stringify(entry.url));
  const hpJson = meta.headersPairsJson ?? (meta.headersPairsJson = JSON.stringify(entry.headers));
  const head = meta.fast304Head ?? (meta.fast304Head =
    '{"status":200,"statusText":' + JSON.stringify(entry.statusText) +
    ',"timed":{"pass":true,"readable":true,"hops":0,"from":0,"asked":');
  const suffix = ',"protocol":' + JSON.stringify(proto) +
    ',"status":200,"mime":' + JSON.stringify(meta.mime) +
    ',"encoding":' + JSON.stringify(meta.contentEncoding) +
    ',"server":' + JSON.stringify(meta.serverTiming) +
    ',"secure":' + (isHttps ? 'true' : 'false') +
    '},"headers":' + hpJson +
    ',"url":' + urlJson +
    ',"redirected":false,"crossed":false,"cors":false,"muted":false,"cookies":[]';
  const common = ',"encoded":' + encLen + ',"decoded":' + entry.bytes.length;
  meta.fastWireBytes = encLen;
  meta.fastProto = proto;
  meta.fast304Tail = common + ',"kept":2' + suffix;
  meta.fastHitR = head + '0,"headers":0,"end":0' + common + ',"kept":1' + suffix;
  return meta.fastHitR;
};

const _perfIsDateNow = performance.now === Date.now;
const quoteUrl = u => (u.charCodeAt(0) === 34 ? u : JSON.stringify(u));
const frameOrigin = f => (f.sandbox === null && f.url === f._originUrl ? f._originVal : f.origin);
const FC_NORM = 1, FC_COOKIES = 2, FC_DEF_REF = 4, FC_PROF_WIRE = 8, FC_LOOP_WIRE = 16, FC_ABORTED = 32, FC_SETTLED = 64;

const EMPTY_VARY = Object.freeze([]);
const VARY_ORIGIN = Object.freeze([Object.freeze(['origin', ''])]);
const VARY_AE = Object.freeze([Object.freeze(['accept-encoding', ''])]);

const _refJsonCache = new Map();
let _lastRefKey = '', _lastRefJson = '';
const fastRefJson = ref => {
  if (!ref) return '';
  if (ref === _lastRefKey) return _lastRefJson;
  let s = _refJsonCache.get(ref);
  if (s === undefined) {
    if (_refJsonCache.size >= 256) _refJsonCache.clear();
    s = JSON.stringify(ref);
    _refJsonCache.set(ref, s);
  }
  _lastRefKey = ref;
  _lastRefJson = s;
  return s;
};
const fastReqJsonFor = (prof, resolvedRef, refJson) => {
  if (!resolvedRef) return prof.jsonNoRef;
  if (prof._lastReqRef === resolvedRef) return prof._lastReqJson;
  const map = prof._reqJsonMap;
  let j = map.get(resolvedRef);
  if (j === undefined) {
    if (map.size >= 256) map.clear();
    j = prof.jsonHead + ',"referer":' + (refJson || fastRefJson(resolvedRef)) + prof.jsonTail;
    map.set(resolvedRef, j);
  }
  prof._lastReqRef = resolvedRef;
  prof._lastReqJson = j;
  return j;
};
const buildFastReqHeaders = (prof, resolvedRef) => {
  if (resolvedRef === prof.ref && (resolvedRef !== '' || !prof.ref)) return prof.pairs;
  return resolvedRef ? prof.basePairs.concat([['referer', resolvedRef]], prof.secPairs) : prof.basePairs.concat(prof.secPairs);
};
const fastWireReqJson = (ctrl, rawResp, proto) => {
  if (rawResp.requestHeaders) return JSON.stringify(rawHeaderObject(rawResp.requestHeaders));
  if (proto === 'h2') return null;
  const prof = ctrl.fastProf;
  const f = ctrl._f;
  if ((f & FC_LOOP_WIRE) !== 0) {
    const ref = ctrl.resolvedRef;
    if (ctrl.revalidate === null) {
      if (!ref) return prof.wireNoRef;
      if (prof._lastWireRef === ref) return prof._lastWireJson;
      const map = prof._wireJsonMap;
      let j = map.get(ref);
      if (j === undefined) {
        if (map.size >= 256) map.clear();
        j = prof.wireHead + ',"Referer":' + ctrl.refJson + prof.wireTail;
        map.set(ref, j);
      }
      prof._lastWireRef = ref;
      prof._lastWireJson = j;
      return j;
    }
    return (ref ? (prof.wireHead + ',"Referer":' + ctrl.refJson + prof.wireSecOnly) : (prof.wireHead + prof.wireSecOnly)) +
      ctrl.revalidate._condWireMid + ',"Accept-Encoding":"gzip, deflate, br, zstd"}';
  }
  if ((f & FC_PROF_WIRE) !== 0 && prof._wireReqHeaders) {
    let baseNoClose = prof._wireReqNoClose;
    if (!baseNoClose) {
      const wj = prof._wireReqJson ?? (prof._wireReqJson = JSON.stringify(rawHeaderObject(prof._wireReqHeaders)));
      baseNoClose = prof._wireReqNoClose = wj.slice(0, -1);
    }
    return ctrl.revalidate !== null ? (baseNoClose + ctrl.revalidate._condWireJson) : (prof._wireReqJson ?? (baseNoClose + '}'));
  }
  return null;
};

const _originInfoMap = new Map();
const fastOriginInfo = origin => {
  const hit = _originInfoMap.get(origin);
  if (hit !== undefined) return hit;
  let isHttps = false;
  let off = 0;
  let info;
  if (origin.startsWith('http://')) { off = 7; }
  else if (origin.startsWith('https://')) { isHttps = true; off = 8; }
  else {
    info = { ok: false, isHttps: false, trustworthy: false, isLoopbackHttp: false, authority: '' };
    if (_originInfoMap.size >= 64) _originInfoMap.clear();
    _originInfoMap.set(origin, info);
    return info;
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
    info = { ok: false, isHttps, trustworthy: false, isLoopbackHttp: false, authority: '' };
  } else {
    const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
    const trustworthy = isHttps || isLoopback || host.endsWith('.localhost');
    info = { ok: true, isHttps, trustworthy, isLoopbackHttp: !isHttps && isLoopback, authority: hostPort };
  }
  if (_originInfoMap.size >= 64) _originInfoMap.clear();
  _originInfoMap.set(origin, info);
  return info;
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
  const fu = frame.url;
  const siteUrl = fu.charCodeAt(0) === 97 && fu.startsWith('about:') ? frame.site : fu;
  const rp = frame.referrerPolicy;
  const ua = page.userAgent, language = page.emulation.acceptLanguage, { gpc } = page;
  const d = dest || '';
  if (frame._fastLastProf !== undefined &&
      frame._fastReqOrig === origin &&
      frame._fastReqSite === siteUrl &&
      frame._fastReqRp === rp &&
      frame._fastReqUa === ua && frame._fastReqLanguage === language && frame._fastReqGpc === gpc &&
      frame._fastLastKind === kind &&
      frame._fastLastMode === mode &&
      frame._fastLastDest === d) {
    return frame._fastLastProf;
  }
  let cache = frame._fastReqCache;
  if (!cache || frame._fastReqSite !== siteUrl || frame._fastReqRp !== rp || frame._fastReqUa !== ua || frame._fastReqLanguage !== language || frame._fastReqGpc !== gpc || frame._fastReqOrig !== origin) {
    let ref = null;
    if (siteUrl && (siteUrl.startsWith('http://') || siteUrl.startsWith('https://'))) {
      ref = refererFor(rp, siteUrl, { origin, protocol: oInfo.isHttps ? 'https:' : 'http:' });
    }
    cache = new Map();
    frame._fastReqCache = cache;
    frame._fastReqSite = siteUrl;
    frame._fastReqRp = rp;
    frame._fastReqUa = ua;
    frame._fastReqLanguage = language;
    frame._fastReqGpc = gpc;
    frame._fastReqOrig = origin;
    frame._fastReqRef = ref;
  }
  const key = kind + '|' + mode + '|' + d;
  let prof = cache.get(key);
  if (prof === undefined) {
    const acceptVal = ACCEPT[kind] ?? '*/*';
    const ref = frame._fastReqRef;
    const basePairs = [
      ['accept', acceptVal],
      ['accept-language', language],
      ['user-agent', ua],
    ];
    const baseOut = [
      ['Accept', acceptVal],
      ['Accept-Language', language],
      ['User-Agent', ua],
    ];
    const secPairs = [];
    const secOut = [];
    let jsonTail = '}';
    let wireSecOnly = '';
    if (oInfo.trustworthy) {
      const script = kind === 'fetch' || kind === 'xhr' || kind === 'eventsource' || kind === 'module' ||
        ((kind === 'script' || kind === 'media' || kind === 'image' || kind === 'font' || kind === 'stylesheet') && mode === 'cors');
      const sfd = destinationOf(kind, dest) || 'empty', sfm = fetchModeOf(kind, dest, mode, script);
      secPairs.push(['sec-fetch-dest', sfd], ['sec-fetch-mode', sfm], ['sec-fetch-site', 'same-origin']);
      secOut.push(['Sec-Fetch-Dest', sfd], ['Sec-Fetch-Mode', sfm], ['Sec-Fetch-Site', 'same-origin']);
      const sfdJ = JSON.stringify(sfd), sfmJ = JSON.stringify(sfm);
      jsonTail = ',"sec-fetch-dest":' + sfdJ + ',"sec-fetch-mode":' + sfmJ + ',"sec-fetch-site":"same-origin"}';
      wireSecOnly = ',"Sec-Fetch-Dest":' + sfdJ + ',"Sec-Fetch-Mode":' + sfmJ + ',"Sec-Fetch-Site":"same-origin"';
    }
    if (gpc) {
      secPairs.unshift(['sec-gpc', '1']);
      secOut.unshift(['Sec-GPC', '1']);
      jsonTail = ',"sec-gpc":"1"' + jsonTail;
      wireSecOnly = ',"Sec-GPC":"1"' + wireSecOnly;
    }
    const acceptJ = JSON.stringify(acceptVal), uaJ = JSON.stringify(ua), languageJ = JSON.stringify(language);
    const jsonHead = '{"accept":' + acceptJ + ',"accept-language":' + languageJ + ',"user-agent":' + uaJ;
    const pairs = ref ? basePairs.concat([['referer', ref]], secPairs) : basePairs.concat(secPairs);
    const outbound = ref ? baseOut.concat([['Referer', ref]], secOut) : baseOut.concat(secOut);
    const outJson = JSON.stringify(outbound);
    Object.defineProperty(outbound, '_json', { value: outJson });
    const outBaseHead = JSON.stringify(baseOut).slice(0, -1);
    const outSecTail = secOut.length ? (',' + JSON.stringify(secOut).slice(1)) : ']';
    const outSecNoClose = outSecTail.slice(0, -1);
    const json = ref ? (jsonHead + ',"referer":' + JSON.stringify(ref) + jsonTail) : (jsonHead + jsonTail);
    const _hdrIdx = headerIdx(pairs);
    let wireHead = '', wireTail = '', wireTailNoClose = '', wireNoRef = '';
    if (oInfo.isLoopbackHttp) {
      wireHead = '{"Host":' + JSON.stringify(oInfo.authority) + ',"Accept":' + acceptJ + ',"Accept-Language":' + languageJ + ',"User-Agent":' + uaJ;
      wireTail = wireSecOnly + ',"Accept-Encoding":"gzip, deflate, br, zstd"}';
      wireTailNoClose = wireTail.slice(0, -1);
      wireNoRef = wireHead + wireTail;
    }
    prof = {
      basePairs, baseOut, secPairs, secOut, jsonHead, jsonTail, jsonNoRef: jsonHead + jsonTail, pairs, outbound,
      json, jsonNoClose: json.slice(0, -1), outJson, outJsonNoClose: outJson.slice(0, -1),
      outBaseHead, outSecTail, outSecNoClose,
      wireHead, wireSecOnly, wireTail, wireTailNoClose, wireNoRef,
      _reqJsonMap: new Map(), _wireJsonMap: new Map(),
      _lastReqRef: null, _lastReqJson: null, _lastWireRef: null, _lastWireJson: null,
      _hdrIdx, _wireReqHeaders: null, _wireReqJson: null, _wireReqNoClose: null,
      ref: ref || '', hasSiteRef: !!(siteUrl && (siteUrl.startsWith('http://') || siteUrl.startsWith('https://'))),
    };
    cache.set(key, prof);
  }
  frame._fastLastProf = prof;
  frame._fastLastKind = kind;
  frame._fastLastMode = mode;
  frame._fastLastDest = d;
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
  const isBin = kind === 'font' || (kind === 'module' && (dest === undefined || dest === 'script') && meta.mime === 'application/wasm');
  let bodyHandle = 0;
  let bodyText = '';
  if (bytes.length >= 256 && typeof Process !== 'undefined' && Process.cacheBody) {
    if (isBin) {
      let h = bytes._binHandle;
      if (h === undefined) {
        h = (bytes._rawHandle > 0 && Process.cacheBodyFromRaw
          ? Process.cacheBodyFromRaw(bytes._rawHandle)
          : Process.cacheBody(bytes.bytes, true)) || -1;
        bytes._binHandle = h;
      }
      if (h <= 0) return null;
      bodyHandle = h;
    } else {
      if (!isUtf8Text(kind, bytes, meta.utf8Ok, meta.contentType)) return null;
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
    out._recache = () => {
      const nh = (bytes._rawHandle > 0 && Process.cacheBodyFromRaw
        ? Process.cacheBodyFromRaw(bytes._rawHandle)
        : Process.cacheBody(bytes.bytes, true)) || -1;
      bytes._binHandle = nh;
      return nh;
    };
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
let _lastFilled = null;
const filledHeap = new Set();
let filledHeapBytes = 0;
let _lastFilledHeap = null;
// Answers that are never fresh and can't be checked with the server, oldest
// first, and their caches. Only force-cache and only-if-cached read them.
const unchecked = new Map();
let uncheckedBytes = 0;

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
  _heapBytes = 0;
  _count = 0;
  pending = new Map(); // key -> PendingLoad for cold subresource coalescing

  _resize(n, hn = 0) {
    this._bytes += n;
    filledBytes += n;
    if (n > 0) {
      if (_lastFilled !== this) { filled.delete(this); filled.add(this); _lastFilled = this; }
    } else if (this._bytes === 0) {
      filled.delete(this);
      if (_lastFilled === this) _lastFilled = null;
    }
    if (hn !== 0) {
      this._heapBytes += hn;
      filledHeapBytes += hn;
      if (hn > 0) {
        if (_lastFilledHeap !== this) { filledHeap.delete(this); filledHeap.add(this); _lastFilledHeap = this; }
      } else if (this._heapBytes === 0) {
        filledHeap.delete(this);
        if (_lastFilledHeap === this) _lastFilledHeap = null;
      }
    }
  }
  _touch(url, list) {
    if (this._count > (CACHE_MAX_ENTRIES >> 1) || filledBytes > ((CACHE_MAX_BYTES * 3) >> 2) || filledHeapBytes > ((CACHE_MAX_HEAP_BYTES * 3) >> 2)) {
      if (this._entries.size > 1) {
        this._entries.delete(url);
        this._entries.set(url, list);
      }
      if (_lastFilled !== this && filled.size > 1) {
        filled.delete(this);
        filled.add(this);
        _lastFilled = this;
      }
      if (this._heapBytes > 0 && _lastFilledHeap !== this && filledHeap.size > 1) {
        filledHeap.delete(this);
        filledHeap.add(this);
        _lastFilledHeap = this;
      }
    }
  }
  _forget(e) {
    e.bytes.releaseRaw?.();
    this._resize(-e.bytes.length, -e.heapBytes);
    this._count--;
    if (unchecked.delete(e)) uncheckedBytes -= e.bytes.length;
  }
  _limitUnchecked(e) {
    const canCheck = e.status !== 206 && (e.etag || e.lastModified), life = e.noCache ? null : e._lifetime;
    if (canCheck || life !== null && e.age < life + (e.swr ?? 0)) return;
    unchecked.set(e, this);
    uncheckedBytes += e.bytes.length;
    // The last one stays, whatever its size.
    while (uncheckedBytes > CACHE_MAX_UNCHECKED && unchecked.size > 1) {
      const [old, cache] = unchecked.entries().next().value;
      // A page can still wait for it. This reads one that the native host has outside.
      void old.bytes.bytes;
      const list = cache._entries.get(old.url);
      const at = list ? list.indexOf(old) : -1;
      if (at >= 0) {
        cache._forget(old);
        list.splice(at, 1);
        if (!list.length) cache._dropUrl(old.url);
      } else if (unchecked.delete(old)) {
        uncheckedBytes -= old.bytes.length;
      }
    }
  }
  _dropOldest() { this._dropUrl(this._entries.keys().next().value); }
  _dropOldestHeap() {
    for (const [k, list] of this._entries) {
      for (let i = 0; i < list.length; i++) {
        if (list[i].heapBytes > 0) { this._dropUrl(k); return; }
      }
    }
    this._dropOldest();
  }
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
      const life = entry._lifetime;
      if (life === null) return null;
      const dt = now - entry.storedAt;
      const elapsed = (dt > 0 ? dt / 1000 : 0) + entry.age;
      if (elapsed < life) {
        this._touch(url, list);
        return entry;
      }
      return null;
    }
    return null;
  }
  lookupFastEntry(url, cred, prof, resolvedRef, defaultRef) {
    const exact = this._entries.get(url);
    if (exact) {
      let rIdx = null;
      for (let i = exact.length - 1; i >= 0; i--) {
        const entry = exact[i];
        if (entry.cred !== cred) continue;
        if (!entry.simpleVary) {
          const vary = entry.vary;
          const vlen = vary.length;
          if (vlen > 0) {
            if (rIdx === null) rIdx = defaultRef ? prof._hdrIdx : headerIdx(buildFastReqHeaders(prof, resolvedRef));
            let ok = true;
            for (let j = 0; j < vlen; j++) {
              const rv = rIdx ? rIdx[vary[j][0]] : undefined;
              const val = rv === undefined ? '' : (typeof rv === 'string' ? rv : rv.join(', '));
              if (val !== vary[j][1]) { ok = false; break; }
            }
            if (!ok) continue;
          }
        }
        this._touch(url, exact);
        return entry;
      }
    }
    if (this._byBase.size > 0) {
      const rh = buildFastReqHeaders(prof, resolvedRef);
      return this._lookupNvs(url, rh, cred, defaultRef ? prof._hdrIdx : null);
    }
    return null;
  }
  _lookupNvs(url, reqHeaders, cred, reqIdx) {
    const candidates = this._byBase.get(nvsBase(url));
    if (!candidates) return null;
    let rIdx = reqIdx;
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
        const vlen = vary.length;
        if (vlen > 0) {
          if (rIdx === null && reqHeaders && reqHeaders.length > 0) rIdx = headerIdx(reqHeaders);
          for (let j = 0; j < vlen; j++) {
            const rv = rIdx ? rIdx[vary[j][0]] : undefined;
            const val = rv === undefined ? '' : (typeof rv === 'string' ? rv : rv.join(', '));
            if (val !== vary[j][1]) { ok = false; break; }
          }
        }
        if (ok) {
          this._touch(u, list);
          return entry;
        }
      }
    }
    return null;
  }
  lookup(url, reqHeaders, cred = true, reqIdx = null) {
    const exact = this._entries.get(url);
    if (exact) {
      let rIdx = reqIdx;
      for (let i = exact.length - 1; i >= 0; i--) {
        const entry = exact[i];
        if (entry.cred !== cred) continue;
        let ok = true;
        const vary = entry.vary;
        const vlen = vary.length;
        if (vlen > 0) {
          if (rIdx === null && reqHeaders.length > 0) rIdx = headerIdx(reqHeaders);
          for (let j = 0; j < vlen; j++) {
            const rv = rIdx ? rIdx[vary[j][0]] : undefined;
            const val = rv === undefined ? '' : (typeof rv === 'string' ? rv : rv.join(', '));
            if (val !== vary[j][1]) { ok = false; break; }
          }
        }
        if (ok) {
          this._touch(url, exact);
          return entry;
        }
      }
    }
    if (this._byBase.size > 0) return this._lookupNvs(url, reqHeaders, cred, reqIdx);
    return null;
  }
  elapsed(entry, now = Date.now()) {
    const dt = now - entry.storedAt;
    return (dt > 0 ? dt / 1000 : 0) + entry.age;
  }
  lifetime(entry) {
    return entry._lifetime;
  }
  isFresh(entry, reqCC = null, now = Date.now()) {
    if (entry.noCache) return false;
    const life = entry._lifetime;
    if (life === null) return false;
    const dt = now - entry.storedAt;
    const elapsed = (dt > 0 ? dt / 1000 : 0) + entry.age;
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
    const life = entry._lifetime;
    if (life === null) return false;
    const dt = now - entry.storedAt;
    return (dt > 0 ? dt / 1000 : 0) + entry.age < life + entry.swr;
  }
  storeFast200(url, statusText, resHeaders, resolvedRef, prof, bytes, cred, protocol, ccRaw, varyRaw, expiresRaw, dateRaw, ageRaw, etag, lastModified, pragmaRaw, nvsRaw, now, urlJson, wireBytes, mime, charset, eFlags, ct, ce, serverTiming, headerBytes) {
    if (bytes.length > CACHE_MAX_ITEM) return null;
    const cc = ccRaw ? parseCC(ccRaw) : _ccEmpty;
    if (cc._noStore) { this._dropUrl(url); return null; }
    let vary, simpleVary, sig;
    if (!varyRaw) {
      vary = EMPTY_VARY;
      simpleVary = true;
      sig = cred ? '1' : '0';
    } else if (varyRaw === 'Origin' || varyRaw === 'origin') {
      vary = VARY_ORIGIN;
      simpleVary = true;
      sig = cred ? '1\0origin\0' : '0\0origin\0';
    } else if (varyRaw === 'Accept-Encoding' || varyRaw === 'accept-encoding') {
      vary = VARY_AE;
      simpleVary = true;
      sig = cred ? '1\0accept-encoding\0' : '0\0accept-encoding\0';
    } else {
      vary = [];
      simpleVary = true;
      let reqHdrs = null;
      const parts = varyRaw.split(',');
      for (let i = 0; i < parts.length; i++) {
        const name = parts[i].trim().toLowerCase();
        if (!name) continue;
        if (name === '*') { this._dropUrl(url); return null; }
        let value = '';
        if (name !== 'origin' && name !== 'accept-encoding' && name !== 'cookie' && name !== 'authorization' && name !== 'range') {
          if (reqHdrs === null) reqHdrs = buildFastReqHeaders(prof, resolvedRef);
          value = headerLookup(reqHdrs, name) ?? '';
          simpleVary = false;
        }
        vary.push([name, value]);
      }
      sig = vary.length === 0 ? (cred ? '1' : '0') : vary.length === 1 ? ((cred ? '1\0' : '0\0') + vary[0][0] + '\0' + vary[0][1]) : JSON.stringify([cred, vary]);
    }
    const maxAge = cc._maxAge;
    const dateMs = dateRaw ? fastDateParse(dateRaw) : NaN;
    const refMs = Number.isFinite(dateMs) ? dateMs : now;
    let expiresLifetime = null;
    if (expiresRaw !== null) {
      const expMs = fastDateParse(expiresRaw);
      expiresLifetime = Number.isFinite(expMs) ? (expMs - refMs) / 1000 : 0;
    }
    let age = (now - refMs) / 1000;
    if (age < 0) age = 0;
    if (ageRaw !== null) {
      const at = ageRaw.trim();
      if (/^\d+$/.test(at)) {
        const av = Number(at);
        if (av > age) age = av;
      }
    }
    const noCache = cc._noCache || (!ccRaw && pragmaRaw !== null && pragmaRaw.toLowerCase().includes('no-cache'));
    let heuristicLifetime = null;
    if (maxAge === null && expiresLifetime === null && !noCache && lastModified !== null) {
      const lmMs = fastDateParse(lastModified);
      if (Number.isFinite(lmMs) && lmMs < refMs) heuristicLifetime = ((refMs - lmMs) / 1000) * 0.1;
    }
    const swr = cc._swr;
    const nvs = nvsRaw !== null ? parseNvs(nvsRaw) : null;
    const heapBytes = bytes._rawHandle > 0 ? 0 : bytes.length;
    const _lifetime = maxAge !== null ? maxAge : (expiresLifetime !== null ? expiresLifetime : heuristicLifetime);
    const entry = {
      url, status: 200, statusText, protocol, headers: resHeaders, bytes, heapBytes,
      storedAt: now, age, maxAge, expiresLifetime, heuristicLifetime, _lifetime, swr, noCache,
      mustRevalidate: cc._mustRevalidate, etag, lastModified, vary, simpleVary, cred, nvs, contentRange: null, sig,
      wireBytes, _mime: mime, _charset: charset, _flags: eFlags, _ct: ct, _ce: ce, _serverTiming: serverTiming, _headerBytes: headerBytes,
      _hdrIdx: null, _meta: null, _ck: null, _urlJson: urlJson,
      _condReqSuffix: undefined, _condOutSuffix: undefined, _condWireJson: undefined, _condWireMid: undefined,
    };
    // Transfer _initialRaw pin ownership directly to cache (avoids retainRaw + dropInitialRaw bridge calls!).
    if (bytes._initialRaw) bytes._initialRaw = false;
    else if (bytes._rawHandle > 0) bytes.retainRaw();
    const existing = this._entries.get(url);
    const list = existing ?? [];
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
    this._resize(bytes.length, heapBytes);
    this._count++;
    this._limitUnchecked(entry);
    while (this._count > CACHE_MAX_ENTRIES) this._dropOldest();
    while (filledBytes > CACHE_MAX_BYTES) filled.values().next().value._dropOldest();
    while (filledHeapBytes > CACHE_MAX_HEAP_BYTES) filledHeap.values().next().value._dropOldestHeap();
    return entry;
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
    const heapBytes = bytes._rawHandle > 0 ? 0 : bytes.length;
    const _lifetime = maxAge !== null ? maxAge : (expiresLifetime !== null ? expiresLifetime : heuristicLifetime);
    const entry = {
      url, status, statusText, protocol, headers: cleanHeaders, bytes, heapBytes,
      storedAt: now, age, maxAge, expiresLifetime, heuristicLifetime, _lifetime, swr, noCache,
      mustRevalidate: cc._mustRevalidate, etag, lastModified, vary, simpleVary, cred, nvs, contentRange, sig,
      wireBytes: undefined, _mime: undefined, _charset: '', _flags: 0, _ct: '', _ce: '', _serverTiming: '', _headerBytes: 0,
      _hdrIdx: trustedFast ? rIdx : null, _meta: null, _ck: null, _urlJson: null,
      _condReqSuffix: undefined, _condOutSuffix: undefined, _condWireJson: undefined, _condWireMid: undefined,
    };
    const existing = this._entries.get(url);
    const list = existing ?? [];
    // Retain before releasing any replaced variant in case bytes is reused (e.g. 304 merge).
    bytes.retainRaw?.();
    if (bytes._rawHandle > 0 && bytes._bytes !== null) bytes._bytes = null;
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
    this._resize(bytes.length, heapBytes);
    this._count++;
    this._limitUnchecked(entry);
    while (this._count > CACHE_MAX_ENTRIES) this._dropOldest();
    while (filledBytes > CACHE_MAX_BYTES) filled.values().next().value._dropOldest();
    while (filledHeapBytes > CACHE_MAX_HEAP_BYTES) filledHeap.values().next().value._dropOldestHeap();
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
const orbAllowsSniffedBody = (bytes, contentType, hint, whole = true) => {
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
  if (!trimmed) return whole; // an empty script, unless data follows
  if (/^<(?:!doctype|html|head|script|iframe|h1|div|font|table|a|style|title|b|body|br|p|!--|\?xml)\b/i.test(trimmed)) return false;
  try { JSON.parse(trimmed); return false; } catch {}
  try { new Function(text); return true; } catch {
    // Keep incomplete markup and structured data blocked as well.
    return /^[<{\[]/.test(trimmed) ? false : null;
  }
};

const DIRECT_PENDING = {};
const _fastCtrlPool = [];

class FastControl {
  constructor(net, id, frame, data, streams, engine, base, navigation, kind, url) {
    this.net = net;
    this.id = id;
    this.loaderId = undefined;
    this.frame = frame;
    this.data = data;
    this.streams = streams;
    this.engine = engine;
    this.base = base;
    this.navigation = navigation;
    this.kind = kind;
    this.url = url;
    this.type = '';
    this.urlJson = '';
    this.dest = undefined;
    this.origin = '';
    this.oInfo = null;
    this.httpCache = null;
    this.fastProf = null;
    this.resolvedRef = null;
    this.refJson = '';
    this.reqHeaders = null;
    this.request = null;
    this.outbound = null;
    this.revalidate = null;
    this.pending = null;
    this.key = null;
    this.waiting = null;
    this.resolve = null;
    this.shared = null;
    this.coalesceSlot = null;
    this.startedMs = 0;
    this.asked = 0;
    this.critical = false;
    this.quiet = false;
    this.keepalive = false;
    this.reqId = -1;
    this.ac = null;
    this._f = 0;
  }
  reset(net, id, frame, data, streams, engine, base, navigation, kind, url) {
    this.net = net;
    this.id = id;
    this.loaderId = undefined;
    this.frame = frame;
    this.data = data;
    this.streams = streams;
    this.engine = engine;
    this.base = base;
    this.navigation = navigation;
    this.kind = kind;
    this.url = url;
    this.request = null;
    this.outbound = null;
    this.pending = null;
    this.key = null;
    this.shared = null;
    this.coalesceSlot = null;
    this.quiet = false;
    this.reqId = -1;
    this._f = 0;
    return this;
  }
  get promise() {
    return this.waiting ??= new Promise(resolve => { this.resolve = resolve; });
  }
  done() {
    const p = this.pending;
    if (p !== null) {
      if (p.get(this.key) === this) p.delete(this.key);
      this.pending = null;
      const r = this.resolve;
      if (r !== null) { this.resolve = null; r(); }
    }
  }
  abort() {
    if ((this._f & FC_ABORTED) !== 0) return;
    this._f |= FC_ABORTED;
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
      if ((this._f & FC_ABORTED) !== 0) this.ac.abort();
    }
    return this.ac;
  }
  onFast200Whole(rawResp) { return this.net._onFast200Whole(this, rawResp); }
  onFast304(rawResp) { return this.net._onFast304(this, rawResp); }
  onResp(r) { this.net._onFastResp(this, r, this.startedMs); }
  onErr(e) { this.net._onFastErr(this, e); }
}

// What a stop says of the answer to a request.
const answerOf = ({ status, statusText, headers }) => ({ responseStatusCode: status, responseStatusText: statusText, responseHeaders: headers.map(([name, value]) => ({ name, value })) });
const failureOf = reason => reason === 'Aborted' ? 'net::ERR_ABORTED' : 'net::ERR_' + reason.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase();
const headersOf = r => r.wire.rawResponseHeaders ?? [...[...r.headers].filter(([k]) => k.toLowerCase() !== 'set-cookie'), ...r.headers.getSetCookie().map(c => ['set-cookie', c])];
const topSite = (page, frame) => frame.storageSite ?? page.context.storageSite(page);
export class PageNetwork {
  _page;
  _ctx;
  _browser;
  _idPrefix;
  _nextId = 0;
  _bodies = new Map();
  _singleBody = null;
  _hasBodies = false;
  _paused = new Map();
  _inflight = new Map();
  _criticalCount = 0;
  bypass = new Set();
  _intercepts = new Map();
  _hasIntercepts = false;
  // Sessions that hear all there is to a request, see CDP.md.
  _detailing = new Set();
  get detailed() { return this._detailing.size > 0; }
  _extraHeaders = {};
  _extraKeys = [];
  get extraHeaders() { return this._extraHeaders; }
  set extraHeaders(v) { this._extraHeaders = v || {}; this._extraKeys = Object.keys(this._extraHeaders); }
  blocked = [];
  offline = false;
  cacheDisabled = false;
  get critical() { return this._criticalCount > 0; }

  constructor(page) { this._page = page; this._ctx = page.context; this._browser = page.browser; this._idPrefix = ''; }
  // Whether the emulated conditions keep requests from a URL.
  unreachable(url) { return this.offline || isBadPort(url) || this.blocked.some(p => globToRegExp('*' + p + '*').test(url)); }

  // Does the frame's document have requests under way?
  busy(frame) {
    if (frame._activeFetches !== undefined) return frame._activeFetches > 0;
    if (this._inflight.size === 0) return false;
    for (const r of this._inflight.values()) if (r.frame === frame && !r.quiet) return true;
    return false;
  }
  _addInflight(id, entry) {
    const prev = this._inflight.get(id);
    if (prev !== undefined) {
      if (prev.critical) this._criticalCount--;
      if (!prev.quiet && prev.frame._activeFetches !== undefined) prev.frame._activeFetches--;
    }
    this._inflight.set(id, entry);
    if (entry.critical) this._criticalCount++;
    if (!entry.quiet && entry.frame._activeFetches !== undefined) entry.frame._activeFetches++;
  }
  _delInflight(id) {
    const entry = this._inflight.get(id);
    if (entry !== undefined) {
      this._inflight.delete(id);
      if (entry.critical) this._criticalCount--;
      if (!entry.quiet && entry.frame._activeFetches !== undefined) entry.frame._activeFetches--;
    }
  }
  rememberBody(id, bytes, mime) {
    if (this._hasBodies) this._remember(id, bytes, mime);
  }
  // Abandons every request of the frame's document.
  cancelDocument(frame, id) {
    const current = this._inflight.get(id);
    if (current?.frame === frame) (current.control ?? current).abort();
  }
  cancel(frame, except) {
    for (const [id,r] of this._inflight) if (r.frame === frame && id !== except && !r.keepalive) (r.control ?? r).abort();
  }

  _finishLoad(prep, id, frame) {
    prep?.coalesceSlot?.done();
    this._delInflight(id);
    frame.networkChanged();
  }
  // Loads a URL for a frame. Resolves to {error} or {status, statusText, headers, url, bytes, type}.
  load(frame, options) {
    const { kind, url, method = 'GET', headers = [], body, stream, integrity, referer, required, policy,
      freshFont, sourceSite, bodySourceNull, asker, cache = 'default', bypassWorkers, requestId,
      control = new AbortController(), keepalive, loaderId, mode = kind === 'stylesheet' ? 'no-cors' : 'cors',
      dest, credentials = 'same-origin', referrer } = options;
    const page = this._page;
    const id = requestId ?? ((this._idPrefix || (this._idPrefix = page.id + '.')) + (++this._nextId));
    const critical = kind === 'document' || kind === 'stylesheet' || kind === 'image' || kind === 'script' || kind === 'module' || kind === 'font';
    this._addInflight(id, { control, frame, critical, quiet: kind === 'eventsource', keepalive: !!keepalive });
    const type = TYPES[kind] ?? 'Other';
    const startedMs = performance.now();
    let prep;
    try {
      if (!frame.serviceWorker && !bypassWorkers && method === 'GET' && !body && headers.length === 0 &&
          !stream && !integrity && !referer && !required && !policy && !freshFont && !sourceSite &&
          !bodySourceNull && asker === undefined && cache === 'default' &&
          !options.workerObj && !options.navInitiator && options.upgradeInsecure === undefined &&
          options.prohibitsMixed === undefined && !options.imageset &&
          !(frame.upgradeInsecureRequests && url.startsWith('http:'))) {
        prep = this._tryFastPrep(page, frame, id, loaderId, type, url, kind, mode, dest, credentials, referrer, startedMs);
      }
      if (prep) {
        prep.asked = roundTenth(performance.now() - startedMs);
        return transportFetch(url, {
          contextId: page.context.id, fresh: false, bodySourceNull: false,
          method: 'GET', headers: prep.outbound, signal: control.signal, urlJson: prep.urlJson,
        }).then(
          r => {
            const done = this._tryFastComplete(page, frame, prep, r, control, false);
            if (done) {
              if (typeof done.then === 'function') {
                return done.then(
                  v => { this._finishLoad(prep, id, frame); return v; },
                  e => { this._finishLoad(prep, id, frame); throw e; }
                );
              }
              this._finishLoad(prep, id, frame);
              return done;
            }
            // The general path resumes with these exact headers and unread body.
            // Interception, authentication and revalidation may change headers.
            this._prepareFastFallback(prep, r);
            const resumed = { prep, r, coalesceSlot: prep.coalesceSlot };
            prep.coalesceSlot = null;
            return this._loadSlow(frame, id, type, startedMs, control, resumed, options).then(
              v => { this._finishLoad(prep, id, frame); return v; },
              e => { this._finishLoad(prep, id, frame); throw e; }
            );
          },
          e => {
            const fail = this._emitLoadFail(page, url, id, type, false, control.signal.aborted ? 'net::ERR_ABORTED' : errorText(e, true));
            this._finishLoad(prep, id, frame);
            return fail;
          }
        );
      }
      return this._loadSlow(frame, id, type, startedMs, control, undefined, options).then(
        v => { this._finishLoad(prep, id, frame); return v; },
        e => { this._finishLoad(prep, id, frame); throw e; }
      );
    } catch (e) {
      this._finishLoad(prep, id, frame);
      return Promise.reject(e);
    }
  }
  async _loadSlow(frame, id, type, startedMs, control, fastResumed, { kind, url, navigation, method = 'GET', headers = [], body = null, redirect = 'follow', upload = false, charset: hint, credentials = 'same-origin', mode = kind === 'stylesheet' ? 'no-cors' : 'cors', cache = 'default', integrity = '', referer, referrer, policy, loaderId, part, progress, stream = false, bypassWorkers = false, sourceSite, keepalive = false, bodySourceNull = false, freshFont = false, dest, hops, follow, required, asker, initiator, worker, workerObj = null, navInitiator = null, creator = false, imageset = false, upgradeInsecure, prohibitsMixed: prohibitsMixedArg, gpc = this._page.gpc }) {
    const page = this._page;
    const started = startedMs / 1000;
    const quietSW = !!(frame.serviceWorker || bypassWorkers), detailed = this.detailed && !quietSW;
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
      const hostUpgrades = kind === 'document'
        ? (!frame.main && !!(navInitiator?.upgradeInsecureRequests || frame.parent?.upgradeInsecureRequests))
        : (workerObj ? !!(creator ? workerObj.outsideUpgradeInsecure : workerObj.upgradeInsecureRequests) : !!frame.upgradeInsecureRequests);
      const upgrades = hostUpgrades || !!upgradeInsecure;
      const navUpgradeSet = kind === 'document' && frame.main ? navInitiator?.upgradeNavigations ?? null : null;
      const prohibitsMixed = prohibitsMixedArg ?? (kind === 'document' ? (!frame.main && prohibitsMixedContent(frame.parent)) : prohibitsMixedContent(frame, workerObj));
      // Mixed Content Level 2 §3.2: autoupgrade only audio, video, and non-imageset images.
      const mixedUpgradeable = kind === 'media' || (kind === 'image' && !imageset && dest !== 'object' && dest !== 'embed' && initiator !== 'object' && initiator !== 'embed');
      const maybeUpgrade = u => {
        if (u.protocol !== 'http:' || isTrustworthy(u)) return false;
        if (upgrades || (navUpgradeSet !== null && navUpgradeSet.has(u.hostname)) || (prohibitsMixed && mixedUpgradeable)) {
          u.protocol = 'https:';
          if (u.port === '80') u.port = '';
          return true;
        }
        return false;
      };
      let hop = url, redirected = null, redirectHasExtraInfo = false, crossed = false, droppedBody = false, prevInterceptionId = null;
      const firstFrom = kind === 'document' ? frame.navigationSource : (sourceSite || frame.site);
      let fetchSite = kind === 'document' && (!firstFrom || !(firstFrom.startsWith('http:') || firstFrom.startsWith('https:'))) ? 'none' : 'same-origin';
      for (let n = 0; n <= MAX_REDIRECTS; n++) {
        const target = new URL(hop);
        if (maybeUpgrade(target)) {
          hop = target.href;
          if (n === 0) timed.url = hop;
        }
        if (isBadPortObj(target)) return fail('net::ERR_UNSAFE_PORT');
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
        const cookie = !cookies || page.context.cookies.empty ? '' : page.context.cookies.header(target.href, from && (from.startsWith('http:') || from.startsWith('https:')) ? from : null, kind === 'document' && frame.main && SAFE.test(method), () => kind === 'document' && frame.main ? partitionOf(target.href) : topSite(page, frame));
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
          fastRefStr = fastResumed.prep.resolvedRef || '';
          if (script) referrer = fastRefStr;
          request = fastResumed.prep.request;
          fastReqJson = fastResumed.prep.fastReqJson || null;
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
          h = new Headers({ accept: ACCEPT[kind] ?? '*/*', 'accept-language': page.emulation.acceptLanguage, 'user-agent': page.userAgent });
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
            if (r && !extraKeys.some(k => k.toLowerCase() === 'referer')) h.set('referer', r);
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
            h.set('sec-fetch-dest', kind === 'document' ? (frame.main ? 'document' : 'iframe') : destinationOf(kind, dest) || 'empty');
            h.set('sec-fetch-mode', kind === 'document' ? 'navigate' : fetchModeOf(kind, dest, mode, script));
            h.set('sec-fetch-site', fetchSite);
          }
          if (given && !h.has('authorization')) h.set('authorization', given);
          else if (h.has('authorization')) given = null;
          if (cookie) h.set('cookie', cookie);
          if (required) h.set('sec-required-csp', required);
          if (gpc && isHttp) h.set('sec-gpc', '1');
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
              !store || this.offline || this.cacheDisabled || this._hasIntercepts ||
              (h && (h.has('range') || h.has('cache-control') || h.has('pragma'))))
            return {error:'net::ERR_CACHE_MISS'};
          fontHit = store.lookup(bare, request.headers, cookies);
          if (!fontHit || fontHit.status !== 200 || !store.isFresh(fontHit))
            return {error:'net::ERR_CACHE_MISS'};
        }
        // What keeps a request from being sent at all.
        const kept = this.offline && target.protocol !== 'data:' ? ['net::ERR_INTERNET_DISCONNECTED']
          : target.protocol === 'http:' && !isTrustworthy(target) && prohibitsMixed ? ['', 'mixed-content']
          : isHttp && page.browser.blockRequest?.(hop,type) || this.blocked.length > 0 && this.blocked.some(p => globToRegExp('*' + p + '*').test(hop)) ? ['net::ERR_BLOCKED_BY_CLIENT'] : null;
        // An event stream's headers are the browser's own.
        const unsafeOf = () => kind === 'eventsource' ? [] : unsafeHeaders(request.headers.filter(([k]) => headers.some(([x]) => x.toLowerCase() === k.toLowerCase())));
        // Asks another site whether it takes a request from this one, unless
        // it said so not long ago. Gives how the load ends if it doesn't.
        const askFirst = async () => {
          const unsafe = unsafeOf(), plain = /^(GET|HEAD|POST)$/.test(request.method), open = credentials !== 'include', key = `${!open} ${sent} ${bare}`;
          // Upload events tell a page about the other site, so it is asked first.
          const known = (plain && !upload || isAllowed(key, 'method', request.method) || (open && isAllowed(key, 'method', '*'))) && unsafe.every(k => isAllowed(key, 'header', k) || (open && k !== 'authorization' && isAllowed(key, 'header', '*')));
          if (known && (!redirected || plain)) { pass = key; return null; }
          const preflightUrl = request.url === hop ? bare : request.url;
          const preflightTarget = new URL(preflightUrl);
          const preflightHeaders = Object.entries({
            accept: '*/*', origin: sent, 'access-control-request-method': request.method,
            ...(unsafe.length ? { 'access-control-request-headers': unsafe.join(',') } : {}),
            ...(h.has('referer') ? { referer: h.get('referer') } : {}),
            ...(isTrustworthy(preflightTarget) ? {
              'sec-fetch-dest': 'empty', 'sec-fetch-mode': 'cors',
              'sec-fetch-site': !origin || origin === 'null' ? 'cross-site' : preflightTarget.origin === origin ? 'same-origin' : sameSiteOrigin(origin, preflightTarget) ? 'same-site' : 'cross-site',
            } : {}),
            ...(gpc ? { 'sec-gpc': '1' } : {}),
            'user-agent': page.userAgent,
          });
          let ok;
          try {
            ok = await (detailed ? this._preflight(frame, id, preflightUrl, preflightHeaders, control.signal, worker)
              : transportFetch(preflightUrl, { contextId: page.context.id, method: 'OPTIONS', headers: preflightHeaders, signal: control.signal }));
            await ok.body?.cancel();
          } catch (e) { return () => failed(e, true); }
          const say = k => transportHeader(ok, 'access-control-' + k) ?? '';
          const methods = tokens(say('allow-methods')), names = tokens(say('allow-headers'))?.map(x => x.toLowerCase());
          const anyway = l => open && l.includes('*');
          const why = !ok.ok ? 'It does not have HTTP ok status.' : say('allow-origin') !== sent && !(open && say('allow-origin') === '*') ? `No matching 'Access-Control-Allow-Origin' header is present on the requested resource.`
            : !open && say('allow-credentials') !== 'true' ? `The value of the 'Access-Control-Allow-Credentials' header in the response is '${say('allow-credentials')}' which must be 'true'.`
            : !methods || !names ? `Cannot parse Access-Control-Allow-${methods ? 'Headers' : 'Methods'} response header field in preflight response.`
            : !plain && !methods.includes(request.method) && !anyway(methods) ? `Method ${request.method} is not allowed by Access-Control-Allow-Methods in preflight response.`
            : unsafe.some(k => !names.includes(k) && (k === 'authorization' || !anyway(names))) ? `Request header field ${unsafe.find(k => !names.includes(k))} is not allowed by Access-Control-Allow-Headers in preflight response.` : null;
          if (why) return () => refuse(hop, 'Response to preflight request doesn\'t pass access control check: ' + why);
          const maxAgeRaw = say('max-age').trim();
          const age = /^-?\d+$/.test(maxAgeRaw) ? Math.max(0, Math.min(Number(maxAgeRaw), 7200)) : 5;
          if (age > 0) {
            for (const m of plain && !upload ? methods : [...methods, request.method]) allowed.set(`${key} method ${m}`, Date.now() + age * 1000);
            for (const k of names) allowed.set(`${key} header ${k}`, Date.now() + age * 1000);
          }
          pass = key;
          asked = `${request.method} ${unsafe}`;
          return null;
        };
        // Who hears everything hears of the preflight before what it is for.
        let asked = null;
        const asks = script && tainted && mode !== 'no-cors', refused = detailed && asks && !kept ? await askFirst() : null;
        if (!quietSW && !fastResumed) {
          const netSt0 = page._netState;
          if (netSt0 === '') {
            // No session has Network domain enabled.
          } else if (netSt0 && !redirected && !request.body) {
            this._emitReqWillBeSentFast(page, frame, netSt0, id, loaderId, kind, hop, bare, target, request, fastReqJson, redirectHasExtraInfo, type);
          } else {
            emitNet('Network.requestWillBeSent', {
              requestId: id, loaderId: loaderId ?? frame.loaderId, documentURL: kind === 'document' ? hop : frame.url,
              request: this._describe(request, detailed ? undefined : /^cookie2?$/i, target), timestamp: performance.now() / 1000, wallTime: Date.now() / 1000,
              initiator: { type: kind === 'document' ? 'other' : kind === 'fetch' || kind === 'xhr' ? 'script' : 'parser' }, redirectHasExtraInfo,
              ...(redirected ? { redirectResponse: redirected } : {}), type, frameId: frame.id, hasUserGesture: false,
              ...detailed && { ...this._purpose(frame, kind, dest, initiator, worker), associatedCookies: cookie ? page.context.cookies.sent(target.href, cookie, () => kind === 'document' && frame.main ? partitionOf(target.href) : topSite(page, frame)) : [] },
            });
          }
        }
        if (kept) return fail(...kept);
        if (refused) return refused();
        let response = null, wire = null, overrideHeaders = null, revalidated = fastResumed?.prep.revalidate ?? null;
        const client = !quietSW && this._hasIntercepts ? this._intercept(hop,type) : null;
        const guard = client ?? (!quietSW && this._hasIntercepts ? this._intercept(hop,type,'Response') : null);
        let interceptionId;
        if (kind === 'document' && target.protocol === 'data:') {
          response = fromData(hop);
          if (!response) return fail('net::ERR_INVALID_URL');
        } else if (kind === 'document' && target.protocol === 'blob:') {
          // Only pages of the origin that made it may go there.
          const blob = await page.context.readBlob(frame.navigationSource ? originOfURL(frame.navigationSource) : target.origin, { url: hop });
          if (blob.error) return fail('net::ERR_FILE_NOT_FOUND');
          response = { ...blob, bytes: bytesOf(blob.body) };
        } else {
          if (!fontHit && page.context.services && !this.bypass.size && !bypassWorkers &&
              !frame.serviceWorker && !tainted) {
            response = await page.context.services.intercept(frame,request,kind,control.signal,loaderId,navigation,this._purpose(frame, kind, dest).destination);
            if (response?.error) return fail(control.signal.aborted ? 'net::ERR_ABORTED' : 'net::ERR_FAILED');
          }
          if (!response && client) {
            interceptionId = `interception-${id}-${++this._nextId}`;
            const verdict = await this._pause(client, interceptionId, request, type, control.signal, frame, {networkId:id, ...(prevInterceptionId ? {redirectedRequestId:prevInterceptionId} : {})});
            if (verdict.action === 'fail') return fail(failureOf(verdict.reason));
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
              const freshCookie = verdict.request.cookies ?? (!sendCookies ? '' : page.context.cookies.header(finalUrl.href, from && (from.startsWith('http:') || from.startsWith('https:')) ? from : null, kind === 'document' && frame.main && SAFE.test(request.method), () => kind === 'document' && frame.main ? partitionOf(finalUrl.href) : topSite(page, frame)));
              delete request.cookies;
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
          request.method === 'GET' && !this.cacheDisabled && !this._hasIntercepts && cache !== 'no-store' && cache !== 'reload' && !reqNoStore;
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
            const ck = cookies ? cacheUrl : (cacheUrl + '\0');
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
          // What a debugger made of the request may need another look.
          if (asks && asked !== `${request.method} ${unsafeOf()}`) {
            const refused = await askFirst();
            if (refused) return refused();
          }
          let r;
          const destination = request.url === hop ? bare : request.url;
          let outbound = fastOutbound && !overrideHeaders && !revalidated ? fastOutbound : request.headers.map(([k, v]) => [cased(k, overrideHeaders), v]);
          // The native host sends its own Host and Connection, unless the client
          // has set them for all requests. Pages can't.
          const client = extraKeys.length === 0 ? undefined : Object.fromEntries(outbound.map(([k, v]) => [k.toLowerCase(), v])
            .filter(([k]) => (k === 'host' || k === 'connection') && extraKeys.some(x => x.toLowerCase() === k)));
          let contextId = page.context.id, fresh = false, givenRealm = null;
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
                  client,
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
            // A session is asked again for what the server didn't take.
            if (!guard?.auth || !cookies || tainted || !this._intercepts.has(guard.session)) break;
            interceptionId ??= `interception-${id}-${++this._nextId}`;
            const authChallenge = {source:'Server', origin:new URL(destination).origin, scheme:'basic', realm:realmName};
            const verdict = await this._pause(guard, interceptionId, request, type, control.signal, frame, {authChallenge, networkId:id, ...answerOf({status:r.status, statusText:r.statusText, headers:headersOf(r)})});
            if (verdict.action !== 'authorize' && verdict.action !== 'again' && !control.signal.aborted) break;
            await r.body?.cancel();
            if (control.signal.aborted) return fail('net::ERR_ABORTED');
            // Only retry this challenge. Redirects reconstruct their own headers.
            outbound = outbound.filter(([key]) => key.toLowerCase() !== 'authorization');
            if (verdict.action === 'again') continue;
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
          const list = headersOf(r);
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
        // What answers may stop here once more, before the page has any of it.
        const reader = !quietSW && this._hasIntercepts && !response.fulfilled ? this._intercept(hop,type,'Response') : null;
        if (reader) {
          const verdict = await this._pause(reader, `interception-${id}-${++this._nextId}`, request, type, control.signal, frame, {networkId:id, ...answerOf(response)}, response);
          if (verdict.action === 'fail' || verdict.action === 'fulfill') await response.stream?.body?.cancel();
          if (verdict.action === 'fail') return fail(failureOf(verdict.reason));
          if (verdict.action === 'fulfill') { response = { ...verdict.response, extraInfo: response.extraInfo }; wire = wire && { ...wire, rawResponseHeaders: response.headers, headersText: undefined, headerBytes: undefined }; }
          else if (verdict.response) {
            const { status, statusText, headers = response.headers } = { ...response, ...verdict.response };
            response = { ...response, bytes: response.bytes, status, statusText, headers, _entry: undefined, altered: true };
            if (wire) wire = { ...wire, rawResponseHeaders: headers, headersText: undefined, headerBytes: undefined };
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
            this._emitExtraInfoFast(page, sidE, id, wire, request, response, meta, cachedReqProf);
          } else {
            emitNet('Network.requestWillBeSentExtraInfo', {
              requestId: id, associatedCookies: [],
              headers: rawHeaderObject(wire?.rawRequestHeaders ?? request.headers),
            });
            emitNet('Network.responseReceivedExtraInfo', {
              requestId: id, blockedCookies: [],
              headers: meta && wire?.rawResponseHeaders === response.headers ? (meta.rawHeadersObj ?? (meta.rawHeadersObj = rawHeaderObject(response.headers))) : rawHeaderObject(wire?.rawResponseHeaders ?? response.headers),
              headersText: wire?.protocol === 'h2' ? undefined : wire?.headersText ?? responseHeaderText(response),
              resourceIPAddressSpace: 'Local', statusCode: response.revalidated ? 304 : response.status,
            });
          }
        }
        const makeDescribed = () => ({
          url: hop, status: response.status, statusText: response.statusText,
          headers: getDescHeaders(),
          mimeType: mime, charset,
          connectionReused: wire?.connectionReused ?? false, connectionId: wire?.connectionId ?? 0, fromDiskCache: !!response.fromDiskCache, fromServiceWorker: !!response.worker, fromPrefetchCache: false, encodedDataLength: headerBytes,
          timing: { requestTime: started, proxyStart: -1, proxyEnd: -1, dnsStart: -1, dnsEnd: -1, connectStart: -1, connectEnd: -1, sslStart: -1, sslEnd: -1, workerStart: -1, workerReady: -1, workerFetchStart: -1, workerRespondWithSettled: -1, sendStart: 0, sendEnd: 0, pushStart: 0, pushEnd: 0, receiveHeadersStart: 0, receiveHeadersEnd: (performance.now() / 1000 - started) * 1000 },
          responseTime: Date.now(), protocol: wire?.protocol ?? response.protocol ?? (isHttp ? 'http/1.1' : target.protocol.slice(0, -1)), alternateProtocolUsage: 'unspecifiedReason', securityState: target.protocol === 'https:' ? 'secure' : 'insecure',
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
          if (httpCache && /^https?:$/.test(target.protocol) && request.method === 'GET' && !response.worker && !response.fromDiskCache && cache !== 'no-store' && !reqNoStore && !this.cacheDisabled && !client && !response.altered) {
            httpCache.store(request.url === hop ? bare : request.url, response.status, response.statusText, response.headers, request.headers, Buffer.from('', 'latin1'), cookies, request.method, wire?.protocol);
          }
          if (redirect === 'error' || locations.length > 1) return fail('net::ERR_FAILED');
          const location = locations[0];
          if (!location.trim()) return fail('net::ERR_FAILED');
          let next;
          try { next = new URL(location.replace(/[\x80-\xff]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase()), hop); }
          catch { return fail('net::ERR_FAILED'); }
          if ((script || kind === 'document') && !/^https?:$/.test(next.protocol)) return fail('net::ERR_UNSAFE_REDIRECT');
          maybeUpgrade(next);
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
            this._emitRespReceivedFast(page, frame, sidR, id, loaderId, type, hop, target, response, wire, meta, getDescHeaders, mime, charset, headerBytes, startedMs, hasExtraInfo);
          } else {
            emitNet('Network.responseReceived', { requestId: id, loaderId: loaderId ?? frame.loaderId, timestamp: performance.now() / 1000, type, response: makeDescribed(), hasExtraInfo, frameId: frame.id });
          }
        };
        if (!bufferBeforeStream && !orbPending) emitReceived();
        if (!quietSW && response.status >= 400) page.resourceError(hop,id,
          'the server responded with a status of ' + response.status + ' (' + response.statusText + ')');
        const howLong = (encoded, decoded) => {
          const readable = kind === 'document' ? !navTainted : !tainted || shared;
          return { pass:timed.pass, readable, hops:timed.hops, from:timed.from, asked:Math.max(timed.from, timed.asked), headers:timed.headers, end:sinceStart(), ...(timed.url ? { url:timed.url } : {}),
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
        const last = { status: response.status, statusText: response.statusText, headers: cleanHeaders, url: hop, bytes, type: meta ? meta.contentType : get('content-type'), mime, disposition: meta ? meta.disposition : get('content-disposition'), redirected: timed.hops > 0, crossed, cors: script && tainted && mode !== 'no-cors', opaque: script && tainted && mode === 'no-cors', muted: kind === 'script' && tainted && mode === 'no-cors' };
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
            cookies:page.context.cookies.forScript(frame.site, () => topSite(page, frame)) });
          if (stream && first?.length) part({ more:true, raw:'chunk', buffer:stream === 'buffer' || undefined, _rawBytes:first });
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
                  const allowed = orbAllowsSniffedBody(sniffBuf, get('content-type'), hint, false);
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
                if (!quietSW && page._netState !== '') this._emitDataReceived(page, id, chunk.length, 0);
                if (!opaqueFetch) part({ more: true, raw: 'chunk', buffer: stream === 'buffer' || undefined, _rawBytes: Buffer.from(chunk) });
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
        if (!quietSW && !discardBody) this._remember(id, bytes, mime);
        const destUrl = request.url === hop ? bare : request.url;
        const canStorePost = (request.method === 'POST' || request.method === 'PATCH') && response.status < 400 && (() => {
          const cl = headerLookup(response.headers, 'content-location');
          if (!cl) return false;
          try { return new URL(cl, destUrl).href === destUrl; } catch { return false; }
        })();
        let stored = null;
        if (!discardBody && httpCache && /^https?:$/.test(target.protocol) && (request.method === 'GET' || canStorePost) && !response.worker && !response.fromDiskCache && cache !== 'no-store' && !reqNoStore && !this.cacheDisabled && !client && !response.altered) {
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
        if (!quietSW && page._netState !== '') this._emitDataReceived(page, id, streams && !response.bytes ? 0 : bytes.length, bodyBytes);
        last.bytes = bytes;
        last.timed = howLong(wire && !revalidated ? wire.bytes : response._entry?.wireBytes ?? bytes.length, kind === 'eventsource' && wire ? wire.bytes : bytes.length);
        if (kind === 'document') last.times = ownTimes({ end:last.timed.end, encoded:wire && !revalidated ? wire.bytes : response._entry?.wireBytes ?? bytes.length, decoded:bytes.length });
        if (stored && wire && !revalidated) stored.wireBytes ??= wire.bytes;
        // a document that will not be shown ends as a canceled load
        if (kind === 'document' && !displayable(last) && !detailed) fail('net::ERR_ABORTED');
        else if (!quietSW && page._netState !== '') this._emitLoadingFinished(page, id, headerBytes + bodyBytes);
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
  _emitDataReceived(page, id, dataLength, encodedDataLength) {
    const sid = page.singleNetSession();
    if (sid) {
      const tsStr = perfTsStr(performance.now());
      page.browser.write(`{"sessionId":"${sid}","method":"Network.dataReceived","params":{"requestId":"${id}","timestamp":${tsStr},"dataLength":${dataLength},"encodedDataLength":${encodedDataLength}}}`);
    } else {
      page.emit('Network', 'Network.dataReceived', { requestId: id, timestamp: performance.now() / 1000, dataLength, encodedDataLength });
    }
  }
  _emitLoadingFinished(page, id, encodedDataLength) {
    const sid = page.singleNetSession();
    if (sid) {
      const tsStr = perfTsStr(performance.now());
      page.browser.write(`{"sessionId":"${sid}","method":"Network.loadingFinished","params":{"requestId":"${id}","timestamp":${tsStr},"encodedDataLength":${encodedDataLength}}}`);
    } else {
      page.emit('Network', 'Network.loadingFinished', { requestId: id, timestamp: performance.now() / 1000, encodedDataLength });
    }
  }
  _emitLoadFail(page, url, id, type, quietSW, text, blockedReason) {
    const msg = text || blockedReason || 'net::ERR_FAILED';
    if (!quietSW && text !== 'net::ERR_ABORTED') page.resourceError(url, id, msg);
    if (!quietSW && page._netState !== '') {
      page.emit('Network', 'Network.loadingFailed', { requestId: id, timestamp: performance.now() / 1000, type, errorText: text, canceled: text === 'net::ERR_ABORTED', ...(blockedReason ? { blockedReason } : {}) });
    }
    return { error: msg };
  }
  _tryFastPrep(page, frame, id, loaderId, type, url, kind, mode, dest, credentials, referrer, startedMs) {
    if (kind !== 'module' && kind !== 'script' && kind !== 'stylesheet' && kind !== 'font' && kind !== 'image' && kind !== 'fetch' && kind !== 'xhr') return null;
    if (this._extraKeys.length !== 0 || this.cacheDisabled || this.offline || this.blocked.length !== 0 || this._hasIntercepts) return null;
    const ctx = page.context;
    if (ctx.services || frame.serviceWorker || (frame.sandbox && frame.opaque) || page.browser.blockRequest || !ctx.cookies.empty || !ctx.logins.empty) return null;
    const netSt0 = page._netState;
    if (netSt0 === null) return null;
    const origin = frame.origin;
    if (!origin || origin === 'null' || url.length <= origin.length || url.charCodeAt(origin.length) !== 47 || !url.startsWith(origin)) return null;
    const urlStatus = checkFastUrl(url, origin.length);
    if (urlStatus === 0) return null;
    const oInfo = fastOriginInfo(origin);
    if (!oInfo.ok) return null;
    if (!oInfo.trustworthy && prohibitsMixedContent(frame)) return null;
    const prof = fastReqProfile(frame, page, origin, oInfo, kind, mode, dest);
    const resolvedRef = prof.hasSiteRef ? fastSameOriginRef(referrer, origin, frame.referrerPolicy, frame._fastReqRef) : null;
    if (resolvedRef === undefined) return null;
    const fastRefStr = resolvedRef || '';
    const defaultRef = resolvedRef === frame._fastReqRef;
    let reqHeaders, request, fastReqJson, outbound;
    if (defaultRef) {
      reqHeaders = prof.pairs;
      request = { url, method: 'GET', headers: prof.pairs, body: null };
      fastReqJson = prof.json;
      outbound = prof.outbound;
    } else {
      reqHeaders = resolvedRef ? prof.basePairs.concat([['referer', resolvedRef]], prof.secPairs) : prof.basePairs.concat(prof.secPairs);
      request = { url, method: 'GET', headers: reqHeaders, body: null };
      fastReqJson = resolvedRef ? (prof.jsonHead + ',"referer":' + JSON.stringify(resolvedRef) + prof.jsonTail) : (prof.jsonHead + prof.jsonTail);
      outbound = resolvedRef ? prof.baseOut.concat([['Referer', resolvedRef]], prof.secOut) : prof.baseOut.concat(prof.secOut);
    }
    const cookies = credentials !== 'omit';
    const httpCache = ctx.httpCache;
    let revalidate = null;
    let useProfWire = false;
    let condWireJson = '';
    if (httpCache) {
      const cached = httpCache.lookupFastEntry(url, cookies, prof, resolvedRef, defaultRef);
      if (cached !== null) {
        if (cached.status !== 200 || (!cached.etag && !cached.lastModified) || cached.nvs ||
            (kind !== 'module' && kind !== 'script' && kind !== 'stylesheet' && kind !== 'font')) return null;
        if (!cached.noCache && cached._lifetime !== null) {
          const nowMs = Date.now();
          if (httpCache.isFresh(cached, null, nowMs) || httpCache.canSwr(cached, nowMs)) return null;
        }
        revalidate = cached;
        if (cached._condReqSuffix === undefined) {
          let rs = '', os = '', ws = '';
          if (cached.etag) {
            const ej = JSON.stringify(cached.etag);
            rs += ',"if-none-match":' + ej;
            os += ',["If-None-Match",' + ej + ']';
            ws += ',"If-None-Match":' + ej;
          }
          if (cached.lastModified) {
            const lj = JSON.stringify(cached.lastModified);
            rs += ',"if-modified-since":' + lj;
            os += ',["If-Modified-Since",' + lj + ']';
            ws += ',"If-Modified-Since":' + lj;
          }
          cached._condReqSuffix = rs + '}';
          cached._condOutSuffix = os + ']';
          cached._condWireMid = ws;
          cached._condWireJson = ws + '}';
        }
        condWireJson = cached._condWireJson;
        fastReqJson = (defaultRef ? prof.jsonNoClose : fastReqJson.slice(0, -1)) + cached._condReqSuffix;
        if (transportFetch.direct && outbound._json) {
          useProfWire = defaultRef && !!prof._wireReqHeaders;
          outbound = { _json: (defaultRef ? prof.outJsonNoClose : outbound._json.slice(0, -1)) + cached._condOutSuffix };
        } else {
          const baseOutJson = outbound._json;
          outbound = outbound.slice();
          if (cached.etag) outbound.push(['If-None-Match', cached.etag]);
          if (cached.lastModified) outbound.push(['If-Modified-Since', cached.lastModified]);
          if (baseOutJson) outbound._json = (defaultRef ? prof.outJsonNoClose : baseOutJson.slice(0, -1)) + cached._condOutSuffix;
        }
      }
    }
    const canCoalesce = !!httpCache && (kind === 'module' || kind === 'script' || kind === 'stylesheet' || kind === 'font');
    let coalesceSlot = null;
    if (canCoalesce) {
      const ck = cookies ? url : (url + '\0');
      if (httpCache.pending.has(ck)) return null;
      coalesceSlot = new PendingLoad(httpCache, ck);
    }
    const startedStr = perfTsStr(startedMs);
    const urlJson = revalidate ? (revalidate._urlJson ?? (revalidate._urlJson = JSON.stringify(url))) : JSON.stringify(url);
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
        page.browser.write('{"sessionId":"' + netSt0 + '","method":"Network.requestWillBeSent","params":{"requestId":"' + id + '","loaderId":' + ldrJson + ',"documentURL":' + docJson + ',"request":{"url":' + quoteUrl(urlJson) + ',"method":"GET","headers":' + fastReqJson + ',"mixedContentType":"none","initialPriority":"High","referrerPolicy":"strict-origin-when-cross-origin","isSameSite":true},"timestamp":' + startedStr + ',"wallTime":' + wtStr + ',"initiator":{"type":"' + initType + '"},"redirectHasExtraInfo":false,"type":"' + type + '","frameId":"' + frame.id + '","hasUserGesture":false}}');
      }
    }
    const _f = (urlStatus === 2 ? FC_NORM : 0) | (cookies ? FC_COOKIES : 0) | (defaultRef ? FC_DEF_REF : 0) | (useProfWire ? FC_PROF_WIRE : 0);
    return {
      id, loaderId, type, url, urlJson, kind, dest, origin, oInfo, httpCache,
      fastProf: prof, fastReqJson, resolvedRef, refJson: resolvedRef ? fastRefJson(resolvedRef) : '', reqHeaders, request, outbound,
      revalidate, _f,
      coalesceSlot, startedMs, asked: 0,
    };
  }
  _fillWireReq(wire, prep) {
    if (!wire || wire.rawRequestHeaders) return;
    if ((prep._f & FC_LOOP_WIRE) !== 0) {
      const prof = prep.fastProf;
      const arr = [['Host', prep.oInfo.authority]];
      for (let i = 0; i < prof.baseOut.length; i++) arr.push(prof.baseOut[i]);
      if (prep.resolvedRef) arr.push(['Referer', prep.resolvedRef]);
      for (let i = 0; i < prof.secOut.length; i++) arr.push(prof.secOut[i]);
      if (prep.revalidate) {
        if (prep.revalidate.etag) arr.push(['If-None-Match', prep.revalidate.etag]);
        if (prep.revalidate.lastModified) arr.push(['If-Modified-Since', prep.revalidate.lastModified]);
      }
      arr.push(['Accept-Encoding', 'gzip, deflate, br, zstd']);
      wire.rawRequestHeaders = arr;
      return;
    }
    if (!prep.fastProf._wireReqHeaders) return;
    if (!prep.revalidate) {
      wire.rawRequestHeaders = prep.fastProf._wireReqHeaders;
      return;
    }
    const arr = prep.fastProf._wireReqHeaders.slice();
    if (prep.revalidate.etag) arr.push(['If-None-Match', prep.revalidate.etag]);
    if (prep.revalidate.lastModified) arr.push(['If-Modified-Since', prep.revalidate.lastModified]);
    wire.rawRequestHeaders = arr;
  }
  _prepareFastFallback(prep, r) {
    const rh = prep.reqHeaders ?? (prep.reqHeaders = buildFastReqHeaders(prep.fastProf, prep.resolvedRef));
    if (!prep.request) prep.request = { url: prep.url, method: 'GET', headers: rh, body: null };
    if (prep.request.headers === prep.fastProf.pairs) prep.request.headers = prep.request.headers.slice();
    if (!prep.outbound) {
      const prof = prep.fastProf;
      prep.outbound = (prep._f & FC_DEF_REF) !== 0 ? prof.outbound : (prep.resolvedRef ? prof.baseOut.concat([['Referer', prep.resolvedRef]], prof.secOut) : prof.baseOut.concat(prof.secOut));
    }
    if (prep.revalidate) {
      if (prep.revalidate.etag) prep.request.headers.push(['if-none-match', prep.revalidate.etag]);
      if (prep.revalidate.lastModified) prep.request.headers.push(['if-modified-since', prep.revalidate.lastModified]);
      this._fillWireReq(r.wire, prep);
    } else if ((prep._f & FC_LOOP_WIRE) !== 0) {
      this._fillWireReq(r.wire, prep);
    }
  }
  _completeFast304(page, frame, prep, r) {
    const wire = r.wire;
    if (!wire) return null;
    if (r.body && (r.body.id !== undefined || r.body.takeWhole)) return null;
    const list = wire.rawResponseHeaders;
    if (!list) return null;
    const kind = prep.kind;
    if (kind !== 'module' && kind !== 'script' && kind !== 'stylesheet' && kind !== 'font') return null;
    if (this.offline || this.cacheDisabled || this.blocked.length || this._hasIntercepts ||
        page.browser.blockRequest || page.context.services || (frame.sandbox && frame.opaque) ||
        frame.origin !== prep.origin || !page.context.cookies.empty || !page.context.logins.empty) return null;
    if (!prep.oInfo.trustworthy && /^https:/i.test(frame.site || frame.url)) return null;
    const cached = prep.revalidate;
    const prevMeta = entryMeta(cached);
    const prevIdx = prevMeta.hdrIdx;
    const llen = list.length;
    let sameMeta = true;
    let seenMask = 0;
    let ceCount = 0;
    let ceCommas = 0;
    for (let i = 0; i < llen; i++) {
      const pair = list[i];
      const k = pair[0];
      const lk = lowHdr(k);
      if (lk === 'date' || lk === 'connection' || lk === 'keep-alive') continue;
      if (lk === 'clear-site-data' || lk === 'set-cookie' || lk === 'set-cookie2') return null;
      const lv = pair[1];
      if (lk === 'content-encoding') {
        if (ceCount > 0) ceCommas++;
        ceCount++;
        for (let p = 0; p < lv.length; p++) {
          if (lv.charCodeAt(p) === 44) ceCommas++;
        }
        if (ceCommas >= 10) return null;
        if (sameMeta) {
          if (ceCount > 1) sameMeta = false;
          else {
            const prev = prevIdx[lk];
            if (typeof prev !== 'string' || prev !== lv) sameMeta = false;
          }
        }
        continue;
      }
      if (!sameMeta) continue;
      if (lk === 'etag') {
        if ((seenMask & 1) !== 0 || lv !== cached.etag) sameMeta = false;
        else seenMask |= 1;
      } else if (lk === 'cache-control') {
        if ((seenMask & 2) !== 0 || lv !== prevMeta.cacheControl) sameMeta = false;
        else seenMask |= 2;
      } else if (lk === 'last-modified') {
        if ((seenMask & 4) !== 0 || lv !== cached.lastModified) sameMeta = false;
        else seenMask |= 4;
      } else if (lk === 'vary') {
        if ((seenMask & 8) !== 0 || lv !== prevMeta.varyRaw) sameMeta = false;
        else seenMask |= 8;
      } else if (lk === 'expires' || lk === 'age' || lk === 'no-vary-search') {
        sameMeta = false;
      } else {
        const prev = prevIdx[lk];
        if (typeof prev !== 'string' || prev !== lv) {
          sameMeta = false;
        } else {
          for (let j = 0; j < i; j++) {
            const pk = list[j][0];
            if (pk === k || lowHdr(pk) === lk) { sameMeta = false; break; }
          }
        }
      }
    }
    const netSt = page._netState;
    const needHdrObj = netSt !== '' && !(netSt && page.browser.writeFastLiveNet);
    const bytes = cached.bytes;
    let resHeaders, resIdx, ct, ce, mime, charset, cd, serverTiming, headerBytes, hdrObj = null, dupKey = false, stored = null;
    if (sameMeta) {
      mime = prevMeta.mime;
      charset = prevMeta.charset;
      ct = prevMeta.contentType;
      ce = prevMeta.contentEncoding;
      if ((kind === 'script' || kind === 'stylesheet') && prevMeta.nosniff && !(kind === 'stylesheet' ? mime === 'text/css' : prevMeta.isJs)) return null;
      if ((kind === 'script' || (kind === 'module' && (prep.dest ?? 'script') === 'script')) && prevMeta.isBadScriptMime) return null;
      cached.storedAt = Date.now();
      cached.age = 0;
      resHeaders = cached.headers;
      resIdx = prevIdx;
      cd = prevMeta.disposition;
      serverTiming = prevMeta.serverTiming;
      headerBytes = prevMeta.headerBytes;
      wire.rawResponseHeaders = resHeaders;
      wire.headerBytes = headerBytes;
      if (needHdrObj) {
        hdrObj = prevMeta.headersObj;
        dupKey = prevMeta.dupKey;
        wire.headersText = prevMeta.headersText ?? (prevMeta.headersText = buildHeadersText(cached.status, cached.statusText, resHeaders));
      }
      stored = cached;
    } else {
      const idx304 = headerIdx(list);
      const merged = [];
      for (let i = 0; i < cached.headers.length; i++) {
        const k = cached.headers[i][0];
        if (idx304[lowHdr(k)] === undefined) merged.push(cached.headers[i]);
      }
      for (let i = 0; i < llen; i++) merged.push(list[i]);
      resIdx = headerIdx(merged);
      if (Array.isArray(resIdx['content-type'])) return null;
      ct = resIdx['content-type'] ?? '';
      ce = idxLookup(resIdx, 'content-encoding') ?? '';
      if (ce && ce.split(',', 11).length > 10) return null;
      ({ mime, charset } = fastExtractMime(ct));
      if ((kind === 'script' || kind === 'stylesheet') && isNoSniff(idxLookup(resIdx, 'x-content-type-options') ?? '') &&
          !(kind === 'stylesheet' ? mime === 'text/css' : javascriptMime(mime))) return null;
      if ((kind === 'script' || (kind === 'module' && (prep.dest ?? 'script') === 'script')) &&
          mime !== 'text/javascript' && mime !== 'application/javascript' &&
          /^(?:(?:audio|image|video)\/|text\/csv$)/.test(mime) && !mime.endsWith('+json')) return null;
      let hb = 17 + cached.statusText.length;
      if (needHdrObj) {
        hdrObj = {};
        let ht = 'HTTP/1.1 ' + cached.status + ' ' + cached.statusText + '\r\n';
        for (let i = 0; i < merged.length; i++) {
          const k = merged[i][0], v = merged[i][1];
          hb += k.length + v.length + 4;
          ht += k + ': ' + v + '\r\n';
          if (k in hdrObj) { dupKey = true; hdrObj[k] += ', ' + v; }
          else hdrObj[k] = v;
        }
        wire.headersText = ht + '\r\n';
      } else {
        for (let i = 0; i < merged.length; i++) hb += merged[i][0].length + merged[i][1].length + 4;
      }
      resHeaders = merged;
      headerBytes = hb;
      wire.rawResponseHeaders = merged;
      wire.headerBytes = hb;
      cd = idxLookup(resIdx, 'content-disposition') ?? '';
      serverTiming = idxLookup(resIdx, 'server-timing') ?? '';
      if (prep.httpCache && !this.cacheDisabled) {
        const rh = prep.reqHeaders ?? (prep.reqHeaders = buildFastReqHeaders(prep.fastProf, prep.resolvedRef));
        const cookies = (prep._f & FC_COOKIES) !== 0;
        if (bytes._rawHandle > 0 && bytes._bytes === null) {
          bytes.retainRaw();
          stored = prep.httpCache.store(prep.url, 200, cached.statusText, merged, rh, bytes, cookies, 'GET', wire.protocol, resIdx, true);
          if (!stored) void bytes.bytes;
          bytes.releaseRaw();
        } else {
          stored = prep.httpCache.store(prep.url, 200, cached.statusText, merged, rh, bytes, cookies, 'GET', wire.protocol, resIdx, true);
        }
        if (stored && cached.wireBytes !== undefined) stored.wireBytes ??= cached.wireBytes;
      }
    }
    const id = prep.id;
    if (this._hasBodies) this._remember(id, bytes, mime);
    if (prep.coalesceSlot && stored && stored.status === 200) prep.coalesceSlot.shared = stored;
    prep.coalesceSlot?.done();
    prep.coalesceSlot = null;
    const pNow = performance.now();
    const endMs = roundTenth(pNow - prep.startedMs);
    const bodyBytes = 0;
    const info = { ct, ce, mime, charset, hdrObj, dupKey, idx: resIdx };
    this._emitFastResponse(page, frame, prep, wire, cached.statusText, info, pNow, endMs, bytes, bodyBytes);
    const timed = {
      pass: true, readable: true, hops: 0, from: 0, asked: prep.asked, headers: endMs, end: endMs,
      encoded: cached.wireBytes ?? bytes.length, decoded: bytes.length, kept: 2,
      protocol: wire.protocol ?? 'http/1.1', status: 200, mime,
      encoding: ce, server: serverTiming, secure: prep.oInfo.isHttps,
    };
    return {
      status: 200, statusText: cached.statusText, headers: resHeaders, url: prep.url, bytes, type: ct,
      mime, disposition: cd, redirected: false, crossed: false, cors: false, opaque: false, muted: false, timed,
    };
  }
  _tryFastComplete(page, frame, prep, r, control, direct) {
    if (r.status === 304 && prep.revalidate) return this._completeFast304(page, frame, prep, r);
    if (r.status !== 200 || !r.wire || !r.body) return null;
    const list = r.wire.rawResponseHeaders;
    if (!list) return null;
    const kind = prep.kind;
    // Only buffered subresources. Recheck mutable policy after waiting
    // for headers, before consuming any bytes or emitting a response.
    if (kind !== 'module' && kind !== 'script' && kind !== 'stylesheet' && kind !== 'font') return null;
    if (this.offline || this.cacheDisabled || this.blocked.length || this._hasIntercepts ||
        page.browser.blockRequest || page.context.services || (frame.sandbox && frame.opaque) ||
        frame.origin !== prep.origin || !page.context.cookies.empty || !page.context.logins.empty) return null;
    if (!prep.oInfo.trustworthy && /^https:/i.test(frame.site || frame.url)) return null;
    if ((prep._f & FC_NORM) !== 0 && new URL(prep.url).href !== prep.url) return null;
    const idx = headerIdx(list);
    if (idx['clear-site-data'] !== undefined || idx['set-cookie'] !== undefined || idx['set-cookie2'] !== undefined || Array.isArray(idx['content-type'])) return null;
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
        if (k in hdrObj) { dupKey = true; hdrObj[k] += ', ' + v; }
        else hdrObj[k] = v;
      }
    }
    const info = {ct, ce, mime, charset, hdrObj, dupKey, idx};
    if (!r.body.takeWhole) {
      if (direct && r.body.readDirect) {
        this._readFastBodyDirect(control, page, frame, prep, r, info);
        return DIRECT_PENDING;
      }
      return this._readFastBody(page, frame, prep, r, info, control.getController ? control.getController() : control);
    }
    const bytes = r.body.takeWhole();
    if (!bytes) return null;
    return this._finishFast(page, frame, prep, r, info, bytes);
  }
  _readFastBodyDirect(ctrl, page, frame, prep, r, info) {
    const now = performance.now();
    info.headers = roundTenth(now - prep.startedMs);
    this._emitFastResponse(page, frame, prep, r.wire, r.statusText, info, now, info.headers);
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
      if ((ctrl._f & FC_SETTLED) !== 0) return;
      ctrl._f |= FC_SETTLED;
      prep.coalesceSlot?.done();
      prep.coalesceSlot = null;
      this._delInflight(ctrl.id);
      frame.networkChanged();
      const result = this._emitLoadFail(page, prep.url, prep.id, prep.type, false, (ctrl._f & FC_ABORTED) !== 0 ? 'net::ERR_ABORTED' : errorText(e));
      result.timed = this._fastTiming(prep, r, info, roundTenth(performance.now() - prep.startedMs), size, size);
      this._deliverFast(ctrl, this._finishLoadForPage(frame, ctrl.data, result, true, undefined));
    };
    const onChunk = res => {
      ctrl.reqId = -1;
      const chunk = res.done ? null : res.value;
      if ((ctrl._f & (FC_SETTLED | FC_ABORTED)) !== 0) {
        dropParts(chunk);
        if ((ctrl._f & FC_SETTLED) === 0) this._cancelFast(ctrl);
        return;
      }
      if (chunk) {
        size += chunk.length;
        if (size > MAX_BODY) {
          dropParts(chunk);
          transportFetch.cancel(r.body.id);
          ctrl._f |= FC_SETTLED;
          prep.coalesceSlot?.done();
          prep.coalesceSlot = null;
          this._delInflight(ctrl.id);
          frame.networkChanged();
          const fail = this._emitLoadFail(page, prep.url, prep.id, prep.type, false, 'net::ERR_INSUFFICIENT_RESOURCES');
          this._deliverFast(ctrl, { error: fail.error, hops: undefined, timed: fail.timed });
          return;
        }
        if (!first) first = chunk;
        else (parts ??= [first]).push(chunk);
      }
      if (res.done || r.body._eof) {
        let bytes = first;
        if (parts) bytes = Buffer.concat(parts);
        else if (!bytes) bytes = Buffer.alloc(0);
        const done = this._finishFast(page, frame, prep, r, info, bytes);
        ctrl._f |= FC_SETTLED;
        prep.coalesceSlot?.done();
        prep.coalesceSlot = null;
        this._delInflight(ctrl.id);
        frame.networkChanged();
        this._deliverFast(ctrl, this._finishLoadForPage(frame, ctrl.data, done, true, undefined));
        return;
      }
      ctrl.reqId = r.body.id;
      r.body.readDirect(onChunk, onErr);
    };
    ctrl.reqId = r.body.id;
    r.body.readDirect(onChunk, onErr);
  }
  async _readFastBody(page, frame, prep, r, info, control) {
    const now = performance.now();
    info.headers = roundTenth(now - prep.startedMs);
    this._emitFastResponse(page, frame, prep, r.wire, r.statusText, info, now, info.headers);
    let first, parts, size = 0;
    try {
      for await (const chunk of r.body) {
        size += chunk.length;
        if (size > MAX_BODY) {
          control.abort();
          return this._emitLoadFail(page, prep.url, prep.id, prep.type, false, 'net::ERR_INSUFFICIENT_RESOURCES');
        }
        if (!first) first = chunk;
        else (parts ??= [first]).push(chunk);
      }
    } catch (e) {
      const result = this._emitLoadFail(page, prep.url, prep.id, prep.type, false, control.signal.aborted ? 'net::ERR_ABORTED' : errorText(e));
      result.timed = this._fastTiming(prep, r, info, roundTenth(performance.now() - prep.startedMs), size, size);
      return result;
    }
    let bytes = first;
    if (parts) bytes = Buffer.concat(parts);
    else if (!bytes) bytes = Buffer.alloc(0);
    return this._finishFast(page, frame, prep, r, info, bytes);
  }
  _fastTiming(prep, r, info, end, encoded, decoded) {
    return {
      pass:true, readable:true, hops:0, from:0, asked:prep.asked, headers:info.headers ?? end, end,
      encoded, decoded, kept:0, protocol:r.wire.protocol ?? 'http/1.1', status:200, mime:info.mime,
      encoding:info.ce, server:idxLookup(info.idx, 'server-timing') ?? '', secure:prep.oInfo.isHttps,
    };
  }
  _finishFast(page, frame, prep, r, info, bytes) {
    const wire = r.wire, list = wire.rawResponseHeaders;
    const {mime, ct, idx} = info;
    const kind = prep.kind;
    const id = prep.id;
    if (this._hasBodies) this._remember(id, bytes, mime);
    let stored = null;
    if (prep.httpCache && !this.cacheDisabled) {
      const rh = prep.reqHeaders ?? (prep.reqHeaders = buildFastReqHeaders(prep.fastProf, prep.resolvedRef));
      stored = prep.httpCache.store(prep.url, 200, r.statusText, list, rh, bytes, (prep._f & FC_COOKIES) !== 0, 'GET', wire.protocol, idx, true);
      if (prep.coalesceSlot && stored && stored.status === 200) prep.coalesceSlot.shared = stored;
    }
    prep.coalesceSlot?.done();
    prep.coalesceSlot = null;
    const pNow = performance.now();
    const endMs = roundTenth(pNow - prep.startedMs);
    let bodyBytes = wire.bytes;
    if (wire.framing && (info.headers === undefined || idxLookup(idx, 'transfer-encoding') === 'chunked')) bodyBytes += wire.framing;
    if (info.headers === undefined) {
      this._emitFastResponse(page, frame, prep, wire, r.statusText, info, pNow, endMs, bytes, bodyBytes);
    } else if (page._netState !== '') {
      this._emitDataReceived(page, id, bytes.length, bodyBytes);
      this._emitLoadingFinished(page, id, (wire.headerBytes ?? 0) + bodyBytes);
    }
    if (stored) stored.wireBytes ??= wire.bytes;
    const timed = this._fastTiming(prep, r, info, endMs, wire.bytes, bytes.length);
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
  _emitFastResponse(page, frame, prep, wire, statusText, info, pNow, endMs, bytes, bodyBytes) {
    const list = wire.rawResponseHeaders;
    const {mime, charset, hdrObj, dupKey} = info;
    const id = prep.id, proto = wire.protocol ?? 'http/1.1', headerBytes = wire.headerBytes ?? 0;
    const netSt = page._netState;
    if (netSt !== '') {
      const tsStr = perfTsStr(pNow);
      const nowMs = Date.now();
      const nowStr = nowStrOf(nowMs);
      const sec = prep.oInfo.isHttps ? 'secure' : 'insecure';
      if (netSt) {
        let reqRawJ;
        if (!wire.rawRequestHeaders && proto !== 'h2' && (prep._f & (FC_LOOP_WIRE | FC_PROF_WIRE)) !== 0) {
          reqRawJ = fastWireReqJson(prep, wire, proto);
        }
        if (!reqRawJ) {
          const prof = !prep.revalidate && (prep._f & FC_DEF_REF) !== 0 ? prep.fastProf : null;
          if (prof && wire.rawRequestHeaders && proto !== 'h2') {
            reqRawJ = prof._wireReqJson ?? (prof._wireReqJson = JSON.stringify(rawHeaderObject(wire.rawRequestHeaders)));
          } else {
            const rh = wire.rawRequestHeaders ?? prep.reqHeaders ?? (prep.reqHeaders = buildFastReqHeaders(prep.fastProf, prep.resolvedRef));
            reqRawJ = JSON.stringify(rawHeaderObject(rh));
          }
        }
        const ldr = prep.loaderId ?? frame.loaderId;
        const ldrJson = ldr === frame._fastLoaderVal ? frame._fastLoaderJson : JSON.stringify(ldr);
        if (this._browser.writeFastLiveNet) {
          const flags = (wire.connectionReused ? 1 : 0) | (prep.oInfo.isHttps ? 2 : 0) | (proto === 'h2' ? 4 : 0) | (bytes ? 8 : 0) | (proto === 'http/1.0' ? 16 : 0);
          if (this._browser.writeFastLiveNet(
            netSt, id, ldrJson, prep.urlJson, reqRawJ, list, prep.type, frame.id,
            statusText, mime, charset, flags, wire.connectionId ?? 0, headerBytes,
            _perfIsDateNow ? prep.startedMs : perfTsStr(prep.startedMs), endMs, _perfIsDateNow ? pNow : tsStr, _perfIsDateNow ? nowMs : nowStr, bytes ? bytes.length : 0, bytes ? bodyBytes : 0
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
        const stJson = statusText === 'OK' ? '"OK"' : JSON.stringify(statusText);
        const mimeJson = mime === 'text/javascript' ? '"text/javascript"' : mime === 'text/css' ? '"text/css"' : mime === 'application/json' ? '"application/json"' : JSON.stringify(mime);
        const csJson = charset === '' ? '""' : charset === 'utf-8' ? '"utf-8"' : JSON.stringify(charset);
        const f1 = '{"sessionId":"' + netSt + '","method":"Network.requestWillBeSentExtraInfo","params":{"requestId":"' + id + '","associatedCookies":[],"headers":' + reqRawJ + '}}';
        let f2;
        if (proto === 'h2') {
          f2 = '{"sessionId":"' + netSt + '","method":"Network.responseReceivedExtraInfo","params":{"requestId":"' + id + '","blockedCookies":[],"headers":' + rawHdrsJson + ',"resourceIPAddressSpace":"Local","statusCode":200}}';
        } else {
          f2 = '{"sessionId":"' + netSt + '","method":"Network.responseReceivedExtraInfo","params":{"requestId":"' + id + '","blockedCookies":[],"headers":' + rawHdrsJson + ',"headersText":' + JSON.stringify(wire.headersText) + ',"resourceIPAddressSpace":"Local","statusCode":200}}';
        }
        const f3 = '{"sessionId":"' + netSt + '","method":"Network.responseReceived","params":{"requestId":"' + id + '","loaderId":' + ldrJson + ',"timestamp":' + tsStr + ',"type":"' + prep.type + '","response":{"url":' + quoteUrl(prep.urlJson) + ',"status":200,"statusText":' + stJson + ',"headers":' + hdrsJson + ',"mimeType":' + mimeJson + ',"charset":' + csJson + ',"connectionReused":' + (wire.connectionReused ? 'true' : 'false') + ',"connectionId":' + (wire.connectionId ?? 0) + ',"fromDiskCache":false,"fromServiceWorker":false,"fromPrefetchCache":false,"encodedDataLength":' + headerBytes + ',"timing":{"requestTime":' + perfTsStr(prep.startedMs) + ',"proxyStart":-1,"proxyEnd":-1,"dnsStart":-1,"dnsEnd":-1,"connectStart":-1,"connectEnd":-1,"sslStart":-1,"sslEnd":-1,"workerStart":-1,"workerReady":-1,"workerFetchStart":-1,"workerRespondWithSettled":-1,"sendStart":0,"sendEnd":0,"pushStart":0,"pushEnd":0,"receiveHeadersStart":0,"receiveHeadersEnd":' + endMs + '},"responseTime":' + nowStr + ',"protocol":"' + proto + '","alternateProtocolUsage":"unspecifiedReason","securityState":"' + sec + '"},"hasExtraInfo":true,"frameId":"' + frame.id + '"}}';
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
        this._fillWireReq(wire, prep);
        const rh = wire.rawRequestHeaders ?? prep.reqHeaders ?? (prep.reqHeaders = buildFastReqHeaders(prep.fastProf, prep.resolvedRef));
        page.emit('Network', 'Network.requestWillBeSentExtraInfo', { requestId: id, associatedCookies: [], headers: rawHeaderObject(rh) });
        page.emit('Network', 'Network.responseReceivedExtraInfo', {
          requestId: id, blockedCookies: [], headers: dupKey ? rawHeaderObject(list) : hdrObj,
          headersText: proto === 'h2' ? undefined : wire.headersText,
          resourceIPAddressSpace: 'Local', statusCode: 200,
        });
        page.emit('Network', 'Network.responseReceived', {
          requestId: id, loaderId: prep.loaderId ?? frame.loaderId, timestamp: pNow / 1000, type: prep.type,
          response: {
            url: prep.url, status: 200, statusText, headers: hdrObj, mimeType: mime, charset,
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
  _emitReqWillBeSentFast(page, frame, netSt0, id, loaderId, kind, hop, bare, target, request, fastReqJson, redirectHasExtraInfo, type) {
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
  _emitExtraInfoFast(page, sidE, id, wire, request, response, meta, fastProf) {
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
  _emitRespReceivedFast(page, frame, sidR, id, loaderId, type, hop, target, response, wire, meta, getDescHeaders, mime, charset, headerBytes, startedMs, hasExtraInfo) {
    const mh = meta ? (meta.headersJson ?? (meta.headersJson = JSON.stringify(meta.headersObj))) : JSON.stringify(getDescHeaders());
    const pNow = performance.now();
    const tsStr = perfTsStr(pNow);
    const startedStr = perfTsStr(startedMs);
    const recvEnd = roundTenth(pNow - startedMs);
    const nowStr = nowStrOf(Date.now());
    const proto = wire?.protocol ?? response.protocol ?? 'http/1.1';
    const sec = target.protocol === 'https:' ? 'secure' : 'insecure';
    const ldr = loaderId ?? frame.loaderId;
    const ldrJson = ldr === frame._fastLoaderVal ? frame._fastLoaderJson : JSON.stringify(ldr);
    page.browser.write('{"sessionId":"' + sidR + '","method":"Network.responseReceived","params":{"requestId":"' + id + '","loaderId":' + ldrJson + ',"timestamp":' + tsStr + ',"type":"' + type + '","response":{"url":' + JSON.stringify(hop) + ',"status":' + response.status + ',"statusText":' + JSON.stringify(response.statusText) + ',"headers":' + mh + ',"mimeType":' + JSON.stringify(mime) + ',"charset":' + JSON.stringify(charset) + ',"connectionReused":' + (wire?.connectionReused ? 'true' : 'false') + ',"connectionId":' + (wire?.connectionId ?? 0) + ',"fromDiskCache":' + (response.fromDiskCache ? 'true' : 'false') + ',"fromServiceWorker":' + (response.worker ? 'true' : 'false') + ',"fromPrefetchCache":false,"encodedDataLength":' + headerBytes + ',"timing":{"requestTime":' + startedStr + ',"proxyStart":-1,"proxyEnd":-1,"dnsStart":-1,"dnsEnd":-1,"connectStart":-1,"connectEnd":-1,"sslStart":-1,"sslEnd":-1,"workerStart":-1,"workerReady":-1,"workerFetchStart":-1,"workerRespondWithSettled":-1,"sendStart":0,"sendEnd":0,"pushStart":0,"pushEnd":0,"receiveHeadersStart":0,"receiveHeadersEnd":' + recvEnd + '},"responseTime":' + nowStr + ',"protocol":"' + proto + '","alternateProtocolUsage":"unspecifiedReason","securityState":"' + sec + '"},"hasExtraInfo":' + (hasExtraInfo ? 'true' : 'false') + ',"frameId":"' + frame.id + '"}}');
  }

  _deliverFastCacheHit(page, frame, data, engine, entry, oInfo, prof, defaultRef, resolvedRef, nowMs) {
    const kind = data.kind;
    if (kind !== 'module' && kind !== 'script' && kind !== 'stylesheet' && kind !== 'font') return false;
    if (entry.status !== 200) return false;
    if ((kind === 'script' || kind === 'stylesheet') && (data.charset || (frame.charset && frame.charset !== 'UTF-8'))) return false;
    const hasFastMeta = entry._mime !== undefined;
    let meta = null, mime, nosniff, isJs, isBadScriptMime, utf8Ok, contentType, contentEncoding, serverTiming, headerBytes;
    if (hasFastMeta) {
      mime = entry._mime;
      const ef = entry._flags;
      isJs = (ef & 1) !== 0;
      isBadScriptMime = (ef & 2) !== 0;
      nosniff = (ef & 4) !== 0;
      utf8Ok = (ef & 8) !== 0;
      contentType = entry._ct;
      contentEncoding = entry._ce;
      serverTiming = entry._serverTiming;
      headerBytes = entry._headerBytes;
    } else {
      meta = entryMeta(entry);
      mime = meta.mime;
      nosniff = meta.nosniff;
      isJs = meta.isJs;
      isBadScriptMime = meta.isBadScriptMime;
      utf8Ok = meta.utf8Ok;
      contentType = meta.contentType;
      contentEncoding = meta.contentEncoding;
      serverTiming = meta.serverTiming;
      headerBytes = meta.headerBytes;
    }
    if ((kind === 'script' || kind === 'stylesheet') && nosniff && !(kind === 'stylesheet' ? mime === 'text/css' : isJs)) return false;
    if ((kind === 'script' || (kind === 'module' && (data.dest === undefined || data.dest === 'script'))) && isBadScriptMime) return false;
    const bytes = entry.bytes;
    const isBin = kind === 'font' || (kind === 'module' && (data.dest === undefined || data.dest === 'script') && mime === 'application/wasm');
    let bodyHandle = 0;
    let bodyText = '';
    if (bytes.length >= 256 && typeof Process !== 'undefined' && Process.cacheBody) {
      if (isBin) {
        let h = bytes._binHandle;
        if (h === undefined) {
          h = (bytes._rawHandle > 0 && Process.cacheBodyFromRaw
            ? Process.cacheBodyFromRaw(bytes._rawHandle)
            : Process.cacheBody(bytes.bytes, true)) || -1;
          bytes._binHandle = h;
        }
        if (h <= 0) return false;
        bodyHandle = h;
      } else {
        if (!isUtf8Text(kind, bytes, utf8Ok, contentType)) return false;
        let h = bytes._textHandle;
        if (h === undefined && bytes._rawHandle > 0 && kind === 'module') {
          h = bytes._rawHandle;
          bytes._textHandle = h;
        }
        if (h === undefined || h <= 0) return false;
        bodyHandle = h;
      }
    } else if (isBin) {
      bodyText = bytes.toString('latin1');
    } else if (kind === 'module') {
      let s = bytes._smallModText;
      if (s === undefined) {
        s = textOf(bytes, { type: contentType, kind: 'module', label: undefined, fallback: frame.charset });
        bytes._smallModText = s;
      }
      bodyText = s;
    } else {
      try { bodyText = textOf(bytes, { type: contentType, kind, label: undefined, fallback: frame.charset }); } catch { return false; } // the slow way answers with the error
    }
    const id = (this._idPrefix || (this._idPrefix = page.id + '.')) + (++this._nextId);
    const netState = page._netState;
    const proto = entry.protocol || 'http/1.1';
    const urlJson = entry._urlJson ?? (entry._urlJson = JSON.stringify(entry.url));
    if (netState !== '') {
      const reqHdrsJson = defaultRef ? prof.json : fastReqJsonFor(prof, resolvedRef, '');
      const type = TYPES[kind];
      if (frame._fastLoaderVal !== frame.loaderId) {
        frame._fastLoaderVal = frame.loaderId;
        frame._fastLoaderJson = JSON.stringify(frame.loaderId);
      }
      if (frame._fastDocUrlVal !== frame.url) {
        frame._fastDocUrlVal = frame.url;
        frame._fastDocUrlJson = JSON.stringify(frame.url);
      }
      const sec = oInfo.isHttps ? 'secure' : 'insecure';
      const br = this._browser;
      const blen = bytes.length;
      let sentNet = false;
      if (br.writeFastCacheNet && hasFastMeta) {
        const tsVal = _perfIsDateNow ? nowMs : perfTsStr(performance.now());
        const nowVal = _perfIsDateNow ? nowMs : nowStrOf(nowMs);
        if (br.writeFastCacheNet(netState, id, frame._fastLoaderJson, frame._fastDocUrlJson, urlJson, reqHdrsJson, type, frame.id, entry, tsVal, nowVal, proto, sec, blen, headerBytes + blen) >= 0) {
          sentNet = true;
        }
      }
      if (!sentNet) {
        const tsStr = _perfIsDateNow ? tsStrOf(nowMs) : perfTsStr(performance.now());
        const nowStr = nowStrOf(nowMs);
        const qUrl = quoteUrl(urlJson);
        if (meta === null) meta = entryMeta(entry);
        let rp = meta.diskRespPrefix;
        if (rp === null) {
          const mh = meta.headersJson ?? (meta.headersJson = JSON.stringify(meta.headersObj));
          rp = '{"url":' + qUrl + ',"status":200,"statusText":' + JSON.stringify(entry.statusText) + ',"headers":' + mh + ',"mimeType":' + JSON.stringify(meta.mime) + ',"charset":' + JSON.stringify(meta.charset) + ',"connectionReused":false,"connectionId":0,"fromDiskCache":true,"fromServiceWorker":false,"fromPrefetchCache":false,"encodedDataLength":' + meta.headerBytes + ',"timing":{"requestTime":';
          meta.diskRespPrefix = rp;
        }
        if (br.writeFastCacheNet) {
          br.writeFastCacheNet(netState, id, frame._fastLoaderJson, frame._fastDocUrlJson, urlJson, reqHdrsJson, type, frame.id, rp, tsStr, nowStr, proto, sec, meta.blenStr, meta.encLenStr);
        } else {
          const wtStr = tsStrOf(nowMs);
          br.write('{"sessionId":"' + netState + '","method":"Network.requestWillBeSent","params":{"requestId":"' + id + '","loaderId":' + frame._fastLoaderJson + ',"documentURL":' + frame._fastDocUrlJson + ',"request":{"url":' + qUrl + ',"method":"GET","headers":' + reqHdrsJson + ',"mixedContentType":"none","initialPriority":"High","referrerPolicy":"strict-origin-when-cross-origin","isSameSite":true},"timestamp":' + tsStr + ',"wallTime":' + wtStr + ',"initiator":{"type":"parser"},"redirectHasExtraInfo":false,"type":"' + type + '","frameId":"' + frame.id + '","hasUserGesture":false}}');
          br.write('{"sessionId":"' + netState + '","method":"Network.requestServedFromCache","params":{"requestId":"' + id + '"}}');
          br.write('{"sessionId":"' + netState + '","method":"Network.responseReceived","params":{"requestId":"' + id + '","loaderId":' + frame._fastLoaderJson + ',"timestamp":' + tsStr + ',"type":"' + type + '","response":' + rp + tsStr + ',"proxyStart":-1,"proxyEnd":-1,"dnsStart":-1,"dnsEnd":-1,"connectStart":-1,"connectEnd":-1,"sslStart":-1,"sslEnd":-1,"workerStart":-1,"workerReady":-1,"workerFetchStart":-1,"workerRespondWithSettled":-1,"sendStart":0,"sendEnd":0,"pushStart":0,"pushEnd":0,"receiveHeadersStart":0,"receiveHeadersEnd":0},"responseTime":' + nowStr + ',"protocol":"' + proto + '","alternateProtocolUsage":"unspecifiedReason","securityState":"' + sec + '"},"hasExtraInfo":false,"frameId":"' + frame.id + '"}}');
          br.write('{"sessionId":"' + netState + '","method":"Network.dataReceived","params":{"requestId":"' + id + '","timestamp":' + tsStr + ',"dataLength":' + blen + ',"encodedDataLength":' + blen + '}}');
          br.write('{"sessionId":"' + netState + '","method":"Network.loadingFinished","params":{"requestId":"' + id + '","timestamp":' + tsStr + ',"encodedDataLength":' + (meta.headerBytes + blen) + '}}');
        }
      }
    }
    if (this._hasBodies) this._remember(id, bytes, mime);
    if (frame._loaded && !frame._networkIdle) frame.networkChanged();
    if (!engine) return true;
    const encLen = entry.wireBytes !== undefined ? entry.wireBytes : bytes.length;
    if (engine.fetchedFast200 &&
        engine.fetchedFast200(data.id, bodyHandle, 4 | (oInfo.isHttps ? 2 : 0), entry.statusText, 0, 0, 0, encLen, bytes.length, proto, mime, contentEncoding, serverTiming, urlJson, entry.headers, bodyText)) {
      return true;
    }
    const timed = {
      pass: true, readable: true, hops: 0, from: 0, asked: 0, headers: 0, end: 0,
      encoded: encLen, decoded: bytes.length, kept: 1, protocol: proto, status: 200,
      mime, encoding: contentEncoding, server: serverTiming, secure: oInfo.isHttps,
    };
    const out = {
      status: 200, statusText: entry.statusText, timed, headers: entry.headers, url: data.url,
      redirected: false, crossed: false, hops: undefined, cors: false, muted: false,
      body: bodyText, cookies: EMPTY_COOKIES,
    };
    if (bodyHandle > 0) attachCachedBody(out, bodyHandle, bytes, isBin, meta ?? entryMeta(entry), kind, frame);
    engine.fetched(data.id, out);
    return true;
  }

  _sendFastPromise(ctrl, url, contextId, outbound, urlJson, startedMs) {
    transportFetch(url, {
      contextId, fresh: false, bodySourceNull: false,
      method: 'GET', headers: outbound, signal: ctrl.getController().signal, urlJson,
    }).then(r => this._onFastResp(ctrl, r, startedMs), e => this._onFastErr(ctrl, e));
  }

  // Unified synchronous JIT-compiled fast path for subresource page fetches:
  // handles fresh cache hits, 304 revalidations, and cold fetches with a single
  // cache lookup and zero nested closures.
  tryFastFetch(frame, data, streams, engine, base, navigation) {
    const kind = data.kind;
    if (kind !== 'module' && kind !== 'script' && kind !== 'stylesheet' && kind !== 'font' && kind !== 'image' && kind !== 'fetch' && kind !== 'xhr') return false;
    if (data.policed || data.body || data.stream || data.integrity || data.referer || data.required ||
        data.policy || data.freshFont || data.sourceSite || data.bodySourceNull || data.asker !== undefined ||
        data.imageset || data.upgradeInsecure || (frame.upgradeInsecureRequests && data.url.startsWith('http:')) ||
        (data.method !== undefined && data.method !== 'GET') ||
        (data.headers !== undefined && data.headers.length !== 0) ||
        (data.cache !== undefined && data.cache !== 'default') ||
        frame.serviceWorker) return false;
    if (this._extraKeys.length !== 0 || this.cacheDisabled || this.offline || this.blocked.length !== 0 || this._hasIntercepts) return false;
    const page = this._page;
    const ctx = this._ctx;
    const br = this._browser;
    if (ctx.services || (frame.sandbox && frame.opaque) || br.blockRequest || !ctx.cookies.empty || !ctx.logins.empty) return false;
    const netSt0 = page._netState;
    if (netSt0 === null) return false;
    const url = data.url;
    const origin = frameOrigin(frame);
    if (!origin || origin === 'null' || url.length <= origin.length || url.charCodeAt(origin.length) !== 47 || !url.startsWith(origin)) return false;
    if (url.indexOf('#') >= 0) return false;
    const oInfo = fastOriginInfo(origin);
    if (!oInfo.ok) return false;
    if (!oInfo.trustworthy && prohibitsMixedContent(frame)) return false;
    const mode = data.mode !== undefined ? data.mode : (kind === 'stylesheet' ? 'no-cors' : 'cors');
    const dest = data.dest;
    const prof = fastReqProfile(frame, page, origin, oInfo, kind, mode, dest);
    const resolvedRef = prof.hasSiteRef ? fastSameOriginRef(data.referrer, origin, frame.referrerPolicy, frame._fastReqRef) : null;
    if (resolvedRef === undefined) return false;
    const defaultRef = resolvedRef === frame._fastReqRef;
    const cookies = data.credentials !== 'omit';
    const httpCache = ctx.httpCache;
    let revalidate = null;
    let urlStatus = 1;
    if (httpCache) {
      const cached = httpCache.lookupFastEntry(url, cookies, prof, resolvedRef, defaultRef);
      if (cached !== null) {
        if (!cached.noCache && cached._lifetime !== null) {
          const nowMs = Date.now();
          const dt = nowMs - cached.storedAt;
          const elapsed = (dt > 0 ? dt / 1000 : 0) + cached.age;
          if (elapsed < cached._lifetime) {
            return this._deliverFastCacheHit(page, frame, data, engine, cached, oInfo, prof, defaultRef, resolvedRef, nowMs);
          }
          if (cached.swr !== null && elapsed < cached._lifetime + cached.swr) return false;
        }
        if (cached.status !== 200 || (!cached.etag && !cached.lastModified) || cached.nvs ||
            (kind !== 'module' && kind !== 'script' && kind !== 'stylesheet' && kind !== 'font')) return false;
        revalidate = cached;
      } else {
        urlStatus = checkFastUrl(url, origin.length);
        if (urlStatus === 0) return false;
      }
    } else {
      urlStatus = checkFastUrl(url, origin.length);
      if (urlStatus === 0) return false;
    }
    const canCoalesce = !!httpCache && (kind === 'module' || kind === 'script' || kind === 'stylesheet' || kind === 'font');
    let ck = null;
    if (canCoalesce) {
      ck = cookies ? url : (url + '\0');
      if (httpCache.pending.has(ck)) return false;
    }
    let condOutSuffix = '';
    if (revalidate !== null) {
      if (revalidate._condReqSuffix === undefined) {
        let rs = '', os = '', ws = '';
        if (revalidate.etag) {
          const ej = JSON.stringify(revalidate.etag);
          rs += ',"if-none-match":' + ej;
          os += ',["If-None-Match",' + ej + ']';
          ws += ',"If-None-Match":' + ej;
        }
        if (revalidate.lastModified) {
          const lj = JSON.stringify(revalidate.lastModified);
          rs += ',"if-modified-since":' + lj;
          os += ',["If-Modified-Since",' + lj + ']';
          ws += ',"If-Modified-Since":' + lj;
        }
        revalidate._condReqSuffix = rs + '}';
        revalidate._condOutSuffix = os + ']';
        revalidate._condWireMid = ws;
        revalidate._condWireJson = ws + '}';
      }
      condOutSuffix = revalidate._condOutSuffix;
    }
    const id = (this._idPrefix || (this._idPrefix = page.id + '.')) + (++this._nextId);
    const type = TYPES[kind] ?? 'Other';
    const startedMs = _perfIsDateNow ? Date.now() : performance.now();
    const urlJson = revalidate
      ? (revalidate._urlJson ?? (revalidate._urlJson = JSON.stringify(url)))
      : (urlStatus === 1 ? url : JSON.stringify(url));
    const refJson = resolvedRef ? fastRefJson(resolvedRef) : '';
    if (netSt0 !== '') {
      let fastReqJson;
      if (revalidate !== null) {
        const baseJ = defaultRef ? prof.json : fastReqJsonFor(prof, resolvedRef, refJson);
        fastReqJson = baseJ.slice(0, -1) + revalidate._condReqSuffix;
      } else {
        fastReqJson = defaultRef ? prof.json : fastReqJsonFor(prof, resolvedRef, refJson);
      }
      const initType = kind === 'fetch' || kind === 'xhr' ? 'script' : 'parser';
      const ldr = frame.loaderId;
      let ldrJson;
      if (ldr === frame._fastLoaderVal) ldrJson = frame._fastLoaderJson;
      else { ldrJson = JSON.stringify(ldr); frame._fastLoaderVal = ldr; frame._fastLoaderJson = ldrJson; }
      let docJson;
      if (frame.url === frame._fastDocUrlVal) docJson = frame._fastDocUrlJson;
      else { docJson = JSON.stringify(frame.url); frame._fastDocUrlVal = frame.url; frame._fastDocUrlJson = docJson; }
      if (br.writeFastReqSent) {
        const tsArg = _perfIsDateNow ? startedMs : perfTsStr(startedMs);
        const wtArg = _perfIsDateNow ? startedMs : tsStrOf(Date.now());
        br.writeFastReqSent(netSt0, id, ldrJson, docJson, urlJson, fastReqJson, tsArg, wtArg, initType, type, frame.id);
      } else {
        const startedStr = perfTsStr(startedMs);
        const wtStr = tsStrOf(Date.now());
        br.write('{"sessionId":"' + netSt0 + '","method":"Network.requestWillBeSent","params":{"requestId":"' + id + '","loaderId":' + ldrJson + ',"documentURL":' + docJson + ',"request":{"url":' + quoteUrl(urlJson) + ',"method":"GET","headers":' + fastReqJson + ',"mixedContentType":"none","initialPriority":"High","referrerPolicy":"strict-origin-when-cross-origin","isSameSite":true},"timestamp":' + startedStr + ',"wallTime":' + wtStr + ',"initiator":{"type":"' + initType + '"},"redirectHasExtraInfo":false,"type":"' + type + '","frameId":"' + frame.id + '","hasUserGesture":false}}');
      }
    }
    const ctrl = _fastCtrlPool.length > 0
      ? _fastCtrlPool.pop().reset(this, id, frame, data, streams, engine, base, navigation, kind, url)
      : new FastControl(this, id, frame, data, streams, engine, base, navigation, kind, url);
    ctrl.type = type;
    ctrl.urlJson = urlJson;
    ctrl.dest = dest;
    ctrl.origin = origin;
    ctrl.oInfo = oInfo;
    ctrl.httpCache = httpCache;
    ctrl.fastProf = prof;
    ctrl.resolvedRef = resolvedRef;
    ctrl.refJson = refJson;
    ctrl.reqHeaders = defaultRef ? prof.pairs : null;
    ctrl.revalidate = revalidate;
    ctrl.startedMs = startedMs;
    ctrl.critical = kind === 'stylesheet' || kind === 'image' || kind === 'script' || kind === 'module' || kind === 'font';
    ctrl.keepalive = !!data.keepalive;
    let cf = (urlStatus === 2 ? FC_NORM : 0) | (cookies ? FC_COOKIES : 0) | (defaultRef ? FC_DEF_REF : 0);
    if (ck !== null) {
      ctrl.pending = httpCache.pending;
      ctrl.key = ck;
      ctrl.coalesceSlot = ctrl;
      httpCache.pending.set(ck, ctrl);
    }
    this._inflight.set(id, ctrl);
    if (ctrl.critical) this._criticalCount++;
    frame._activeFetches++;
    streams.set(data.id, ctrl);
    ctrl.asked = _perfIsDateNow ? 0 : roundTenth(performance.now() - startedMs);
    if (transportFetch.directGet) {
      const wantWhole = kind === 'module' || kind === 'script' || kind === 'stylesheet' || kind === 'font';
      const useLoopbackWire = oInfo.isLoopbackHttp;
      const useProfWire = !useLoopbackWire && defaultRef && prof._wireReqHeaders !== null;
      const omitReqHeaders = useLoopbackWire || useProfWire;
      if (useLoopbackWire) cf |= FC_LOOP_WIRE;
      if (useProfWire) cf |= FC_PROF_WIRE;
      ctrl._f = cf;
      const flags = (wantWhole ? 1 : 0) | (omitReqHeaders ? 2 : 0);
      ctrl.reqId = transportFetch.directGet(
        urlJson, ctx.id, prof.outBaseHead, refJson,
        revalidate !== null ? prof.outSecNoClose : prof.outSecTail,
        condOutSuffix, flags, ctrl
      );
    } else {
      let outbound = defaultRef ? prof.outbound : (resolvedRef ? prof.baseOut.concat([['Referer', resolvedRef]], prof.secOut) : prof.baseOut.concat(prof.secOut));
      if (revalidate !== null) {
        if (transportFetch.direct && outbound._json) {
          if (defaultRef && prof._wireReqHeaders) cf |= FC_PROF_WIRE;
          outbound = { _json: (defaultRef ? prof.outJsonNoClose : outbound._json.slice(0, -1)) + condOutSuffix };
        } else {
          const baseOutJson = outbound._json;
          outbound = outbound.slice();
          if (revalidate.etag) outbound.push(['If-None-Match', revalidate.etag]);
          if (revalidate.lastModified) outbound.push(['If-Modified-Since', revalidate.lastModified]);
          if (baseOutJson) outbound._json = (defaultRef ? prof.outJsonNoClose : baseOutJson.slice(0, -1)) + condOutSuffix;
        }
      }
      ctrl._f = cf;
      ctrl.outbound = outbound;
      const qUrl = quoteUrl(urlJson);
      if (transportFetch.direct) {
        const wantWhole = kind === 'module' || kind === 'script' || kind === 'stylesheet' || kind === 'font';
        const omitReqHeaders = (defaultRef || (cf & FC_PROF_WIRE) !== 0) && prof._wireReqHeaders !== null;
        ctrl.reqId = transportFetch.direct(url, {
          contextId: ctx.id, method: 'GET', headers: outbound, urlJson: qUrl,
          whole: wantWhole, omitReqHeaders,
        }, ctrl);
      } else {
        this._sendFastPromise(ctrl, url, ctx.id, outbound, qUrl, startedMs);
      }
    }
    return true;
  }
  _deliverFast200Fallback(ctrl, statusText, list, bytes, ct, mime, ce, cd, serverTiming, proto, endMs, rawLen) {
    const timed = {
      pass: true, readable: true, hops: 0, from: 0, asked: ctrl.asked, headers: endMs, end: endMs,
      encoded: rawLen, decoded: rawLen, kept: 0, protocol: proto, status: 200, mime,
      encoding: ce, server: serverTiming, secure: ctrl.oInfo.isHttps,
    };
    const done = {
      status: 200, statusText, headers: list, url: ctrl.url, bytes, type: ct,
      mime, disposition: cd, redirected: false, crossed: false, cors: false, opaque: false, muted: false, timed,
    };
    ctrl.engine.fetched(ctrl.data.id, this._finishLoadForPage(ctrl.frame, ctrl.data, done, true, undefined));
  }
  _onFast200Whole(ctrl, rawResp) {
    const cf = ctrl._f;
    if ((cf & (FC_SETTLED | FC_ABORTED)) !== 0) return false;
    const list = rawResp.headers;
    if (!list) return false;
    const kind = ctrl.kind;
    if (kind !== 'module' && kind !== 'script' && kind !== 'stylesheet' && kind !== 'font') return false;
    const page = this._page, ctx = this._ctx, br = this._browser, frame = ctrl.frame;
    if (this.offline || this.cacheDisabled || this.blocked.length !== 0 || this._hasIntercepts ||
        br.blockRequest || ctx.services || (frame.sandbox && frame.opaque) ||
        frameOrigin(frame) !== ctrl.origin || !ctx.cookies.empty || !ctx.logins.empty) return false;
    if (!ctrl.oInfo.trustworthy && /^https:/i.test(frame.site || frame.url)) return false;
    if ((cf & FC_NORM) !== 0 && new URL(ctrl.url).href !== ctrl.url) return false;
    const netSt = page._netState;
    if (netSt !== '' && !(netSt && br.writeFastLiveNet)) return false;
    if ((kind === 'script' || kind === 'stylesheet') && (ctrl.data.charset || (frame.charset && frame.charset !== 'UTF-8'))) return false;
    let ct = null, ce = '', ceCount = 0, ceCommas = 0, xcto = '', cd = '', serverTiming = '';
    let ccRaw = null, varyRaw = null, expiresRaw = null, dateRaw = null, ageRaw = null;
    let etag = null, lastModified = null, pragmaRaw = null, nvsRaw = null;
    const llen = list.length;
    for (let i = 0; i < llen; i++) {
      const pair = list[i];
      const lk = lowHdr(pair[0]);
      const lv = pair[1];
      if (lk === 'content-type') {
        if (ct !== null) return false;
        ct = lv;
      } else if (lk === 'cache-control') {
        ccRaw = ccRaw === null ? lv : (ccRaw + ', ' + lv);
      } else if (lk === 'etag') {
        if (etag !== null) return false;
        etag = lv;
      } else if (lk === 'vary') {
        varyRaw = varyRaw === null ? lv : (varyRaw + ', ' + lv);
      } else if (lk === 'date') {
        if (dateRaw !== null) return false;
        dateRaw = lv;
      } else if (lk === 'last-modified') {
        if (lastModified !== null) return false;
        lastModified = lv;
      } else if (lk === 'expires') {
        if (expiresRaw !== null) return false;
        expiresRaw = lv;
      } else if (lk === 'age') {
        if (ageRaw !== null) return false;
        ageRaw = lv;
      } else if (lk === 'content-encoding') {
        if (ceCount > 0) ceCommas++;
        ceCount++;
        for (let p = 0; p < lv.length; p++) {
          if (lv.charCodeAt(p) === 44) ceCommas++;
        }
        if (ceCommas >= 10) return false;
        ce = ce === '' ? lv : (ce + ', ' + lv);
      } else if (lk === 'x-content-type-options') {
        xcto = xcto === '' ? lv : (xcto + ', ' + lv);
      } else if (lk === 'content-disposition') {
        cd = cd === '' ? lv : (cd + ', ' + lv);
      } else if (lk === 'server-timing') {
        serverTiming = serverTiming === '' ? lv : (serverTiming + ', ' + lv);
      } else if (lk === 'pragma') {
        pragmaRaw = pragmaRaw === null ? lv : (pragmaRaw + ', ' + lv);
      } else if (lk === 'no-vary-search') {
        if (nvsRaw !== null) return false;
        nvsRaw = lv;
      } else if (lk === 'clear-site-data' || lk === 'set-cookie' || lk === 'set-cookie2') {
        return false;
      }
    }
    const mf = fastExtractMime(ct || '');
    const mime = mf.mime, charset = mf.charset;
    if ((kind === 'script' || kind === 'stylesheet') && xcto !== '' && isNoSniff(xcto) &&
        !(kind === 'stylesheet' ? mime === 'text/css' : mf.isJs)) return false;
    if ((kind === 'script' || (kind === 'module' && (ctrl.dest === undefined || ctrl.dest === 'script'))) && mf.isBadScriptMime) return false;
    const rawLen = rawResp.rawLen;
    const isBin = kind === 'font' || (kind === 'module' && (ctrl.dest === undefined || ctrl.dest === 'script') && mime === 'application/wasm');
    let bodyHandle = 0;
    if (rawLen >= 256 && typeof Process !== 'undefined' && Process.cacheBody) {
      if (isBin || kind === 'stylesheet') return false;
      if (kind === 'script' && !mf.utf8Ok) return false;
      bodyHandle = rawResp.rawHandle;
    } else if (isBin || kind !== 'module') {
      return false;
    }
    const proto = rawResp.protocol ?? 'http/1.1';
    let reqRawJ = '';
    if (netSt !== '') {
      if (rawResp.requestHeaders && (cf & FC_DEF_REF) !== 0 && (cf & FC_LOOP_WIRE) === 0 && proto !== 'h2') {
        ctrl.fastProf._wireReqHeaders ??= rawResp.requestHeaders;
      }
      reqRawJ = fastWireReqJson(ctrl, rawResp, proto);
      if (reqRawJ === null) return false;
    }
    const statusText = rawResp.statusText;
    const nowMs = Date.now();
    const pNow = _perfIsDateNow ? nowMs : performance.now();
    const endMs = _perfIsDateNow ? (pNow - ctrl.startedMs) : roundTenth(pNow - ctrl.startedMs);
    if (netSt !== '') {
      const ldr = frame.loaderId;
      const ldrJson = ldr === frame._fastLoaderVal ? frame._fastLoaderJson : JSON.stringify(ldr);
      const flags = (rawResp.connectionReused ? 1 : 0) | (ctrl.oInfo.isHttps ? 2 : 0) | (proto === 'h2' ? 4 : 0) | 8 | (proto === 'http/1.0' ? 16 : 0);
      if (!br.writeFastLiveNet(
        netSt, ctrl.id, ldrJson, ctrl.urlJson, reqRawJ, list, ctrl.type, frame.id,
        statusText, mime, charset, flags, rawResp.connectionId ?? 0, rawResp.headerBytes ?? 0,
        _perfIsDateNow ? ctrl.startedMs : perfTsStr(ctrl.startedMs), endMs, _perfIsDateNow ? pNow : perfTsStr(pNow), _perfIsDateNow ? nowMs : nowStrOf(nowMs), rawLen, rawLen
      )) return false;
    }
    ctrl.reqId = -1;
    const bytes = new Buffer(null, rawResp.rawHandle, rawLen);
    let bodyText = '';
    if (bodyHandle > 0) {
      bytes._textHandle = bodyHandle;
    } else {
      bodyText = textOf(bytes, { type: ct || '', kind: 'module', label: undefined, fallback: frame.charset });
      bytes._smallModText = bodyText;
    }
    if (this._hasBodies) this._remember(ctrl.id, bytes, mime);
    let stored = null;
    if (ctrl.httpCache && !this.cacheDisabled) {
      let hb = rawResp.headerBytes || 0;
      if (hb === 0) {
        hb = 17 + statusText.length;
        for (let i = 0; i < llen; i++) hb += list[i][0].length + list[i][1].length + 4;
      }
      const eFlags = (mf.isJs ? 1 : 0) | (mf.isBadScriptMime ? 2 : 0) | ((xcto !== '' && isNoSniff(xcto)) ? 4 : 0) | (mf.utf8Ok ? 8 : 0);
      stored = ctrl.httpCache.storeFast200(
        ctrl.url, statusText, list, ctrl.resolvedRef, ctrl.fastProf, bytes, (cf & FC_COOKIES) !== 0, proto,
        ccRaw, varyRaw, expiresRaw, dateRaw, ageRaw, etag, lastModified, pragmaRaw, nvsRaw, nowMs,
        ctrl.urlJson, rawLen, mime, charset, eFlags, ct || '', ce, serverTiming, hb
      );
      if (stored !== null && ctrl.coalesceSlot) ctrl.shared = stored;
    }
    ctrl.done();
    ctrl.coalesceSlot = null;
    ctrl._f |= FC_SETTLED;
    if (this._inflight.delete(ctrl.id)) {
      if (ctrl.critical) this._criticalCount--;
      frame._activeFetches--;
    }
    if (frame._loaded && !frame._networkIdle) frame.networkChanged();
    if (ctrl.streams.get(ctrl.data.id) === ctrl) ctrl.streams.delete(ctrl.data.id);
    if (ctrl.base === frame.base && ctrl.engine === frame.engine && ctrl.navigation === frame._navigation && ctrl.engine) {
      const eFlags = ctrl.oInfo.isHttps ? 2 : 0;
      if (ctrl.engine.fetchedFast200 &&
          ctrl.engine.fetchedFast200(ctrl.data.id, bodyHandle, eFlags, statusText, ctrl.asked, endMs, endMs, rawLen, rawLen, proto, mime, ce, serverTiming, ctrl.urlJson, list, bodyText)) {
        if (bytes._initialRaw) bytes.dropInitialRaw();
        this._recycleFastCtrl(ctrl);
        return true;
      }
      this._deliverFast200Fallback(ctrl, statusText, list, bytes, ct || '', mime, ce, cd, serverTiming, proto, endMs, rawLen);
    } else if (bytes._initialRaw) {
      bytes.dropInitialRaw();
    }
    this._recycleFastCtrl(ctrl);
    return true;
  }
  _recycleFastCtrl(ctrl) {
    if (_fastCtrlPool.length < 64 && ctrl.ac === null && ctrl.waiting === null && ctrl.pending === null && ctrl.resolve === null) {
      ctrl.net = ctrl.frame = ctrl.data = ctrl.streams = ctrl.engine = ctrl.oInfo = ctrl.httpCache = ctrl.fastProf = null;
      ctrl.resolvedRef = ctrl.reqHeaders = ctrl.request = ctrl.outbound = ctrl.revalidate = ctrl.key = ctrl.shared = ctrl.coalesceSlot = null;
      _fastCtrlPool.push(ctrl);
    }
  }
  _deliverFast304Fallback(ctrl, cached, prevMeta, proto, endMs, bytes) {
    const timed = {
      pass: true, readable: true, hops: 0, from: 0, asked: ctrl.asked, headers: endMs, end: endMs,
      encoded: cached.wireBytes ?? bytes.length, decoded: bytes.length, kept: 2,
      protocol: proto, status: 200, mime: prevMeta.mime,
      encoding: prevMeta.contentEncoding, server: prevMeta.serverTiming, secure: ctrl.oInfo.isHttps,
    };
    const done = {
      status: 200, statusText: cached.statusText, headers: cached.headers, url: ctrl.url, bytes, type: prevMeta.contentType,
      mime: prevMeta.mime, disposition: prevMeta.disposition, redirected: false, crossed: false, cors: false, opaque: false, muted: false, timed,
    };
    ctrl.engine.fetched(ctrl.data.id, this._finishLoadForPage(ctrl.frame, ctrl.data, done, true, undefined));
  }
  _onFast304(ctrl, rawResp) {
    if ((ctrl._f & (FC_SETTLED | FC_ABORTED)) !== 0) return false;
    const cached = ctrl.revalidate;
    if (cached === null) return false;
    const list = rawResp.headers;
    if (!list) return false;
    const kind = ctrl.kind;
    if (kind !== 'module' && kind !== 'script' && kind !== 'stylesheet' && kind !== 'font') return false;
    const page = this._page, ctx = this._ctx, br = this._browser, frame = ctrl.frame;
    if (this.offline || this.cacheDisabled || this.blocked.length !== 0 || this._hasIntercepts ||
        br.blockRequest || ctx.services || (frame.sandbox && frame.opaque) ||
        frameOrigin(frame) !== ctrl.origin || !ctx.cookies.empty || !ctx.logins.empty) return false;
    if (!ctrl.oInfo.trustworthy && /^https:/i.test(frame.site || frame.url)) return false;
    const netSt = page._netState;
    if (netSt !== '' && !(netSt && br.writeFastLiveNet)) return false;
    const prevMeta = entryMeta(cached);
    if (netSt !== '' && prevMeta.dupKey) return false;
    const prevIdx = prevMeta.hdrIdx;
    const llen = list.length;
    let seenMask = 0;
    let ceCount = 0;
    let ceCommas = 0;
    for (let i = 0; i < llen; i++) {
      const pair = list[i];
      const k = pair[0];
      const lk = lowHdr(k);
      if (lk === 'date' || lk === 'connection' || lk === 'keep-alive') continue;
      if (lk === 'clear-site-data' || lk === 'set-cookie' || lk === 'set-cookie2') return false;
      const lv = pair[1];
      if (lk === 'etag') {
        if ((seenMask & 1) !== 0 || lv !== cached.etag) return false;
        seenMask |= 1;
      } else if (lk === 'cache-control') {
        if ((seenMask & 2) !== 0 || lv !== prevMeta.cacheControl) return false;
        seenMask |= 2;
      } else if (lk === 'last-modified') {
        if ((seenMask & 4) !== 0 || lv !== cached.lastModified) return false;
        seenMask |= 4;
      } else if (lk === 'vary') {
        if ((seenMask & 8) !== 0 || lv !== prevMeta.varyRaw) return false;
        seenMask |= 8;
      } else if (lk === 'content-encoding') {
        if (ceCount > 0) ceCommas++;
        ceCount++;
        for (let p = 0; p < lv.length; p++) {
          if (lv.charCodeAt(p) === 44) ceCommas++;
        }
        if (ceCommas >= 10 || ceCount > 1) return false;
        const prev = prevIdx[lk];
        if (typeof prev !== 'string' || prev !== lv) return false;
      } else if (lk === 'expires' || lk === 'age' || lk === 'no-vary-search') {
        return false;
      } else {
        const prev = prevIdx[lk];
        if (typeof prev !== 'string' || prev !== lv) return false;
        for (let j = 0; j < i; j++) {
          const pk = list[j][0];
          if (pk === k || lowHdr(pk) === lk) return false;
        }
      }
    }
    const mime = prevMeta.mime;
    if ((kind === 'script' || kind === 'stylesheet') && prevMeta.nosniff && !(kind === 'stylesheet' ? mime === 'text/css' : prevMeta.isJs)) return false;
    if ((kind === 'script' || (kind === 'module' && (ctrl.dest === undefined || ctrl.dest === 'script'))) && prevMeta.isBadScriptMime) return false;
    if ((kind === 'script' || kind === 'stylesheet') && (ctrl.data.charset || (frame.charset && frame.charset !== 'UTF-8'))) return false;
    const bytes = cached.bytes;
    const isBin = kind === 'font' || (kind === 'module' && (ctrl.dest === undefined || ctrl.dest === 'script') && mime === 'application/wasm');
    let bodyHandle = 0;
    let bodyText = '';
    if (bytes.length >= 256 && typeof Process !== 'undefined' && Process.cacheBody) {
      if (isBin) {
        let h = bytes._binHandle;
        if (h === undefined) {
          h = (bytes._rawHandle > 0 && Process.cacheBodyFromRaw
            ? Process.cacheBodyFromRaw(bytes._rawHandle)
            : Process.cacheBody(bytes.bytes, true)) || -1;
          bytes._binHandle = h;
        }
        if (h <= 0) return false;
        bodyHandle = h;
      } else {
        if (!isUtf8Text(kind, bytes, prevMeta.utf8Ok, prevMeta.contentType)) return false;
        let h = bytes._textHandle;
        if (h === undefined) {
          if (bytes._rawHandle > 0 && kind === 'module') {
            h = bytes._rawHandle;
            bytes._textHandle = h;
          } else {
            return false;
          }
        }
        if (h <= 0) return false;
        bodyHandle = h;
      }
    } else if (isBin) {
      bodyText = bytes.toString('latin1');
    } else if (kind === 'module') {
      let s = bytes._smallModText;
      if (s === undefined) {
        s = textOf(bytes, { type: prevMeta.contentType, kind: 'module', label: undefined, fallback: frame.charset });
        bytes._smallModText = s;
      }
      bodyText = s;
    } else {
      try { bodyText = textOf(bytes, { type: prevMeta.contentType, kind, label: undefined, fallback: frame.charset }); } catch { return false; } // the slow way answers with the error
    }
    const nowMs = Date.now();
    const pNow = _perfIsDateNow ? nowMs : performance.now();
    const endMs = _perfIsDateNow ? (pNow - ctrl.startedMs) : roundTenth(pNow - ctrl.startedMs);
    const proto = rawResp.protocol ?? 'http/1.1';
    if (netSt !== '') {
      const reqRawJ = fastWireReqJson(ctrl, rawResp, proto);
      if (reqRawJ === null) return false;
      const ldr = frame.loaderId;
      const ldrJson = ldr === frame._fastLoaderVal ? frame._fastLoaderJson : JSON.stringify(ldr);
      const flags = (rawResp.connectionReused ? 1 : 0) | (ctrl.oInfo.isHttps ? 2 : 0) | (proto === 'h2' ? 4 : 0) | 8 | (proto === 'http/1.0' ? 16 : 0);
      if (!br.writeFastLiveNet(
        netSt, ctrl.id, ldrJson, ctrl.urlJson, reqRawJ, cached.headers, ctrl.type, frame.id,
        cached.statusText, mime, prevMeta.charset, flags, rawResp.connectionId ?? 0, prevMeta.headerBytes,
        _perfIsDateNow ? ctrl.startedMs : perfTsStr(ctrl.startedMs), endMs, _perfIsDateNow ? pNow : perfTsStr(pNow), _perfIsDateNow ? nowMs : nowStrOf(nowMs), bytes.length, 0
      )) return false;
    }
    ctrl.reqId = -1;
    cached.storedAt = nowMs;
    cached.age = 0;
    if (this._hasBodies) this._remember(ctrl.id, bytes, mime);
    ctrl.shared = cached;
    ctrl.done();
    ctrl.coalesceSlot = null;
    ctrl._f |= FC_SETTLED;
    if (this._inflight.delete(ctrl.id)) {
      if (ctrl.critical) this._criticalCount--;
      frame._activeFetches--;
    }
    if (frame._loaded && !frame._networkIdle) frame.networkChanged();
    if (ctrl.streams.get(ctrl.data.id) === ctrl) ctrl.streams.delete(ctrl.data.id);
    if (ctrl.base === frame.base && ctrl.engine === frame.engine && ctrl.navigation === frame._navigation && ctrl.engine) {
      const encLen = cached.wireBytes !== undefined ? cached.wireBytes : bytes.length;
      if (ctrl.engine.fetchedFast200 &&
          ctrl.engine.fetchedFast200(ctrl.data.id, bodyHandle, 8 | (ctrl.oInfo.isHttps ? 2 : 0), cached.statusText, ctrl.asked, endMs, endMs, encLen, bytes.length, proto, mime, prevMeta.contentEncoding, prevMeta.serverTiming, ctrl.urlJson, cached.headers, bodyText)) {
        this._recycleFastCtrl(ctrl);
        return true;
      }
      this._deliverFast304Fallback(ctrl, cached, prevMeta, proto, endMs, bytes);
    }
    this._recycleFastCtrl(ctrl);
    return true;
  }
  _cancelFast(ctrl) {
    if ((ctrl._f & FC_SETTLED) !== 0) return;
    ctrl._f |= FC_SETTLED;
    ctrl.done();
    ctrl.coalesceSlot = null;
    this._delInflight(ctrl.id);
    ctrl.frame.networkChanged();
    const fail = this._emitLoadFail(this._page, ctrl.url, ctrl.id, ctrl.type, false, 'net::ERR_ABORTED');
    this._deliverFast(ctrl, { error: fail.error, hops: undefined, timed: fail.timed });
  }
  _deliverFast(ctrl, out) {
    if (ctrl.streams.get(ctrl.data.id) === ctrl) ctrl.streams.delete(ctrl.data.id);
    if (ctrl.base === ctrl.frame.base && ctrl.engine === ctrl.frame.engine && ctrl.navigation === ctrl.frame._navigation) {
      ctrl.engine?.fetched(ctrl.data.id, out);
    }
  }
  _onFastErr(ctrl, e) {
    ctrl.reqId = -1;
    if ((ctrl._f & FC_SETTLED) !== 0) return;
    ctrl._f |= FC_SETTLED;
    ctrl.done();
    ctrl.coalesceSlot = null;
    this._delInflight(ctrl.id);
    ctrl.frame.networkChanged();
    const fail = this._emitLoadFail(this._page, ctrl.url, ctrl.id, ctrl.type, false, (ctrl._f & FC_ABORTED) !== 0 ? 'net::ERR_ABORTED' : errorText(e, true));
    this._deliverFast(ctrl, { error: fail.error, hops: undefined, timed: fail.timed });
  }
  _onFastResp(ctrl, r, startedMs) {
    ctrl.reqId = -1;
    if ((ctrl._f & FC_SETTLED) !== 0) {
      if (r.body?.takeWhole) r.body.takeWhole()?.dropInitialRaw?.();
      else r.body?.cancel?.();
      return;
    }
    if ((ctrl._f & FC_ABORTED) !== 0) {
      if (r.body?.takeWhole) r.body.takeWhole()?.dropInitialRaw?.();
      else r.body?.cancel?.();
      this._cancelFast(ctrl);
      return;
    }
    const page = this._page, frame = ctrl.frame;
    if (r.wire) {
      if (!r.wire.rawRequestHeaders && ctrl.fastProf._wireReqHeaders) {
        if (!ctrl.revalidate) r.wire.rawRequestHeaders = ctrl.fastProf._wireReqHeaders;
      } else if (r.wire.rawRequestHeaders && !ctrl.revalidate && (ctrl._f & FC_DEF_REF) !== 0 && r.wire.protocol !== 'h2') {
        ctrl.fastProf._wireReqHeaders ??= r.wire.rawRequestHeaders;
      }
    }
    const done = this._tryFastComplete(page, frame, ctrl, r, ctrl, true);
    if (done === DIRECT_PENDING) return;
    if (done && !(done instanceof Promise)) {
      ctrl._f |= FC_SETTLED;
      ctrl.done();
      ctrl.coalesceSlot = null;
      this._delInflight(ctrl.id);
      frame.networkChanged();
      this._deliverFast(ctrl, this._finishLoadForPage(frame, ctrl.data, done, true, undefined));
      return;
    }
    this._resumeFastFetch(ctrl, r, done, startedMs);
  }
  async _resumeFastFetch(ctrl, r, done, startedMs) {
    const frame = ctrl.frame, data = ctrl.data;
    let res;
    try {
      if (done) {
        res = await done;
      } else {
        this._prepareFastFallback(ctrl, r);
        const resumed = { prep: ctrl, r, coalesceSlot: ctrl.coalesceSlot };
        ctrl.coalesceSlot = null;
        const part = p => {
          if (ctrl.base === frame.base && ctrl.engine === frame.engine && ctrl.navigation === frame._navigation) {
            ctrl.engine?.fetched(data.id, p);
          }
        };
        res = await this._loadSlow(frame, ctrl.id, ctrl.type, startedMs, ctrl.getController(), resumed, {
          ...data, control: ctrl.getController(), part, required: undefined,
          navigation: undefined, loaderId: undefined, requestId: undefined, referer: undefined, bypassWorkers: undefined,
        });
      }
    } finally {
      ctrl._f |= FC_SETTLED;
      ctrl.done();
      ctrl.coalesceSlot = null;
      this._delInflight(ctrl.id);
      frame.networkChanged();
    }
    this._deliverFast(ctrl, this._finishLoadForPage(frame, data, res, true, undefined));
  }

  // Loads a resource for a page: fetches it, drops the host's own fields,
  // decodes text when the page needs text, and keeps binary for fetch/xhr/
  // image/font (and wasm modules). Images carry their size, and scripts
  // follow charset precedence. Everything else goes straight to the page,
  // which are always text.
  // `part` gets the pieces of a response that streams, and `control` the
  // means to abort it.
  async loadForPage(frame, o, { control, part, response, allowCachedBody = false, sourceSite, follow, asker, worker = false, workerObj = null }) {
    // Documents are for the host to load. Their text goes to their own site.
    if (o.kind === 'document' || !Object.hasOwn(TYPES,o.kind)) return {error:'net::ERR_ABORTED'};
    // Without CORS another site gets no more than a form could send it. The page
    // sees to that too, but its process may have been taken over.
    if (o.mode === 'no-cors' || !/^(?:fetch|xhr|eventsource|module)$/.test(o.kind) && o.mode !== 'cors') {
      if (o.method && !/^(?:GET|HEAD|POST)$/.test(o.method)) return {error:'net::ERR_FAILED'};
      if (o.headers?.length) o = {...o, headers:o.headers.filter(([k, v]) => formHeader(o.kind, String(k).toLowerCase(), String(v)))};
    }
    if (o.url.startsWith('blob:')) {
      const blob = await this._page.context.readBlob(asker ?? frame.origin, o, asker === undefined ? frame.originKey : undefined);
      if (!blob.error && blob.body !== undefined &&
          (o.kind === 'script' || o.kind === 'stylesheet' || o.kind === 'module' || o.kind === 'worker' || o.kind === 'eventsource')) {
        const ct = headerLookup(blob.headers ?? [], 'content-type') ?? '';
        const mime = extractMime(ct ? [ct] : [])?.essence ?? '';
        if (!(o.kind === 'module' && (o.dest === undefined || o.dest === 'script') && mime === 'application/wasm')) {
          try {
            blob.body = textOf(bytesOf(blob.body), { type: ct, kind: o.kind, label: o.charset, fallback: frame.charset });
          } catch {
            return { error: 'net::ERR_FAILED' };
          }
        }
      }
      return blob;
    }
    const abort = new AbortController();
    control(abort);
    // Where redirects led, for a page whose policies may have a say in it.
    const hops = o.policed ? [] : undefined;
    const r = response || await this.load(frame, { ...o, control: abort, part, sourceSite, asker, worker, workerObj, navInitiator: undefined, prohibitsMixed: undefined, upgradeInsecure: o.upgradeInsecure ? true : undefined, hops, follow:hops && follow, required:undefined,
      navigation:undefined, loaderId:undefined, requestId:undefined, referer:undefined, bypassWorkers:undefined, // the host's own
      body: o.body && bytesOf(o.body) });
    return this._finishLoadForPage(frame, o, r, allowCachedBody, hops);
  }
  _finishLoadForPage(frame, o, r, allowCachedBody, hops) {
    if (r.error) return { error: r.error, hops, timed: r.timed };
    if (frame.serviceWorker && o.kind === 'worker' && !javascriptMime(r.mime)) {
      if (r.bytes?._initialRaw) r.bytes.dropInitialRaw();
      return {error:'Unsupported script MIME type'};
    }
    if (o.stream) {
      if (r.bytes?._initialRaw) r.bytes.dropInitialRaw();
      return { end: true, timed: r.timed };
    }
    const out = { status: r.status, statusText: r.statusText, timed: r.timed, headers: r.headers, url: r.url, redirected: r.redirected, crossed: r.crossed, hops, cors: r.cors, muted: r.muted, body: '', cookies: this._page.context.cookies.empty ? EMPTY_COOKIES : this._page.context.cookies.forScript(frame.site, () => topSite(this._page, frame)) };
    if (r.opaque) {
      if (r.bytes?._initialRaw) r.bytes.dropInitialRaw();
      return { opaque: true, hops, timed: r.timed };
    }
    if (o.kind === 'prefetch') {
      if (r.bytes?._initialRaw) r.bytes.dropInitialRaw();
      return { ...out, headers: [] }; // only fills the cache
    }
    const isBin = o.kind === 'fetch' || o.kind === 'xhr' || o.kind === 'image' || o.kind === 'font' || (o.kind === 'module' && (o.dest === undefined || o.dest === 'script') && r.mime === 'application/wasm');
    // Text that can't be read fails its own load. Without an answer the page
    // would wait for it for ever.
    try {
      if (o.kind === 'image') {
        out.mime = r.mime;
        [out.width, out.height] = imageSize(r.bytes, r.mime);
      }
      if (allowCachedBody && r.bytes.length >= 256 && typeof Process !== 'undefined' && Process.cacheBody)
        return this._withCachedBody(frame, o, r, out, isBin);
      if (allowCachedBody && r.bytes.length >= 256 && isBin) return this._rawBody(r, out);
      return this._inlineBody(frame, o, r, out, isBin);
    } catch {
      if (r.bytes?._initialRaw) r.bytes.dropInitialRaw();
      return { error: 'net::ERR_FAILED', hops, timed: r.timed };
    }
  }
  _rawBody(r, out) {
    out.raw = 'body';
    out._rawBytes = r.bytes;
    if (r.bytes._initialRaw) {
      void r.bytes.bytes; // read them before they are let go
      r.bytes.dropInitialRaw();
    }
    return out;
  }
  _tryRawBodyHandle(o, r, alwaysUtf8) {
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
  _attachBinBody(out, h, bytes) {
    out._bodyHandle = h;
    out._getBody = () => bytes.toString('latin1');
    out._recache = () => {
      const nh = (bytes._rawHandle > 0 && Process.cacheBodyFromRaw
        ? Process.cacheBodyFromRaw(bytes._rawHandle)
        : Process.cacheBody(bytes.bytes, true)) || -1;
      bytes._binHandle = nh;
      return nh;
    };
    out._onEvict = () => { bytes._binHandle = undefined; };
    return out;
  }
  _attachTextBody(out, h, frame, o, r, alwaysUtf8) {
    const bytes = r.bytes;
    out._bodyHandle = h;
    out._bodyDrop = bytes._initialRaw ? bytes : null;
    out._bodyFallback = { net: this, frame, o, r, alwaysUtf8 };
    return out;
  }
  _recacheTextBody(fb) {
    const nh = this._tryRawBodyHandle(fb.o, fb.r, fb.alwaysUtf8);
    if (nh > 0) fb.r.bytes._textHandle = nh;
    return nh;
  }
  _getTextBody(fb) {
    return textOf(fb.r.bytes, { type: fb.r.type, kind: fb.o.kind, label: fb.o.charset, fallback: fb.frame.charset });
  }
  _withCachedBody(frame, o, r, out, isBin) {
    if (isBin) {
      let h = r.bytes._binHandle;
      if (h === undefined) {
        h = (r.bytes._rawHandle > 0 && Process.cacheBodyFromRaw
          ? Process.cacheBodyFromRaw(r.bytes._rawHandle)
          : Process.cacheBody(r.bytes.bytes, true)) || -1;
        r.bytes._binHandle = h;
      }
      if (h <= 0) return this._rawBody(r, out);
      if (r.bytes._initialRaw) r.bytes.dropInitialRaw();
      return this._attachBinBody(out, h, r.bytes);
    } else {
      const alwaysUtf8 = o.kind === 'module' || o.kind === 'worker' || o.kind === 'eventsource';
      const ih = alwaysUtf8 ? null : inHeader(r.type);
      const canUtf8Handle = alwaysUtf8 ||
        ((o.kind === 'script' || o.kind === 'stylesheet') && !o.charset && (!frame.charset || frame.charset === 'UTF-8') &&
         isUtf8Text(o.kind, r.bytes, ih === null || ih === 'UTF-8', r.type));
      if (canUtf8Handle) {
        let h = r.bytes._textHandle;
        if (h === undefined) {
          h = this._tryRawBodyHandle(o, r, alwaysUtf8);
          if (!h) {
            const text = textOf(r.bytes, { type: r.type, kind: o.kind, label: o.charset, fallback: frame.charset });
            if (r.bytes._initialRaw) r.bytes.dropInitialRaw();
            h = Process.cacheBody(text, false) || -1;
            if (h <= 0) { r.bytes._textHandle = h; out.body = text; return out; }
          }
          r.bytes._textHandle = h;
        }
        if (h > 0) return this._attachTextBody(out, h, frame, o, r, alwaysUtf8);
      }
    }
    return this._inlineBody(frame, o, r, out, isBin);
  }
  _inlineBody(frame, o, r, out, isBin) {
    if (isBin) {
      out.body = r.bytes.toString('latin1');
    } else if (o.kind === 'module' && !o.charset) {
      let s = r.bytes._smallModText;
      if (s === undefined) {
        s = textOf(r.bytes, { type: r.type, kind: 'module', label: undefined, fallback: frame.charset });
        r.bytes._smallModText = s;
      }
      out.body = s;
    } else {
      out.body = textOf(r.bytes, { type: r.type, kind: o.kind, label: o.charset, fallback: frame.charset });
    }
    if (r.bytes?._initialRaw) r.bytes.dropInitialRaw();
    return out;
  }
  text(frame, r, kind) { return textOf(r.bytes, { type: r.type, kind, fallback: frame.charset }); }

  // The byte storage is shared. Each inspecting session owns its eviction
  // order and limits, independently of other clients attached to this tab.
  // Fixed 128-slot ring buffer (KEEP_BODIES === 128) avoids Map & wrapper allocations.
  enableBodies(session, {maxTotalBufferSize = 16 * 1024 * 1024, maxResourceBufferSize = MAX_BODY, enableDurableMessages = false, requestDetails = false}) {
    if (![maxTotalBufferSize, maxResourceBufferSize].every(n => Number.isSafeInteger(n) && n >= 0))
      throw new Error('Invalid response buffer size');
    let cache = this._bodies.get(session);
    if (!cache) {
      cache = {
        ids: new Array(KEEP_BODIES),
        bufs: new Array(KEEP_BODIES),
        mimes: new Array(KEEP_BODIES),
        head: 0, count: 0, size: 0, limit: 0, resource: 0,
      };
    }
    cache.limit = maxTotalBufferSize;
    cache.durable = !!enableDurableMessages;
    if (requestDetails) this._detailing.add(session);
    else this._detailing.delete(session);
    cache.resource = Math.min(maxResourceBufferSize, maxTotalBufferSize);
    this._bodies.set(session, cache);
    this._hasBodies = true;
    this._singleBody = this._bodies.size === 1 ? cache : null;
    if (cache.count > 0) {
      const n = cache.count;
      let w = 0, newSize = 0;
      const nIds = new Array(KEEP_BODIES), nBufs = new Array(KEEP_BODIES), nMimes = new Array(KEEP_BODIES);
      for (let i = 0; i < n; i++) {
        const idx = (cache.head + i) & 127;
        const b = cache.bufs[idx];
        if (b.length > cache.resource) {
          if (b._rawHandle > 0) b.releaseRaw();
        } else {
          nIds[w] = cache.ids[idx];
          nBufs[w] = b;
          nMimes[w] = cache.mimes[idx];
          newSize += b.length;
          w++;
        }
      }
      cache.ids = nIds;
      cache.bufs = nBufs;
      cache.mimes = nMimes;
      cache.head = 0;
      cache.count = w;
      cache.size = newSize;
      this._trim(cache);
    }
  }
  disableBodies(session) {
    this._detailing.delete(session);
    const cache = this._bodies.get(session);
    if (cache) {
      for (let i = 0; i < cache.count; i++) {
        const b = cache.bufs[(cache.head + i) & 127];
        if (b && b._rawHandle > 0) b.releaseRaw();
      }
      this._bodies.delete(session);
    }
    this._hasBodies = this._bodies.size > 0;
    this._singleBody = this._bodies.size === 1 ? this._bodies.values().next().value : null;
  }
  clearBodies() {
    for (const cache of this._bodies.values()) {
      for (let i = 0; i < cache.count; i++) {
        const b = cache.bufs[(cache.head + i) & 127];
        if (b && b._rawHandle > 0) b.releaseRaw();
      }
    }
    this._bodies.clear();
    this._singleBody = null;
    this._hasBodies = false;
  }
  _trim(cache) {
    const bufs = cache.bufs, ids = cache.ids, mimes = cache.mimes;
    let h = cache.head, c = cache.count, sz = cache.size;
    const lim = cache.limit;
    while (c > 0 && sz > lim) {
      const ob = bufs[h];
      if (ob._rawHandle > 0) ob.releaseRaw();
      sz -= ob.length;
      ids[h] = null;
      bufs[h] = null;
      mimes[h] = null;
      h = (h + 1) & 127;
      c--;
    }
    cache.head = h;
    cache.count = c;
    cache.size = sz;
  }
  _rememberOne(cache, id, bytes, mime) {
    const blen = bytes.length;
    if (blen > cache.resource) return;
    if (bytes._rawHandle > 0) bytes.retainRaw();
    const c = cache.count;
    if (c === KEEP_BODIES) {
      const h = cache.head;
      const ob = cache.bufs[h];
      if (ob._rawHandle > 0) ob.releaseRaw();
      cache.size += blen - ob.length;
      cache.ids[h] = id;
      cache.bufs[h] = bytes;
      cache.mimes[h] = mime;
      cache.head = (h + 1) & 127;
    } else {
      const slot = (cache.head + c) & 127;
      cache.ids[slot] = id;
      cache.bufs[slot] = bytes;
      cache.mimes[slot] = mime;
      cache.count = c + 1;
      cache.size += blen;
    }
    if (cache.size > cache.limit) this._trim(cache);
  }
  _remember(id, bytes, mime) {
    const single = this._singleBody;
    if (single !== null) {
      this._rememberOne(single, id, bytes, mime);
      return;
    }
    for (const cache of this._bodies.values()) {
      this._rememberOne(cache, id, bytes, mime);
    }
  }
  // The committed document request uses the loader ID as its request ID.
  committed(loaderId) {
    for (const cache of this._bodies.values()) {
      if (cache.durable) continue;
      let keptBuf = null, keptMime = '';
      for (let i = 0; i < cache.count; i++) {
        const idx = (cache.head + i) & 127;
        const b = cache.bufs[idx];
        if (cache.ids[idx] === loaderId) {
          if (keptBuf && keptBuf._rawHandle > 0) keptBuf.releaseRaw();
          keptBuf = b;
          keptMime = cache.mimes[idx];
        } else if (b && b._rawHandle > 0) {
          b.releaseRaw();
        }
        cache.ids[idx] = null;
        cache.bufs[idx] = null;
        cache.mimes[idx] = null;
      }
      cache.head = 0;
      if (keptBuf !== null) {
        cache.ids[0] = loaderId;
        cache.bufs[0] = keptBuf;
        cache.mimes[0] = keptMime;
        cache.count = 1;
        cache.size = keptBuf.length;
      } else {
        cache.count = 0;
        cache.size = 0;
      }
    }
  }
  body(session, requestId) {
    const cache = this._bodies.get(session);
    if (cache) {
      for (let i = cache.count - 1; i >= 0; i--) {
        const idx = (cache.head + i) & 127;
        if (cache.ids[idx] === requestId) {
          const bytes = cache.bufs[idx], mime = cache.mimes[idx];
          const text = /^text\/|json|javascript|xml/.test(mime) && isValidUtf8(bytes);
          return { body: bytes.toString(text ? 'utf8' : 'base64'), base64Encoded: !text };
        }
      }
    }
    throw new Error('No resource with given identifier found');
  }

  _describe(r, omit, parsedTarget = null) {
    const u = parsedTarget && parsedTarget.href === r.url ? parsedTarget : new URL(r.url);
    const href = u.href;
    const hash = u.hash;
    return {
      url: hash ? href.slice(0, href.length - hash.length) : href, ...(hash ? { urlFragment: hash } : {}), method: r.method, headers: headerObject(r.headers, omit),
      ...(r.body ? { postData: r.body.toString(), hasPostData: true, postDataEntries: [{ bytes: r.body.toString('base64') }] } : {}),
      mixedContentType: 'none', initialPriority: 'High', referrerPolicy: 'strict-origin-when-cross-origin', isSameSite: true,
    };
  }

  // What a request is for, as a page's own records of it say.
  _purpose(frame, kind, dest, initiator, worker) {
    const child = frame.object ? 'object' : 'iframe';
    return {
      destination: kind === 'document' ? (frame.main ? 'document' : child) : destinationOf(kind, dest),
      initiatorType: kind === 'document' ? (frame.main ? null : child) : typeof initiator === 'string' ? initiator.slice(0, 64) : kind === 'worker' ? 'script' : null,
      ...worker && { worker: true },
    };
  }
  // The question before a request, with events of its own and its own stop.
  async _preflight(frame, requestId, url, headers, signal, worker) {
    const page = this._page, id = `${requestId}.preflight${++this._nextId}`, request = { url, method: 'OPTIONS', headers, body: null }, type = 'Preflight';
    const tell = (method, params) => page.emit('Network', 'Network.' + method, { requestId: id, timestamp: performance.now() / 1000, ...params });
    const fail = text => { tell('loadingFailed', { type, errorText: text, canceled: text === 'net::ERR_ABORTED' }); throw Object.assign(new Error(text), { code: text }); };
    const started = performance.now() / 1000;
    tell('requestWillBeSent', { loaderId: frame.loaderId, documentURL: frame.url, request: this._describe(request), wallTime: Date.now() / 1000, initiator: { type: 'preflight', url, requestId }, redirectHasExtraInfo: false,
      type, frameId: frame.id, hasUserGesture: false, ...this._purpose(frame, 'fetch', undefined, null, worker), associatedCookies: [] });
    const client = this._hasIntercepts ? this._intercept(url, type) : null;
    let given = null, list = headers;
    if (client) {
      const verdict = await this._pause(client, `interception-${id}`, request, type, signal, frame, { networkId: id });
      if (verdict.action === 'fail') fail(failureOf(verdict.reason));
      if (verdict.action === 'fulfill') given = verdict.response;
      else if (verdict.request.headers) list = verdict.request.headers;
    }
    let r = null;
    if (!given) {
      try { r = await transportFetch(url, { contextId: page.context.id, method: 'OPTIONS', headers: list, signal }); }
      catch (e) { fail(signal.aborted ? 'net::ERR_ABORTED' : errorText(e, true)); }
      given = { status: r.status, statusText: r.statusText, headers: headersOf(r) };
    }
    const reader = r && this._hasIntercepts ? this._intercept(url, type, 'Response') : null;
    if (reader) {
      const verdict = await this._pause(reader, `interception-${id}-answer`, request, type, signal, frame, { networkId: id, ...answerOf(given) }, { ...given, bytes: Buffer.alloc(0) });
      if (verdict.action === 'fail') { await r.body?.cancel(); fail(failureOf(verdict.reason)); }
      given = { ...given, ...verdict.response };
    }
    await r?.body?.cancel();
    tell('responseReceived', { loaderId: frame.loaderId, type, hasExtraInfo: false, frameId: frame.id, response: this._localResponse(url, given, started, r?.wire) });
    tell('loadingFinished', { encodedDataLength: 0 });
    return { status: given.status, ok: given.status >= 200 && given.status < 300, headers: new Headers(given.headers) };
  }
  _localResponse(url, { status, statusText, headers }, started, wire) {
    const mime = extractMime(headerLookupAll(headers, 'content-type') ?? []);
    return { url, status, statusText, headers: headerObject(headers), mimeType: mime?.essence ?? '', charset: mime?.params.get('charset') ?? '',
      connectionReused: wire?.connectionReused ?? false, connectionId: wire?.connectionId ?? 0, fromDiskCache: false, fromServiceWorker: false, fromPrefetchCache: false,
      encodedDataLength: headers.reduce((n, [k, v]) => n + k.length + v.length + 4, 0), responseTime: Date.now(), protocol: wire?.protocol ?? new URL(url).protocol.slice(0, -1), alternateProtocolUsage: 'unspecifiedReason',
      timing: { requestTime: started, proxyStart: -1, proxyEnd: -1, dnsStart: -1, dnsEnd: -1, connectStart: -1, connectEnd: -1, sslStart: -1, sslEnd: -1, workerStart: -1, workerReady: -1, workerFetchStart: -1, workerRespondWithSettled: -1, sendStart: 0, sendEnd: 0, pushStart: 0, pushEnd: 0, receiveHeadersStart: 0, receiveHeadersEnd: (performance.now() / 1000 - started) * 1000 },
      securityState: url.startsWith('https:') ? 'secure' : 'insecure' };
  }
  // A page or a worker loaded a data: or blob: URL by itself.
  async tellLocal(frame, { url, kind, method = 'GET', initiator }, { worker = false, asker } = {}) {
    if (!this.detailed || !Object.hasOwn(TYPES, kind) || !/^(?:data|blob):/.test(url)) return;
    const page = this._page, requestId = page.id + '.' + (++this._nextId), type = TYPES[kind], started = performance.now() / 1000;
    const tell = (name, params) => page.emit('Network', 'Network.' + name, { requestId, timestamp: performance.now() / 1000, ...params });
    const reading = url.startsWith('data:') ? null : page.context.readBlob(asker ?? frame.origin, { url }, asker === undefined ? frame.originKey : undefined);
    tell('requestWillBeSent', { loaderId: frame.loaderId, documentURL: frame.url, request: this._describe({ url, method: String(method), headers: [], body: null }), wallTime: Date.now() / 1000,
      initiator: { type: 'script' }, redirectHasExtraInfo: false, type, frameId: frame.id, hasUserGesture: false, ...this._purpose(frame, kind, undefined, initiator, worker), associatedCookies: [] });
    const blob = await reading, r = !reading ? fromData(url) : blob.error ? null : { status: 200, statusText: 'OK', headers: blob.headers ?? [], bytes: bytesOf(blob.body ?? '') };
    if (!r) return tell('loadingFailed', { type, errorText: reading ? 'net::ERR_FILE_NOT_FOUND' : 'net::ERR_INVALID_URL', canceled: false });
    const response = this._localResponse(url, r, started);
    tell('responseReceived', { loaderId: frame.loaderId, type, hasExtraInfo: false, frameId: frame.id, response });
    tell('dataReceived', { dataLength: r.bytes.length, encodedDataLength: r.bytes.length });
    this._remember(requestId, r.bytes, response.mimeType);
    tell('loadingFinished', { encodedDataLength: response.encodedDataLength + r.bytes.length });
  }

  // ------------------------------------------------------ Fetch domain
  enableFetch(session, {patterns, handleAuthRequests}) {
    const active = (patterns ?? [{}]).map(p => ({type:p.resourceType, url:globToRegExp(p.urlPattern ?? '*'), stage:p.requestStage ?? 'Request'}));
    this._intercepts.set(session, {session, patterns:active, auth:!!handleAuthRequests});
    this._syncIntercepts();
  }
  _syncIntercepts() { this._hasIntercepts = [...this._intercepts.values()].some(client => client.patterns.length); }
  _intercept(url,type,stage = 'Request') {
    for (const client of this._intercepts.values()) {
      if (client.patterns.some(p => p.stage === stage && (!p.type || p.type === type) && p.url.test(url))) return client;
    }
  }
  _pause(client, requestId, request, type, signal, frame, details, response) {
    const auth = !!details.authChallenge;
    return new Promise(resolve => {
      const cancel = () => done({action:'fail', reason:'Aborted'});
      const done = v => {
        if (this._paused.get(requestId)?.done !== done) return;
        this._paused.delete(requestId);
        signal.removeEventListener?.('abort',cancel);
        resolve(v);
      };
      this._paused.set(requestId, {session:client.session, auth, done, response});
      if (signal.aborted) { cancel(); return; }
      signal.addEventListener('abort', cancel, {once:true});
      const params = {requestId, request:this._describe(request), frameId:frame.id,
        resourceType:type === 'Fetch' ? 'XHR' : type, ...details};
      this._page.browser.send({sessionId:client.session, method:auth ? 'Fetch.authRequired' : 'Fetch.requestPaused', params});
    });
  }
  _resume(session, id, verdict, auth = false) {
    this._held(session, id, auth).done(verdict);
    return {};
  }
  _held(session, id, auth = false) {
    const p = this._paused.get(id);
    if (!p || p.session !== session || p.auth !== auth)
      throw Object.assign(new Error('Invalid InterceptionId.'), {code:-32602});
    return p;
  }
  continueWithAuth(session, {requestId,authChallengeResponse:answer}) {
    if (answer?.response === 'Default' || answer?.response === 'CancelAuth')
      return this._resume(session,requestId,{action:'pass'},true);
    if (answer?.response === 'Retry') return this._resume(session,requestId,{action:'again'},true);
    if (answer?.response !== 'ProvideCredentials' || typeof answer.username !== 'string' || typeof answer.password !== 'string')
      throw new Error('Invalid authChallengeResponse');
    return this._resume(session,requestId,{action:'authorize',value:answer.username + ':' + answer.password},true);
  }
  continueRequest(session,p) {
    const request = {};
    if (p.url) request.url = p.url;
    if (p.method) request.method = p.method;
    if (p.postData !== undefined) request.body = Buffer.from(p.postData, 'base64');
    if (p.headers) {
      // More than one of a name are one with all their values.
      const named = new Map();
      for (const { name, value } of p.headers) if (!/^(host|content-length|connection|cookie)$/i.test(name)) {
        const known = named.get(name.toLowerCase());
        if (known) known[1] += ', ' + value;
        else named.set(name.toLowerCase(), [name, value]);
      }
      request.headers = [...named.values()];
    }
    if (p.cookies !== undefined) request.cookies = String(p.cookies);
    return this._resume(session,p.requestId, { action: 'continue', request });
  }
  // Lets an answer go on to the page, with another status or other headers if they are given.
  continueResponse(session,p) {
    if (!this._held(session,p.requestId).response) throw Object.assign(new Error('Can only continue a response.'), {code:-32602});
    const response = {};
    if (p.responseCode !== undefined) response.status = p.responseCode;
    if (p.responseCode !== undefined || p.responsePhrase !== undefined) response.statusText = p.responsePhrase ?? '';
    if (p.responseHeaders) response.headers = p.responseHeaders.map(h => [h.name, h.value]);
    return this._resume(session,p.requestId, { action: 'continue', ...Object.keys(response).length && { response } });
  }
  // The whole body of an answer that is stopped. It goes on from there.
  async stoppedBody(session,p) {
    const { response } = this._held(session,p.requestId);
    if (!response) throw Object.assign(new Error('Can only get response body on requests captured after headers received.'), {code:-32602});
    response.reading ??= (async () => {
      if (response.bytes) return;
      const parts = [];
      let size = 0;
      for await (const chunk of response.stream.body ?? []) {
        if ((size += chunk.length) > MAX_BODY) throw new Error('The body is too large');
        parts.push(Buffer.from(chunk));
      }
      response.bytes = Buffer.concat(parts);
    })();
    await response.reading;
    return { body: response.bytes.toString('base64'), base64Encoded: true };
  }
  fulfillRequest(session,p) {
    const headers = (p.responseHeaders ?? []).map(h => [h.name, h.value]);
    return this._resume(session,p.requestId, { action: 'fulfill', response: { status: p.responseCode, statusText: p.responsePhrase ?? '', headers, bytes: Buffer.from(p.body ?? '', 'base64'), fulfilled: true } });
  }
  failRequest(session,p) { return this._resume(session,p.requestId, { action: 'fail', reason: p.errorReason }); }
  disableFetch(session) {
    if (!this._intercepts.delete(session)) return;
    this._syncIntercepts();
    for (const p of [...this._paused.values()]) if (p.session === session)
      p.done({action:'continue', request:{}});
  }
}
