const process = {env:{get KS_TOUCH() { return bridge(20); }}};
const performance = {now: Date.now};
const setImmediate = fn => setTimeout(fn, 0);
const now = () => performance.now() / 1000;
const safeDecode = s => { try { return decodeURIComponent(s); } catch { return s; } };
const isBlank = url => /^about:blank(?:[?#]|$)/.test(url);
const trustworthy = url =>
  /^(?:https|file|data|blob|about):|^http:\/\/(?:(?:[^/:]+\.)?localhost\.?|127(?:\.\d+){3}|\[::1\])(?:[:/]|$)/.test(url.replace(/^blob:(?=http)/, ''));
const bytesOf = text => {
  if (text instanceof Buffer) return text;
  if (typeof text !== 'string') throw TypeError('Bytes must be text');
  return Buffer.from(text, 'latin1');
};
const basename = path => path.split('/').pop();
const extname = path => /\.[^.]*$/.exec(basename(path))?.[0] ?? '';
const newId = () => bridge(21);
const transportFetch = fetch;
let handshake;
const subscribe = (name, fn) => { if (name === 'undici:websocket:open') handshake = fn; };
const shaBase64 = (bits, bytes) => bridge(24, bits, btoa(bytes.bytes));
const str = String, embedder = null;
const need = (n, args) => { if (args.length < n) throw TypeError('Missing argument'); };
const needCount = (n, count) => { if (count < n) throw TypeError('Missing argument'); };
const hide = (o, k, v) => Object.defineProperty(o, k, {value:v, writable:true});
const tag = (c, name) => hide(c.prototype, Symbol.toStringTag, name);
const $ = {
  symbol: Symbol,
  encodeText: (name, text) => bridge(29, 0, name, text),
  parseFastHTTP: (s, b) => (b ? bridge(40, 1, s, b) : bridge(40, 0, s)),
  utf8: s => unescape(encodeURIComponent(s)),
  unutf8: b => decodeURIComponent(escape(b)),
};
const domainToASCII = s => bridge(12, 0, s);
const domainToUnicode = s => bridge(12, 1, s);
const nativeDomain = text => toASCIICompat(text, domainToASCII, domainToUnicode);
const K = {ask: (what, o) => { if (what === 'domain') return nativeDomain(o.text); }};
const engines = new Map();
class Process {
  static reserve() { return bridge(32) >= 0; }
  static releaseReserve() { bridge(33); }
  static cacheBody(body, mode = 0) { return bridge(34, mode === true ? 1 : mode === false ? 0 : mode, body); }
  static cacheBodyFromRaw(rawHandle) { return bridge(34, 3, rawHandle); }
  static readCachedExpr(handle) { const raw = bridge(38, handle); return typeof raw === 'string' ? JSON.parse(raw) : null; }
  constructor(program, assets, fromReserved = false) {
    this.id = bridge(5, fromReserved ? 1 : 0);
    this.data = null;
    this.exit = null;
    this._engine = null;
    if (this.id < 0) throw Error('Cannot start page engine');
    engines.set(this.id, this);
  }
  on(name, fn) { this[name] = fn; }
  writeLine(text) { bridge(6, this.id, text); }
  writeJson(obj) { if (bridge(6, this.id, obj) === -9) bridge(6, this.id, JSON.stringify(obj)); }
  writeFetchedCached(handle, headerJson) { return bridge(35, this.id, handle + headerJson) >= 0; }
  writeFetchedCachedObj(handle, env) { return bridge(35, this.id, handle, env); }
  writeFetchedFast200(handle, id, place, flags, statusText, asked, hdrMs, endMs, encoded, decoded, proto, mime, encoding, server, urlJson, headersList, body) {
    return bridge(49, this.id, handle, id, place, flags, statusText, asked, hdrMs, endMs, encoded, decoded, proto, mime, encoding, server, urlJson, headersList, body);
  }
  writeFetchedRaw(headerJson, bytes) {
    if (bytes instanceof EventBytes && bytes.untouched) bridge(60, this.id, headerJson + '\n');
    else bridge(35, this.id, headerJson, bytes.raw ?? bytes.bytes);
  }
  writeCdpExprCached(handle, headerJson) { return bridge(36, this.id, handle + headerJson) >= 0; }
  writeDocumentStream(loaderId, text, end) { return bridge(37, this.id * 4 + (end ? 1 : 0), loaderId + '\n' + text) >= 0; }
  writeDocumentStreamRaw(loaderId, rawBytes, end) { return bridge(37, this.id * 4 + 2 + (end ? 1 : 0), loaderId, rawBytes) >= 0; }
  writeCommitHtmlRaw(headerJson, rawBytes, streaming) { return bridge(39, this.id * 2 + (streaming ? 1 : 0), headerJson, rawBytes) >= 0; }
  kill() { engines.delete(this.id); bridge(7, this.id); }
}
function sceneKey(png) { return atob(bridge(24,256,png)).slice(0,8); }
function sceneAsset() {
  const data = bridge(27);
  if (typeof data !== 'string') throw Error('scene-host Wasm is unavailable');
  return {wasm:Buffer.from(data,'base64'),sha256:hashHex(data)};
}
function scriptHash(text) { return hashHex(btoa($.utf8(text.toWellFormed()))); }
function hashHex(data) {
  const bytes = atob(bridge(24,256,data));
  let hex = '';
  for (let i=0; i<bytes.length; i++) hex += bytes.charCodeAt(i).toString(16).padStart(2,'0');
  return hex;
}
const intlCache = new Map();
const intlRequest = json => {
  const hit = intlCache.get(json);
  if (hit !== undefined) return hit;
  const res = bridge(25, 0, json);
  if (json.length <= 512) {
    if (intlCache.size >= 256) intlCache.clear();
    intlCache.set(json, res);
  }
  return res;
};
const fontCache = new Map();
function answer(network, frame, o, client = frame.engine, asker, worker, workerObj = null) {
  switch (o.what) {
    case 'editing': return {text: bridge(10)};
    case 'cachedFont': return network.loadForPage(frame, { ...o, freshFont:true }, { control() {} });
    case 'load': return network.loadForPage(frame, o, {control() {}, asker, worker, workerObj});
    case 'domain': return nativeDomain(o.text);
    case 'font': {
      const fk = o.cp * 8 + (o.bold ? 1 : 0) + (o.emoji ? 2 : 0) + (o.mono ? 4 : 0);
      let hit = fontCache.get(fk);
      if (hit === undefined) {
        hit = bridge(23, fk) || null;
        if (fontCache.size >= 512) fontCache.clear();
        fontCache.set(fk, hit);
      }
      return hit;
    }
    case 'intl': return nativeIntl(o, intlRequest);
    case 'hash': return {hash:bridge(24, Number(o.bits), btoa($.utf8(o.text)))};
    case 'cryptoCapabilities': return o.query ? { supported: false } : { native: true, keys: !!bridge(26) };
    case 'crypto': {
      if (o.bytes instanceof Buffer) o.args = o.args.map(v => v?.raw ? {bytes:o.bytes} : v);
      if (o.method !== 'digest') return nativeKeyOperation(frame.page.context, client, o);
      const [alg, bytes] = o.args;
      const match = /^sha-(1|256|384|512)$/i.exec(typeof alg === 'string' ? alg : alg.name);
      if (!match) return {error:'NotSupportedError', message:'Unrecognized digest algorithm'};
      const bits = Number(match[1]);
      if (!bytes.bytes) return {value:{z:bridge(24, bits, bytes.z)}};
      const request = JSON.stringify({method:'digest', bits});
      return workOnBytes(frame.page.context, client, request, bytes.bytes).then(made =>
        made ? {value:{z:made.slice(1)}} : {error:'OperationError', message:'Operation failed'});
    }
    case 'encoding': return encodingOf(o.label);
    case 'declared': return inMeta(o.text);
    default: return null;
  }
}

class AbortController {
  constructor() {
    this.callbacks = [];
    this.signal = {aborted:false, addEventListener: (_, fn) => this.callbacks.push(fn)};
  }
  abort() {
    if (this.signal.aborted) return;
    this.signal.aborted = true;
    for (const fn of this.callbacks) fn();
  }
}
class Headers extends Map {
  constructor(init) {
    super();
    if (init) for (const [k, v] of Array.isArray(init) ? init : Object.entries(init)) this.append(k, v);
  }
  set(k, v) { return super.set(k.toLowerCase(), String(v)); }
  append(k, v) { const key = k.toLowerCase(); return super.set(key, this.has(key) ? this.get(key) + ', ' + v : String(v)); }
}

class Buffer {
  constructor(bytes, rawHandle = 0, rawLen = 0) {
    if (rawHandle > 0) {
      this._bytes = null;
      this._rawHandle = rawHandle;
      this._pinCount = 1;
      this._initialRaw = true;
      this.length = rawLen;
    } else {
      this._bytes = bytes;
      this._rawHandle = 0;
      this._pinCount = 0;
      this._initialRaw = false;
      this.length = bytes.length;
    }
    this._textHandle = undefined;
    this._binHandle = undefined;
    this._smallModText = undefined;
  }
  get bytes() {
    if (this._bytes === null) {
      const h = this._rawHandle;
      this._bytes = h > 0 ? bridge(43, h) : '';
    }
    return this._bytes;
  }
  set bytes(v) { this._bytes = v; }
  retainRaw() {
    if (this._rawHandle > 0) {
      this._pinCount++;
      bridge(45, this._rawHandle);
    }
  }
  releaseRaw() {
    if (this._rawHandle > 0) {
      const h = this._rawHandle;
      this._pinCount--;
      if (this._pinCount <= 0) {
        this._rawHandle = 0;
        this._pinCount = 0;
      }
      bridge(46, h);
    }
  }
  dropInitialRaw() {
    if (this._initialRaw) {
      this._initialRaw = false;
      this.releaseRaw();
    }
  }
  static byteLength(text) { return $.utf8(text).length; }
  static alloc(size) { return size === 0 ? EMPTY_BUF : new Buffer('\0'.repeat(size)); }
  static from(text, encoding) {
    if (text instanceof Buffer) return text;
    return new Buffer(encoding === 'base64' ? atob(text) : encoding === 'latin1' ? text : $.utf8(text));
  }
  static concat(parts) {
    const n = parts.length;
    if (n === 1) return parts[0];
    if (n === 0) return EMPTY_BUF;
    if (n === 2) return new Buffer(parts[0].bytes + parts[1].bytes);
    const arr = new Array(n);
    for (let i = 0; i < n; i++) arr[i] = parts[i].bytes;
    return new Buffer(arr.join(''));
  }
  // The host stores immutable bytes as Latin-1, one code unit per byte.
  subarray(start, end) { return new Buffer(this.bytes.slice(start, end)); }
  toString(encoding, start, end) {
    const bytes = start === undefined && end === undefined ? this.bytes : this.bytes.slice(start, end);
    // CDP previews arbitrary request bytes as text. Use replacement
    // characters for malformed UTF-8, leaving the upload bytes intact.
    return encoding === 'base64' ? btoa(bytes) : encoding === 'latin1' ? bytes : bridge(28, 0, 'UTF-8', bytes);
  }
  some(fn) { const s = this.bytes; for (let i = 0; i < s.length; i++) if (fn(s.charCodeAt(i))) return true; return false; }
  readUInt32BE(i) { const s = this.bytes; return s.charCodeAt(i)*16777216 + s.charCodeAt(i+1)*65536 + s.charCodeAt(i+2)*256 + s.charCodeAt(i+3); }
  readUInt32LE(i) { const s = this.bytes; return s.charCodeAt(i) + s.charCodeAt(i+1)*256 + s.charCodeAt(i+2)*65536 + s.charCodeAt(i+3)*16777216; }
  readUInt16LE(i) { const s = this.bytes; return s.charCodeAt(i) + 256*s.charCodeAt(i+1); }
  readUInt16BE(i) { const s = this.bytes; return s.charCodeAt(i)*256 + s.charCodeAt(i+1); }
  readUIntLE(i, n) { const s = this.bytes; let v = 0, m = 1; for (let k = 0; k < n; k++) { v += s.charCodeAt(i + k) * m; m *= 256; } return v; }
}
const EMPTY_BUF = new Buffer('');
// Bytes that a page sent behind a line. Sent on while that event is handled,
// they never become a string here. Who needs them later calls keep(), which
// leaves many bytes in a buffer (`raw`) that the bridge takes as it is.
class EventBytes extends Buffer {
  constructor(length) { super(''); this._bytes = this._kept = null; this.length = length; this.gone = false; }
  get untouched() { return this._bytes === null && this._kept === null && !this.gone; }
  get bytes() {
    if (this._bytes === null) {
      if (this._kept !== null) this._bytes = bridge(65, 0, this._kept);
      else if (this.gone) throw new Error('The bytes of a past event are gone');
      else this._bytes = bridge(61, 0);
    }
    return this._bytes;
  }
  get raw() { return this._kept ?? this.bytes; }
  keep() {
    if (this.length < 65536) void this.bytes;
    else if (this.untouched) this._kept = bridge(64, 0);
  }
}
// As the constructor makes them, which runs much slower.
const eventBytes = length => {
  const b = Object.create(EventBytes.prototype);
  b._bytes = b._kept = null;
  b.length = length;
  b.gone = false;
  return b;
};
const decoderFor = () => null;
class TextDecoder {
  constructor(label = 'utf-8') {
    this.encoding = encodingOf(label);
    if (!this.encoding) throw RangeError('Unsupported encoding');
  }
  decode(bytes, {stream = false} = {}) {
    // The Goose decoder returns the unfinished byte sequence and shift
    // state along with each chunk. Each response owns its own state.
    const raw = typeof bytes.bytes === 'string' ? bytes.bytes : bytes.toString('latin1');
    const decoded = bridge(28, stream ? 2 : 0, this.encoding, raw, this.state || 0);
    if (decoded === null) throw TypeError('Invalid encoded text');
    const text = stream ? decoded[0] : decoded;
    this.state = stream ? decoded[1] : 0;
    const strip = !this.started && this.encoding.startsWith('UTF-');
    this.started = stream && (this.started || text.length > 0);
    return strip && text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
  }
}
const _ctxJsonCache = new Map();
let _lastCtxId = '', _lastCtxJson = '';
const fastCtxJson = contextId => {
  if (contextId === _lastCtxId) return _lastCtxJson;
  let s = _ctxJsonCache.get(contextId);
  if (s === undefined) {
    if (_ctxJsonCache.size >= 32) _ctxJsonCache.clear();
    s = JSON.stringify(contextId);
    _ctxJsonCache.set(contextId, s);
  }
  _lastCtxId = contextId;
  _lastCtxJson = s;
  return s;
};
const requests = new Map();
function fetch(url, {method, headers, signal, body, contextId, bodySourceNull, urlJson, client}) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error('Aborted'));
    let reqJson;
    if (headers && headers._json && !body && !bodySourceNull && typeof contextId === 'string') {
      reqJson = '{"url":' + (urlJson ?? JSON.stringify(url)) + ',"method":"' + method + '","contextId":' + fastCtxJson(contextId) + ',"headers":' + headers._json + '}';
    } else {
      let pairs;
      if (Array.isArray(headers)) {
        pairs = headers;
        for (let i = 0; i < headers.length; i++) {
          if (typeof headers[i][0] !== 'string' || typeof headers[i][1] !== 'string') {
            pairs = headers.map(([k, v]) => [String(k), String(v)]);
            break;
          }
        }
      } else {
        pairs = Object.entries(headers || {}).map(([k, v]) => [String(k), String(v)]);
      }
      reqJson = JSON.stringify({url, method, contextId, bodySourceNull, headers: pairs, client});
    }
    const id = body ? bridge(8, 0, reqJson, body.raw ?? body.bytes) : bridge(8, 0, reqJson);
    if (id < 0) return reject(new Error('Only loopback fixtures are supported'));
    signal.addEventListener('abort', () => bridge(9, id));
    requests.set(id, {resolve, reject});
  });
}
fetch.direct = (url, {method, headers, contextId, urlJson, whole, omitReqHeaders}, onResponse, onError) => {
  let reqJson;
  if (headers && headers._json && typeof contextId === 'string') {
    reqJson = '{"url":' + (urlJson ?? JSON.stringify(url)) + ',"method":"' + method + '","contextId":' + fastCtxJson(contextId) + ',"headers":' + headers._json +
      (whole ? ',"whole":true' : '') + (omitReqHeaders ? ',"omitReqHeaders":true' : '') + '}';
  } else {
    reqJson = JSON.stringify({url, method, contextId, bodySourceNull: false, headers, whole: !!whole, omitReqHeaders: !!omitReqHeaders});
  }
  const id = bridge(8, 0, reqJson);
  if (id < 0) {
    const err = new Error('Only loopback fixtures are supported');
    if (onError) onError(err); else onResponse.onErr(err);
    return -1;
  }
  requests.set(id, onError ? {resolve: onResponse, reject: onError} : onResponse);
  return id;
};
fetch.directGet = (urlJson, contextId, outHead, refJson, outTail, condOutSuffix, flags, ctrl) => {
  const id = bridge(8, flags, urlJson, fastCtxJson(contextId), outHead, refJson, outTail, condOutSuffix);
  if (id < 0) {
    ctrl.onErr(new Error('Only loopback fixtures are supported'));
    return -1;
  }
  requests.set(id, ctrl);
  return id;
};
fetch.cancel = id => {
  if (id >= 0) {
    requests.delete(id);
    bridge(9, id);
  }
};
function fetched(kind, id, text) {
  const pending = requests.get(id);
  if (!pending) return; // cancellation between reads
  requests.delete(id);
  if (kind === 6) {
    const response = typeof text === 'string' ? JSON.parse(text) : text;
    if (response.status === 200) {
      if (response.rawHandle > 0 && pending.onFast200Whole && pending.onFast200Whole(response)) return;
    } else if (response.status === 304) {
      if (response.noBody && pending.onFast304 && pending.onFast304(response)) return;
    }
    const {headers, status, statusText} = response;
    const wire = new HttpWire(response);
    let body;
    if (response.rawHandle > 0) body = new WholeBody(new Buffer(null, response.rawHandle, response.rawLen));
    else if (response.rawB64 !== undefined) body = new WholeBody(Buffer.from(response.rawB64, 'base64'));
    else if (response.noBody) body = emptyBody;
    else body = new HttpBody(id, wire);
    const res = {status, statusText, headers, body, wire, ok:status >= 200 && status < 300};
    if (pending.onResp) pending.onResp(res); else pending.resolve(res);
    return;
  }
  if (kind === 7) {
    const err = Object.assign(new Error('HTTP request failed'), {code:text || 'ECONNREFUSED'});
    return pending.onErr ? pending.onErr(err) : pending.reject(err);
  }
  if (kind === 17 || kind === 19) {
    pending.wire.bytes += text.length;
    if (kind === 19) pending.body._eof = true;
    return pending.resolve({done:false, value:new Buffer(text)});
  }
  if (kind === 20) {
    const s1 = text.indexOf(' ');
    const s2 = text.indexOf(' ', s1 + 1);
    const s3 = text.indexOf(' ', s2 + 1);
    const h = +text.slice(0, s1);
    const len = +text.slice(s1 + 1, s2);
    pending.wire.bytes = s3 < 0 ? +text.slice(s2 + 1) : +text.slice(s2 + 1, s3);
    pending.wire.framing = s3 < 0 ? 0 : +text.slice(s3 + 1);
    pending.body._eof = true;
    return pending.resolve({done:false, value:new Buffer(null, h, len)});
  }
  if (kind === 14) return pending.resolve({done:false, value:Buffer.from(text, 'base64')});
  if (kind === 15) {
    const [bytes, framing] = text.split(' ');
    pending.wire.bytes = Number(bytes);
    pending.wire.framing = Number(framing ?? 0);
    return pending.resolve({done:true});
  }
}

// Share methods across responses. Only CDP ExtraInfo needs the wire text.
class HttpWire {
  constructor(r) {
    this.protocol = r.protocol;
    this.connectionId = r.connectionId;
    this.connectionReused = r.connectionReused;
    this.headerBytes = r.headerBytes ?? 0;
    this.rawRequestHeaders = r.requestHeaders;
    this.rawResponseHeaders = r.headers;
    this.bytes = 0;
    if (r.rawHandle > 0 || r.rawB64 !== undefined) this.bytes = r.rawLen;
    this.framing = 0;
    this.status = r.status;
    this.statusText = r.statusText;
  }
  get headersText() {
    if (this.text !== undefined || this.protocol === 'h2') return this.text;
    let ht = (this.protocol || 'http/1.1').toUpperCase() + ' ' + this.status + ' ' + this.statusText + '\r\n';
    const headers = this.rawResponseHeaders;
    for (let i = 0; i < headers.length; i++) ht += headers[i][0] + ': ' + headers[i][1] + '\r\n';
    this.text = ht + '\r\n';
    return this.text;
  }
  set headersText(value) { this.text = value; }
}

const emptyBody = {
  [Symbol.asyncIterator]() { return this; },
  next() { return Promise.resolve({done:true}); },
  async cancel() {},
  async return() { return {done:true}; },
};
class WholeBody {
  constructor(bytes) { this.whole = bytes; this._eof = false; }
  takeWhole() {
    const bytes = this.whole;
    this.whole = null;
    this._eof = true;
    return bytes;
  }
  [Symbol.asyncIterator]() { return this; }
  next() {
    if (!this.whole) return Promise.resolve({done:true});
    return Promise.resolve({done:false, value:this.takeWhole()});
  }
  async cancel() { this.takeWhole()?.dropInitialRaw(); }
  async return() { await this.cancel(); return {done:true}; }
}
class HttpBody {
  constructor(id, wire) { this.id = id; this.wire = wire; this._eof = false; }
  readDirect(onChunk, onError) {
    if (this._eof) { onChunk({done: true}); return true; }
    requests.set(this.id, {resolve: onChunk, reject: onError, wire: this.wire, body: this});
    if (bridge(22, this.id) < 0) {
      requests.delete(this.id);
      onError(new Error('HTTP stream closed'));
      return false;
    }
    return true;
  }
  [Symbol.asyncIterator]() { return this; }
  next() {
    if (this._eof) return Promise.resolve({done:true});
    return new Promise((resolve, reject) => {
      if (bridge(22, this.id) < 0) return reject(new Error('HTTP stream closed'));
      requests.set(this.id, {resolve, reject, wire:this.wire, body:this});
    });
  }
  async cancel() { if (!this._eof) bridge(9, this.id); }
  async return() { this.cancel(); return {done:true}; }
}

// The native download operation creates the destination directory and
// commits the file in one request. Input paths come from DOM.setFileInputFiles.
const join = (dir, file) => ({dir, file});
const mkdir = async () => {};
async function writeFile({dir, file}, bytes) {
  const failed = bridge(13, 0, JSON.stringify({dir, file}), bytes.bytes);
  if (failed) throw Object.assign(Error('Download failed'), {code:failed === -17 ? 'EEXIST' : 'EIO'});
}
async function readdir(path) {
  const entries = bridge(30, 0, path);
  if (typeof entries !== 'string') throw Error('Cannot read input directory');
  return JSON.parse(entries).map(([name, dir]) => ({
    name, isDirectory: () => dir, isFile: () => !dir,
  }));
}
async function readFile(path) {
  const bytes = bridge(11, 0, path);
  if (typeof bytes !== 'string') throw Object.assign(Error('Cannot read input file'), {code:bytes === -4 ? 'ENOENT' : 'EIO'});
  return atob(bytes);
}

// The transport picks the protocol of a socket by itself.
const socketDispatcher = () => null;
// Page sockets share the native HTTP session. The JS network module still
// decides which cookies and request headers accompany each handshake.
const channels = new Map();
class WebSocket {
  static OPEN = 1;
  readyState = 0;
  extensions = '';
  constructor(url, {headers, protocols}) {
    this.id = bridge(16, 0, JSON.stringify({url, headers, protocols}));
    if (this.id < 0) throw Error('Only loopback WebSockets are supported');
    channels.set(this.id, this);
  }
  send(data) {
    if (typeof data === 'string') bridge(17, this.id, data);
    else bridge(18, this.id, '', data.raw ?? data.bytes);
  }
  close(code = '', reason = '') {
    if (this.readyState >= 2) return;
    this.readyState = 2;
    bridge(19, this.id, code + ' ' + reason);
  }
  dispatch(kind, text) {
    switch (kind) {
      case 9: {
        if (this.readyState !== 0) return;
        const {protocol, headers, status = 101} = JSON.parse(text);
        this.protocol = protocol;
        this.readyState = 1;
        const list = {};
        for (const [name, value] of headers) {
          const key = name.toLowerCase();
          list[key] = key in list || key === 'set-cookie' ? [list[key] ?? [], value].flat() : value;
        }
        handshake({websocket:this, handshakeResponse:{status, headers:list}});
        return;
      }
      case 10: this.onmessage({data:text}); return;
      case 11: this.onmessage({data:new Buffer(text)}); return;
      case 13: this.onerror({message:'WebSocket handshake failed'}); break;
    }
    channels.delete(this.id);
    const closed = text ? JSON.parse(text) : {code:1006, reason:'', wasClean:false};
    // The connection ended without a closing frame.
    if (kind === 12 && !closed.wasClean) this.onerror({message:''});
    this.readyState = 3;
    this.onclose(closed);
  }
}
