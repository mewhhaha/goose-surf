// A page's WebSocket: Node's client, the page's cookies, CDP Network events.
import { subscribe } from 'node:diagnostics_channel';
import { bytesOf, now, safeDecode, trustworthy } from './common.mjs';
import { socketDispatcher } from './http2.mjs';
import { prohibitsMixedContent, upgradeInsecureUrl } from './policy.mjs';

// Node tells of the handshake right after the open event, and before any message.
const openings = new WeakMap();
subscribe('undici:websocket:open', ({ websocket, handshakeResponse }) => openings.get(websocket)?.(handshakeResponse));

// Connects for a frame; `tell` hears {opened}, {text}, {bytes}, {sent}, {failed} and {closed}.
export class PageSocket {
  #ws = null;
  #page;
  #id;
  #tell;
  #over = false;
  #waiting = false;

  constructor(frame, { id, url, protocols }, tell, owner = frame) {
    const { page } = frame, { network } = page;
    if (owner?.upgradeInsecureRequests && /^ws:/i.test(url) && !trustworthy(url.replace(/^ws/i, 'http'))) url = upgradeInsecureUrl(url);
    const href = url.replace(/^ws/i, 'http'), jar = page.context.cookies;
    this.#page = page;
    this.#id = `${page.id}.ws${id}`;
    this.#tell = m => {
      if (m.failed !== undefined) frame.console('error', `WebSocket connection to '${url}' failed: ${m.failed}`);
      tell(m);
    };
    this.#emit('Created', { url, initiator: { type: 'script' } });
    if (/^ws:/i.test(url) && !trustworthy(href) && prohibitsMixedContent(frame, owner === frame ? null : owner)) {
      this.#fail(`Mixed Content: The page at '${frame.url}' was loaded over HTTPS, but attempted to connect to the insecure WebSocket endpoint '${url}'.`);
      return;
    }
    if (page.browser.blockRequest?.(url,'WebSocket')) { this.#fail('net::ERR_BLOCKED_BY_CLIENT'); return; }
    if (network.unreachable(href)) { this.#fail('net::ERR_FAILED'); return; }
    const target = new URL(href), { username, password } = target;
    const login = username || password ? 'Basic ' + Buffer.from(safeDecode(username) + ':' + safeDecode(password)).toString('base64') : null;
    target.username = target.password = '';
    const cookie = jar.header(href, /^https?:/.test(frame.site) ? frame.site : null);
    const headers = { ...network.extraHeaders, Origin: frame.origin, 'User-Agent': page.userAgent, ...(cookie ? { Cookie: cookie } : {}), ...(login ? { Authorization: login } : {}), ...(page.gpc ? { 'Sec-GPC': '1' } : {}) };
    this.#emit('WillSendHandshakeRequest', { timestamp: now(), wallTime: Date.now() / 1000, request: { headers } });
    const choice = socketDispatcher(target);
    if (!choice) { this.#connect(frame, target.href, { protocols, headers }); return; }
    this.#waiting = true;
    const then = act => value => { if (this.#waiting) { this.#waiting = false; act(value); } };
    choice.then(then(dispatcher => this.#connect(frame, target.href, { protocols, headers, ...(dispatcher ? { dispatcher } : {}) })),
      then(e => this.#fail(e.message)));
  }
  #connect(frame, href, options) {
    const jar = this.#page.context.cookies;
    let ws;
    try { ws = new WebSocket(href.replace(/^http/, 'ws'), options); } catch (e) { this.#fail(e.message); return; }
    this.#ws = ws;
    ws.binaryType = 'arraybuffer';
    openings.set(ws, r => {
      const list = r?.headers ?? {};
      const given = list['set-cookie'] ?? [];
      // Node's client joins them.
      const cookies = Array.isArray(given) ? given : given.split(/, *(?=[^\s;,=]+=)/);
      for (const c of cookies) jar.setHeader(href, c);
      this.#emit('HandshakeResponseReceived', { timestamp: now(), response: { status: r?.status ?? 101, statusText: r?.statusText ?? '', headers: Object.fromEntries(Object.entries(list).map(([k, v]) => [k, [v].flat().join('\n')])) } });
      this.#tell({ more: true, opened: { protocol: ws.protocol, extensions: ws.extensions }, cookies: cookies.length ? jar.forScript(frame.site) : undefined });
    });
    ws.onmessage = ({ data }) => {
      const text = typeof data === 'string';
      this.#frame('Received', text, data);
      this.#tell(text ? { more: true, text: data } : { more: true, raw: 'bytes', _rawBytes: Buffer.from(data) });
    };
    ws.onerror = e => {
      this.#emit('FrameError', { timestamp: now(), errorMessage: e.message || 'Error during WebSocket handshake' });
      this.#tell({ more: true, failed: e.message || 'Error during WebSocket handshake' });
    };
    ws.onclose = e => this.#end({ code: e.code, reason: e.reason, clean: e.wasClean });
  }
  send({ text, bytes }) {
    if (this.#ws?.readyState !== WebSocket.OPEN) return;
    const isText = text !== undefined, data = isText ? text : bytesOf(bytes);
    if (isText && typeof text !== 'string') throw new TypeError('Not text');
    this.#frame('Sent', isText, data);
    this.#ws.send(data);
    this.#tell({ more: true, sent: isText ? Buffer.byteLength(text) : data.length });
  }
  close({ code, reason } = {}) {
    if (this.#waiting) {
      this.#waiting = false;
      this.#fail('WebSocket is closed before the connection is established.');
    } else if (code === undefined) this.#ws?.close();
    else this.#ws?.close(code, reason);
  }
  // The document that opened it is gone.
  drop() {
    this.#tell = () => {};
    this.#waiting = false;
    this.#ws?.close();
  }
  #emit(name, params) { this.#page.emit('Network', 'Network.webSocket' + name, { requestId: this.#id, ...params }); }
  #frame(way, text, data) {
    if (this.#page._netState === '') return; // nobody hears it, and base64 of a large message is slow
    this.#emit('Frame' + way, { timestamp: now(), response: { opcode: text ? 1 : 2, mask: way === 'Sent', payloadData: text ? data : Buffer.from(data).toString('base64') } });
  }
  #fail(text) {
    this.#emit('FrameError', { timestamp: now(), errorMessage: text });
    queueMicrotask(() => { this.#tell({ more: true, failed: text }); this.#end({ code: 1006, reason: '', clean: false }); });
  }
  #end(closed) {
    if (this.#over) return;
    this.#over = true;
    this.#emit('Closed', { timestamp: now() });
    this.#tell({ closed });
  }
}

// The sockets of one document.
export class Sockets {
  #all = new Map();
  // Answers a post from the document; `tell(id, message)` reaches it.
  post(frame, what, data, tell, owner = frame) {
    if (what === 'socket') {
      this.#all.set(data.id, new PageSocket(frame, data, m => { if (m.closed) this.#all.delete(data.id); tell(data.id, m); }, owner));
      return;
    }
    const s = this.#all.get(data.id);
    if (what === 'socketSend') s?.send(data);
    else s?.close(data);
  }
  drop() {
    for (const s of this.#all.values()) s.drop();
    this.#all.clear();
  }
}
