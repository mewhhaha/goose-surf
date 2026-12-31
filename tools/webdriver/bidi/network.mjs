// The network module: what pages ask for and get, and clients that have a say
// in it. The host tells of a request with everything there is to it (see
// `requestDetails` in CDP.md), and stops it when an intercept may want it.
// https://w3c.github.io/webdriver-bidi/#module-network
import { randomUUID } from 'node:crypto';
import { boolean, bytes, either, fail, integer, invalid, list, maybe, object, one, places, said, string, unsigned, variant } from './protocol.mjs';
import { cookieOut } from './storage.mjs';

const PHASES = ['beforeRequestSent', 'responseStarted', 'authRequired'];
// As many bytes as all collectors keep together.
const KEPT = 200 * 1024 * 1024;
// Headers are bytes, which CDP has as Latin-1.
const wire = value => value.toString('latin1');
const read = text => said(/^[\0-\xff]*$/.test(text) ? Buffer.from(text, 'latin1') : Buffer.from(text));
// Those of an answer that came more than once are lines of one string.
const headersOut = (headers, apart = true) => Object.entries(headers).flatMap(([name, value]) => (apart ? value.split('\n') : [value.replaceAll('\n', ', ')]).map(it => ({ name, value: read(it) })));
const sizeOf = headers => headers.reduce((size, { name, value }) => size + name.length + (value.type === 'string' ? Buffer.byteLength(value.value) : Buffer.byteLength(value.value, 'base64')) + 4, 2);
const challengesOf = headers => headers.filter(it => /^(?:www|proxy)-authenticate$/i.test(it.name) && it.value.type === 'string').flatMap(({ value: { value } }) => {
  const scheme = /^\s*([!#$%&'*+.^_`|~\w-]+)/.exec(value)?.[1], realm = /\brealm\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^,\s]+))/i.exec(value);
  return scheme ? [{ scheme, realm: realm?.[1]?.replace(/\\(.)/g, '$1') ?? realm?.[2] ?? '' }] : [];
});
const setCookie = ({ name, value, domain, httpOnly, expiry, maxAge, path, sameSite, secure }) =>
  [`${name}=${wire(value)}`, expiry !== undefined && `Expires=${expiry}`, maxAge !== undefined && `Max-Age=${maxAge}`, domain !== undefined && `Domain=${domain}`, path !== undefined && `Path=${path}`,
    secure && 'Secure', httpOnly && 'HttpOnly', sameSite !== undefined && `SameSite=${sameSite[0].toUpperCase()}${sameSite.slice(1)}`].filter(Boolean).join(';');

export class NetworkModule {
  // The requests under way, by id.
  #requests = new Map();
  #intercepts = new Map();
  #collectors = new Map();
  // What was collected, by request and type, oldest first.
  #data = new Map();
  #headers = { all: [], userContexts: new Map(), tabs: new Map() };
  #bypass = { all: false, tabs: new Map() };
  constructor(bidi) { this.bidi = bidi; }
  prepare(tab) {
    const headers = this.#headersOf(tab);
    tab.stops = this.#wanted(tab);
    return Promise.all([
      tab.send('Network.enable', { requestDetails: true, enableDurableMessages: true }),
      headers && tab.send('Network.setExtraHTTPHeaders', { headers }), this.#bypassed(tab) && tab.send('Network.setCacheDisabled', { cacheDisabled: true }),
      tab.stops && tab.send('Fetch.enable', tab.stops),
    ]);
  }

  // ---------------------------------------------------------------- events
  heard(tab, method, p) {
    if (method === 'Network.requestWillBeSent') return this.#asked(tab, p);
    const it = this.#requests.get(p.networkId ?? p.requestId);
    switch (method) {
      case 'Fetch.requestPaused': return this.#stopped(tab, it, p);
      case 'Fetch.authRequired': return this.#challenged(tab, it, p);
      case 'Network.requestServedFromCache': if (it) it.cached = true; break;
      case 'Network.requestWillBeSentExtraInfo': if (it) it.sent = headersOut(p.headers, false); break;
      case 'Network.responseReceivedExtraInfo': if (it) it.extra = p; break;
      case 'Network.responseReceived': if (it) this.#answered(it, p.response); break;
      case 'Network.dataReceived': if (it) { it.size += p.dataLength; it.encoded += p.encodedDataLength; } break;
      case 'Network.loadingFinished': if (it) this.#finished(it); break;
      case 'Network.loadingFailed': if (it) this.#failed(it, p.errorText || p.blockedReason || 'net::ERR_FAILED'); break;
    }
  }
  detached(tab) { for (const it of [...this.#requests.values()]) if (it.tab === tab) this.#drop(it); }
  #asked(tab, p) {
    let it = this.#requests.get(p.requestId);
    if (it && p.redirectResponse) {
      this.#answered(it, p.redirectResponse);
      this.#complete(it);
      it.redirects++;
    } else {
      it = { id: p.requestId, tab, redirects: 0, frame: p.worker ? null : p.frameId, navigation: p.type === 'Document' ? p.loaderId : null };
      this.#requests.set(it.id, it);
    }
    const { request } = p, headers = headersOut(request.headers, false), body = request.postDataEntries && Buffer.concat(request.postDataEntries.map(entry => Buffer.from(entry.bytes, 'base64')));
    // The time that the host counts from.
    const origin = p.wallTime * 1000 - p.timestamp * 1000;
    Object.assign(it, {
      cached: false, sent: null, extra: null, size: 0, encoded: 0, answer: null, started: false, challenged: false, waits: false, stop: null, initiator: p.initiator.type, origin, began: p.timestamp * 1000,
      cookies: p.associatedCookies.map(({ cookie }) => cookieOut(cookie)), destination: p.destination, initiatorType: p.initiatorType,
      url: request.url + (request.urlFragment ?? ''), method: request.method, headers, bodySize: body?.length ?? 0,
    });
    this.#collect(it, 'request', body);
    this.#collect(it, 'response');
    // Whether an intercept holds it is only known once it stops.
    if (tab.stops?.patterns.some(pattern => pattern.requestStage === 'Request') && this.#holders('beforeRequestSent', it).length) it.waits = true;
    else this.#tell('beforeRequestSent', it, { initiator: { type: it.initiator } });
  }
  #stopped(tab, it, p) {
    const phase = p.responseStatusCode === undefined ? 'beforeRequestSent' : 'responseStarted', holders = it ? this.#holders(phase, it) : [];
    if (phase === 'responseStarted' && it) {
      this.#release(it);
      it.answer = this.#answerOf(it, { ...p, responseHeaders: p.responseHeaders });
    }
    if (!holders.length || phase === 'beforeRequestSent' && !it.waits) {
      if (it) this.#release(it);
      return void tab.send(phase === 'beforeRequestSent' ? 'Fetch.continueRequest' : 'Fetch.continueResponse', { requestId: p.requestId }).catch(() => {});
    }
    it.waits = false;
    it.stop = { phase, id: p.requestId };
    if (phase === 'beforeRequestSent') this.#tell(phase, it, { initiator: { type: it.initiator } }, holders);
    else { it.started = true; this.#tell(phase, it, { response: it.answer }, holders); }
  }
  #challenged(tab, it, p) {
    const pass = () => { tab.send('Fetch.continueWithAuth', { requestId: p.requestId, authChallengeResponse: { response: 'CancelAuth' } }).catch(() => {}); };
    if (!it) return pass();
    this.#release(it);
    it.answer = this.#answerOf(it, p);
    this.#tell('responseStarted', it, { response: it.answer });
    const holders = this.#holders('authRequired', it);
    it.started = it.challenged = true;
    if (holders.length) it.stop = { phase: 'authRequired', id: p.requestId };
    this.#tell('authRequired', it, { response: it.answer }, holders);
    if (!holders.length) pass();
  }
  #answered(it, response) {
    this.#release(it);
    const headers = it.extra ? headersOut(it.extra.headers) : headersOut(response.headers), status = it.extra?.statusCode ?? response.status;
    it.answer = {
      url: it.url, protocol: response.protocol, status, statusText: status === response.status ? response.statusText : 'Not Modified', fromCache: it.cached || response.fromDiskCache, headers, mimeType: response.mimeType,
      bytesReceived: 0, headersSize: sizeOf(headers), bodySize: 0, content: { size: 0 }, ...(status === 401 || status === 407) && { authChallenges: challengesOf(headers) },
    };
    it.answeredAt = response.timing ? (response.timing.requestTime * 1000 + response.timing.receiveHeadersEnd) : 0;
    if (!it.started) this.#tell('responseStarted', it, { response: it.answer });
    it.started = true;
    if (!it.challenged && it.answer.authChallenges?.some(({ scheme }) => /^basic$/i.test(scheme))) this.#tell('authRequired', it, { response: it.answer });
  }
  // The answer as the host tells of it at a stop, before there is more.
  #answerOf(it, { responseStatusCode: status, responseStatusText: statusText, responseHeaders }) {
    const headers = responseHeaders.map(({ name, value }) => ({ name, value: read(value) })), type = headers.find(({ name }) => /^content-type$/i.test(name))?.value.value ?? '';
    it.answeredAt = performance.timeOrigin + performance.now() - it.origin;
    return {
      url: it.url, protocol: 'http/1.1', status, statusText, fromCache: it.cached, headers, mimeType: type.split(';')[0].trim().toLowerCase(), bytesReceived: 0, headersSize: sizeOf(headers), bodySize: 0, content: { size: 0 },
      ...(status === 401 || status === 407) && { authChallenges: challengesOf(headers) },
    };
  }
  #complete(it) {
    const { answer } = it, bodySize = it.cached ? 0 : it.encoded;
    it.endedAt = performance.timeOrigin + performance.now() - it.origin;
    this.#tell('responseCompleted', it, { response: { ...answer, bodySize, bytesReceived: it.cached ? 0 : answer.headersSize + bodySize, content: { size: it.size } } });
  }
  #finished(it) {
    if (it.answer) this.#complete(it);
    this.#requests.delete(it.id);
    const data = this.#data.get(`${it.id} response`);
    if (data) this.#fill(data, it.tab.send('Network.getResponseBody', { requestId: it.id }).then(({ body, base64Encoded }) => Buffer.from(body, base64Encoded ? 'base64' : 'utf8'), () => null));
  }
  #failed(it, errorText) {
    this.#release(it);
    this.#tell('fetchError', it, { errorText });
    this.#drop(it);
  }
  #drop(it) {
    this.#requests.delete(it.id);
    const data = this.#data.get(`${it.id} response`);
    if (data && !data.known) this.#fill(data, null);
  }
  // One that was to stop but never did is told of when it goes on.
  #release(it) {
    if (!it.waits) return;
    it.waits = false;
    this.#tell('beforeRequestSent', it, { initiator: { type: it.initiator } });
  }
  #tell(phase, it, more, holders = []) {
    const { tab } = it, headers = it.sent ?? it.headers;
    this.bidi.emit(`network.${phase}`, {
      context: it.frame, isBlocked: holders.length > 0, navigation: it.navigation, redirectCount: it.redirects, timestamp: Date.now(), userContext: tab.userContext, ...holders.length && { intercepts: holders },
      request: {
        request: it.id, url: it.url, method: it.method, headers, cookies: it.cookies, headersSize: sizeOf(headers), bodySize: it.bodySize, destination: it.destination, initiatorType: it.initiatorType,
        timings: {
          timeOrigin: it.origin, requestTime: it.began, redirectStart: 0, redirectEnd: 0, fetchStart: it.began, dnsStart: 0, dnsEnd: 0, connectStart: 0, connectEnd: 0, tlsStart: 0,
          requestStart: it.answer ? it.began : 0, responseStart: it.answer ? it.answeredAt : 0, responseEnd: phase === 'responseCompleted' ? it.endedAt : 0,
        },
      }, ...more,
    }, tab);
  }

  // ------------------------------------------------------------ intercepts
  // Those that hold a request at a phase. One only does so for a client that
  // hears of the phase.
  #holders(phase, it) {
    if (!this.bidi.subscribed(`network.${phase}`, it.tab)) return [];
    const url = new URL(it.url);
    return [...this.#intercepts].filter(([, { phases, tabs, patterns }]) => phases.has(phase) && (!tabs || tabs.has(it.tab.id)) && (!patterns.length || patterns.some(pattern => matches(pattern, url)))).map(([id]) => id);
  }
  // At which points the requests of a page have to stop.
  #wanted(tab) {
    const phases = new Set([...this.#intercepts.values()].filter(({ tabs }) => !tabs || tabs.has(tab.id)).flatMap(it => [...it.phases]));
    if (!phases.size && !tab.stops) return null;
    return { patterns: [...phases].filter(phase => phase !== 'authRequired').map(phase => ({ requestStage: phase === 'beforeRequestSent' ? 'Request' : 'Response' })).concat(phases.has('authRequired') ? [{ requestStage: 'Response' }] : []), handleAuthRequests: phases.has('authRequired') };
  }
  #arm() {
    return Promise.all(this.bidi.tabs.map(async tab => {
      const stops = this.#wanted(tab);
      if (!stops || JSON.stringify(stops) === JSON.stringify(tab.stops)) return;
      await tab.send('Fetch.enable', stops).catch(() => {});
      tab.stops = stops;
    }));
  }
  async addIntercept({ phases, contexts, urlPatterns = [] }) {
    const intercept = randomUUID();
    this.#intercepts.set(intercept, { phases: new Set(phases), tabs: contexts && new Set(contexts.map(id => this.bidi.top(id).id)), patterns: urlPatterns.map(parsePattern) });
    await this.#arm();
    return { intercept };
  }
  async removeIntercept({ intercept }) {
    if (!this.#intercepts.delete(intercept)) fail('no such intercept', `there is no intercept ${intercept}`);
    await this.#arm();
  }
  #held(id, ...phases) {
    const it = this.#requests.get(id);
    if (!it?.stop) fail('no such request', `no request ${id} is blocked`);
    if (!phases.includes(it.stop.phase)) throw invalid(`the request ${id} is blocked in the phase ${it.stop.phase}`);
    return it;
  }
  #resume(it, method, params) {
    const { id } = it.stop;
    it.stop = null;
    return it.tab.send(`Fetch.${method}`, { requestId: id, ...params });
  }
  async continueRequest({ request, body, cookies, headers, method, url }) {
    const it = this.#held(request, 'beforeRequestSent');
    let sent;
    if (headers) {
      it.headers = headers.map(({ name, value }) => ({ name, value: said(value) }));
      sent = headers.filter(({ name }) => /^cookie$/i.test(name)).map(({ value }) => wire(value)).join('; ');
    }
    if (cookies) sent = cookies.map(({ name, value }) => `${name}=${wire(value)}`).join('; ');
    // Of the cookies there are, those that the request still names.
    if (sent !== undefined) it.cookies = it.cookies.filter(({ name }) => sent.split(/; */).some(pair => pair.split('=')[0].trim() === name));
    if (method !== undefined) it.method = method;
    if (url !== undefined) it.url = url;
    if (body) { it.bodySize = body.length; this.#collect(it, 'request', body); }
    await this.#resume(it, 'continueRequest', {
      method, url, postData: body?.toString('base64'), cookies: sent, headers: headers?.map(({ name, value }) => ({ name, value: wire(value) })),
    });
  }
  // The headers of an answer that a client changed, or undefined.
  #headersFor(it, headers, cookies) {
    if (!headers && !cookies) return undefined;
    const base = headers ? headers.map(({ name, value }) => ({ name, value: wire(value) }))
      : (it.answer?.headers ?? []).filter(({ name }) => !/^set-cookie$/i.test(name)).map(({ name, value }) => ({ name, value: wire(Buffer.from(value.value, value.type === 'string' ? 'utf8' : 'base64')) }));
    return [...base, ...(cookies ?? []).map(cookie => ({ name: 'Set-Cookie', value: setCookie(cookie) }))];
  }
  async continueResponse({ request, cookies, credentials, headers, reasonPhrase, statusCode }) {
    const it = this.#held(request, 'responseStarted', 'authRequired');
    if (it.stop.phase === 'authRequired') return this.#authorize(it, credentials);
    if (credentials) throw invalid('credentials are for a request that is blocked in the phase authRequired');
    await this.#resume(it, 'continueResponse', { responseHeaders: this.#headersFor(it, headers, cookies), ...this.#status(it, statusCode, reasonPhrase) });
  }
  #status(it, statusCode, reasonPhrase) {
    return statusCode === undefined && reasonPhrase === undefined ? {} : { responseCode: statusCode ?? it.answer.status, responsePhrase: reasonPhrase ?? it.answer.statusText };
  }
  async #authorize(it, credentials) {
    it.started = it.challenged = false;
    await this.#resume(it, 'continueWithAuth', { authChallengeResponse: credentials ? { response: 'ProvideCredentials', username: credentials.username, password: credentials.password } : { response: 'Retry' } });
  }
  async continueWithAuth({ request, action, credentials }) {
    const it = this.#held(request, 'authRequired');
    if (action === 'provideCredentials') await this.#authorize(it, credentials);
    else await this.#resume(it, 'continueWithAuth', { authChallengeResponse: { response: action === 'cancel' ? 'CancelAuth' : 'Default' } });
  }
  async failRequest({ request }) { await this.#resume(this.#held(request, 'beforeRequestSent', 'responseStarted'), 'failRequest', { errorReason: 'Failed' }); }
  async provideResponse({ request, body, cookies, headers, reasonPhrase, statusCode }) {
    const it = this.#held(request, ...PHASES);
    if (it.stop.phase === 'authRequired') return this.#authorize(it);
    const responseHeaders = this.#headersFor(it, headers, cookies);
    if (it.stop.phase === 'responseStarted' && !body) return void await this.#resume(it, 'continueResponse', { responseHeaders, ...this.#status(it, statusCode, reasonPhrase) });
    await this.#resume(it, 'fulfillRequest', {
      responseCode: statusCode ?? it.answer?.status ?? 200, responsePhrase: reasonPhrase ?? it.answer?.statusText ?? '', body: (body ?? Buffer.alloc(0)).toString('base64'),
      responseHeaders: responseHeaders ?? (it.answer ? this.#headersFor(it, undefined, []) : []),
    });
  }

  // ------------------------------------------------------------ collectors
  #collect(it, type, body) {
    const collectors = [...this.#collectors].filter(([, c]) => c.dataTypes.has(type) && (!c.tabs && !c.userContexts || c.tabs?.has(it.tab.id) || c.userContexts?.has(it.tab.userContext))).map(([id]) => id);
    const key = `${it.id} ${type}`;
    if (type === 'request' && !body || !collectors.length) return;
    if (this.#data.has(key) && type === 'response') return;
    const data = { key, collectors: new Set(this.#data.get(key)?.collectors ?? collectors), bytes: null, known: false };
    data.ready = new Promise(resolve => { data.done = resolve; });
    this.#data.set(key, data);
    if (body) this.#fill(data, body);
  }
  // A collector has nothing of what is larger than it takes. The oldest goes
  // first when all of it is too much.
  async #fill(data, body) {
    data.known = true;
    data.bytes = await body;
    if (data.bytes) for (const id of data.collectors) if (data.bytes.length > (this.#collectors.get(id)?.most ?? 0)) data.collectors.delete(id);
    if (!data.collectors.size) this.#data.delete(data.key);
    let size = [...this.#data.values()].reduce((sum, it) => sum + (it.bytes?.length ?? 0), 0);
    for (const it of this.#data.values()) {
      if (size <= KEPT) break;
      size -= it.bytes?.length ?? 0;
      if (it !== data) it.bytes = null;
    }
    data.done();
  }
  addDataCollector({ dataTypes, maxEncodedDataSize, contexts, userContexts }) {
    for (const id of userContexts ?? []) this.bidi.browser.userContext(id);
    const collector = randomUUID();
    this.#collectors.set(collector, { dataTypes: new Set(dataTypes), most: maxEncodedDataSize, tabs: contexts && new Set(contexts.map(id => this.bidi.top(id).id)), userContexts: userContexts && new Set(userContexts) });
    return { collector };
  }
  removeDataCollector({ collector }) {
    if (!this.#collectors.delete(collector)) fail('no such network collector', `there is no collector ${collector}`);
    for (const data of [...this.#data.values()]) this.#disown(data, collector);
  }
  #disown(data, collector) {
    data.collectors.delete(collector);
    if (!data.collectors.size) this.#data.delete(data.key);
  }
  #collected({ request, dataType, collector }) {
    if (collector !== undefined && !this.#collectors.has(collector)) fail('no such network collector', `there is no collector ${collector}`);
    const data = this.#data.get(`${request} ${dataType}`);
    if (!data || collector !== undefined && !data.collectors.has(collector)) fail('no such network data', `nothing was collected of the ${dataType} of ${request}`);
    return data;
  }
  async getData(params) {
    if (params.disown && params.collector === undefined) throw invalid('disown needs a collector');
    await this.#collected(params).ready;
    const data = this.#collected(params);
    if (!data.bytes) fail('unavailable network data', `the ${params.dataType} of ${params.request} is gone`);
    if (params.disown) this.#disown(data, params.collector);
    return { bytes: said(data.bytes) };
  }
  disownData(params) { this.#disown(this.#collected(params), params.collector); }

  // ------------------------------------------------------ headers and cache
  // What a page adds to its requests, nearest last. A header has one value.
  #headersOf(tab) {
    const headers = new Map();
    for (const list of [this.#headers.all, this.#headers.userContexts.get(tab.userContext), this.#headers.tabs.get(tab.id)]) for (const { name, value } of list ?? []) headers.set(name.toLowerCase(), [name, wire(value)]);
    return headers.size ? Object.fromEntries(headers.values()) : null;
  }
  async setExtraHeaders({ headers, contexts, userContexts }) {
    const tabs = contexts?.map(id => this.bidi.top(id));
    for (const id of userContexts ?? []) this.bidi.browser.userContext(id);
    for (const tab of tabs ?? []) this.#headers.tabs.set(tab.id, headers);
    for (const id of userContexts ?? []) this.#headers.userContexts.set(id, headers);
    if (!tabs && !userContexts) this.#headers.all = headers;
    await Promise.all((tabs ?? this.bidi.tabs).map(tab => tab.send('Network.setExtraHTTPHeaders', { headers: this.#headersOf(tab) ?? {} })));
  }
  #bypassed(tab) { return this.#bypass.tabs.get(tab.id) ?? this.#bypass.all; }
  async setCacheBehavior({ cacheBehavior, contexts }) {
    const tabs = contexts?.map(id => this.bidi.top(id));
    if (tabs) for (const tab of tabs) this.#bypass.tabs.set(tab.id, cacheBehavior === 'bypass');
    else this.#bypass = { all: cacheBehavior === 'bypass', tabs: new Map() };
    await Promise.all((tabs ?? this.bidi.tabs).map(tab => tab.send('Network.setCacheDisabled', { cacheDisabled: this.#bypassed(tab) })));
  }
}

// ------------------------------------------------------------- URL patterns
// https://w3c.github.io/webdriver-bidi/#parse-url-pattern
const literal = text => {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    if ('(){}*'.includes(text[i])) throw invalid(`the pattern ${text} has a ${text[i]} with no backslash before it`);
    if (text[i] === '\\' && ++i === text.length) throw invalid(`the pattern ${text} ends in a backslash`);
    out += text[i];
  }
  return out;
};
function parsePattern(pattern) {
  let href, has = { protocol: true, hostname: true, port: true, pathname: true, search: true };
  if (pattern.type === 'string') href = literal(pattern.pattern);
  else {
    const part = Object.fromEntries(Object.keys(has).filter(key => pattern[key] !== undefined).map(key => [key, literal(pattern[key])]));
    const { protocol = 'http', hostname = 'placeholder', port, pathname, search } = part;
    has = part;
    for (const key of ['protocol', 'hostname', 'port']) if (part[key] === '') throw invalid(`the ${key} of a pattern is empty`);
    if (!/^[a-z\d+.-]+$/i.test(protocol)) throw invalid(`${protocol} is not a protocol`);
    if (/[/?#]/.test(hostname) || /:/.test(hostname.replace(/\[[^\]]*\]/g, ''))) throw invalid(`${hostname} is not a host name`);
    if (part.hostname !== undefined && /^file$/i.test(protocol)) throw invalid('a file: URL has no host name');
    if (port !== undefined && !/^\d+$/.test(port)) throw invalid(`${port} is not a port`);
    if (/[?#]/.test(pathname ?? '')) throw invalid(`${pathname} is not a path`);
    if (/#/.test(search ?? '')) throw invalid(`${search} is not a query`);
    href = `${protocol}:${/^(?:https?|wss?|ftp|file)$/i.test(protocol) ? '//' : ''}${/^file$/i.test(protocol) ? '' : hostname}${port === undefined ? '' : `:${port}`}${pathname === undefined ? '' : pathname.replace(/^\/?/, '/')}${search === undefined ? '' : search.replace(/^\??/, '?')}`;
  }
  if (!URL.canParse(href)) throw invalid(`${href} is not a URL`);
  const url = new URL(href);
  return Object.keys(has).map(key => [key, url[key]]);
}
const matches = (pattern, url) => pattern.every(([key, value]) => url[key] === value);

// ---------------------------------------------------------------- commands
const TOKEN = /^[!#$%&'*+.^_`|~\w-]+$/;
const token = (value, name) => TOKEN.test(string(value, name)) ? value : (() => { throw invalid(`${name} is not a token`); })();
const headerValue = (value, name) => {
  const read = bytes(value, name);
  if (/[\0\r\n]|^[ \t]|[ \t]$/.test(wire(read))) throw invalid(`${name} is not the value of a header`);
  return read;
};
const header = object({ name: token, value: headerValue });
const cookie = object({ name: string, value: bytes });
const setCookieHeader = object({
  name: string, value: bytes, domain: maybe(string), httpOnly: maybe(boolean), expiry: maybe(string), maxAge: maybe(integer()), path: maybe(string), sameSite: maybe(one('strict', 'lax', 'none', 'default')), secure: maybe(boolean),
});
const credentials = variant('type', { password: { username: string, password: string } });
const address = (value, name) => URL.canParse(string(value, name)) ? new URL(value).href : (() => { throw invalid(`${name} is not a URL`); })();
const urlPattern = variant('type', { pattern: { protocol: maybe(string), hostname: maybe(string), port: maybe(string), pathname: maybe(string), search: maybe(string) }, string: { pattern: string } });
const answer = { request: string, cookies: maybe(list(setCookieHeader)), headers: maybe(list(header)), reasonPhrase: maybe(string), statusCode: maybe(unsigned) };
const dataType = one('request', 'response');
export default {
  'network.addDataCollector': { params: { dataTypes: list(dataType, 1), maxEncodedDataSize: integer(1, KEPT), collectorType: maybe(one('blob')), ...places }, run: (bidi, params) => bidi.network.addDataCollector(either(params)) },
  'network.addIntercept': { params: { phases: list(one(...PHASES), 1), contexts: places.contexts, urlPatterns: maybe(list(urlPattern)) }, run: (bidi, params) => bidi.network.addIntercept(params) },
  'network.continueRequest': { params: { request: string, body: maybe(bytes), cookies: maybe(list(cookie)), headers: maybe(list(header)), method: maybe(token), url: maybe(address) }, run: (bidi, params) => bidi.network.continueRequest(params) },
  'network.continueResponse': { params: { ...answer, credentials: maybe(credentials) }, run: (bidi, params) => bidi.network.continueResponse(params) },
  'network.continueWithAuth': {
    params: { request: string, action: one('provideCredentials', 'default', 'cancel'), credentials: maybe(credentials) },
    run: (bidi, params) => {
      if (params.action === 'provideCredentials' && !params.credentials) throw invalid('credentials is missing');
      return bidi.network.continueWithAuth(params);
    },
  },
  'network.disownData': { params: { dataType, collector: string, request: string }, run: (bidi, params) => bidi.network.disownData(params) },
  'network.failRequest': { params: { request: string }, run: (bidi, params) => bidi.network.failRequest(params) },
  'network.getData': { params: { dataType, collector: maybe(string), disown: maybe(boolean, false), request: string }, run: (bidi, params) => bidi.network.getData(params) },
  'network.provideResponse': { params: { ...answer, body: maybe(bytes) }, run: (bidi, params) => bidi.network.provideResponse(params) },
  'network.removeDataCollector': { params: { collector: string }, run: (bidi, params) => bidi.network.removeDataCollector(params) },
  'network.removeIntercept': { params: { intercept: string }, run: (bidi, params) => bidi.network.removeIntercept(params) },
  'network.setCacheBehavior': { params: { cacheBehavior: one('default', 'bypass'), contexts: places.contexts }, run: (bidi, params) => bidi.network.setCacheBehavior(params) },
  'network.setExtraHeaders': { params: { headers: list(header), ...places }, run: (bidi, params) => bidi.network.setExtraHeaders(either(params)) },
};
