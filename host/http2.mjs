// HTTP/2 for the Node host, as src/ks_http2.goose has it for the native one.
// Only the origins of KS_FIXTURE_H2 may pick it: servers of a test on this machine.
import { createHash } from 'node:crypto';
import { connect as openSession } from 'node:http2';
import { isIP } from 'node:net';
import { connect } from 'node:tls';

const LOOPBACK = /^(?:127\.0\.0\.1|\[::1\]|localhost|(?:[\w-]+\.)+(?:test|localhost))$/;
const listed = new Set();
if (process.env.KS_FIXTURE_H2 !== undefined) {
  for (const entry of process.env.KS_FIXTURE_H2.split(',')) {
    const url = URL.parse(entry.trim());
    if (url?.protocol !== 'https:' || url.href !== url.origin + '/' || !LOOPBACK.test(url.hostname))
      throw new Error('KS_FIXTURE_H2 requires comma-separated HTTPS origins on loopback or under .test or .localhost');
    listed.add(url.origin);
  }
}
export const mayUseHttp2 = url => listed.size > 0 && listed.has(url.origin);

const IDLE = 5000;
const host = url => url.hostname.replace(/^\[|\]$/g, '');
const failed = (message, code) => Object.assign(new Error(message), { code });

// Asks the server which protocol it wants. Resolves to null for HTTP/1.1.
function negotiate(url) {
  return new Promise((resolve, reject) => {
    const name = host(url);
    const socket = connect({ host: name, port: Number(url.port) || 443, servername: isIP(name) ? '' : name, ALPNProtocols: ['h2', 'http/1.1'] });
    socket.once('error', reject);
    socket.once('secureConnect', () => {
      socket.off('error', reject);
      const here = /^(?:::ffff:)?127\.|^::1$/.test(socket.remoteAddress);
      if (!here || socket.alpnProtocol !== 'h2') {
        socket.destroy();
        return here ? resolve(null) : reject(failed('Not a server on this machine', 'ECONNREFUSED'));
      }
      const session = openSession(url.origin, { createConnection: () => socket, settings: { enablePush: false, initialWindowSize: 4194304 } });
      session.on('error', () => {});
      session.once('connect', () => { session.setLocalWindowSize(4194304); resolve(session); });
      session.settled = new Promise(done => { session.once('remoteSettings', done).once('close', done); });
      session.once('close', () => reject(failed('The connection closed', 'ECONNRESET')));
    });
  });
}

// One connection for the requests to an origin, apart from those that want a `fresh` one.
const sessions = new Map();
function sessionFor(url, fresh) {
  const { origin } = url;
  if (!fresh && sessions.has(origin)) return sessions.get(origin);
  const pending = negotiate(url);
  const forget = () => { if (sessions.get(origin) === pending) sessions.delete(origin); };
  if (!fresh) sessions.set(origin, pending);
  pending.then(session => {
    if (!session) return;
    session.open = 0;
    session.fresh = fresh;
    session.once('goaway', forget);
    session.once('close', forget);
    session.setTimeout(IDLE, () => { if (!session.open) { forget(); session.close(); } });
    session.unref();
  }, forget);
  return pending;
}
const LOCAL = new Set(['host', 'connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'http2-settings', 'sec-websocket-key']);
function fields(pairs) {
  const out = Object.create(null);
  for (const [name, value] of pairs) {
    const key = name.toLowerCase();
    if (!LOCAL.has(key)) out[key] = key in out ? [out[key], value].flat() : value;
  }
  return out;
}
function open(session, headers, options) {
  const stream = session.request(headers, options);
  if (session.open++ === 0) session.ref();
  stream.once('close', () => {
    if (--session.open > 0) return;
    if (session.fresh) session.close(); else session.unref();
  });
  return stream;
}

// Resolves to what the server answered, or to null if it wants HTTP/1.1.
export async function http2Request(url, { method, headers, body, signal, fresh }) {
  const payload = body == null ? null : Buffer.from(body);
  let session = await sessionFor(url, fresh);
  // What fits the window of a new connection need not wait for a server that makes
  // no more room on this one. Some never do.
  if (session && payload && Math.min(payload.length, 65535) > session.state.remoteWindowSize) session = await sessionFor(url, true);
  if (!session) return null;
  signal?.throwIfAborted();
  const has = name => headers.some(([key]) => key.toLowerCase() === name);
  const sent = headers.slice();
  if (!has('accept-encoding')) sent.push(['Accept-Encoding', has('range') ? 'identity' : 'gzip, deflate, br, zstd']);
  if (payload || method === 'POST' || method === 'PUT') sent.push(['Content-Length', String(payload?.length ?? 0)]);
  const stream = open(session, { ':method': method, ':scheme': 'https', ':authority': url.host, ':path': url.pathname + url.search, ...fields(sent) },
    { endStream: !payload?.length, signal });
  return new Promise((resolve, reject) => {
    let answered = false;
    // A server may answer before it has read everything, and want no more of it.
    stream.on('error', error => { if (!answered) reject(signal?.aborted ? error : failed(error.message, 'EMPTY_RESPONSE')); });
    stream.once('close', () => { if (!answered) reject(failed('No response', 'EMPTY_RESPONSE')); });
    stream.once('response', (_, flags, list) => {
      answered = true;
      const raw = [];
      let status = 0, size = 0;
      for (let i = 0; i < list.length; i += 2) {
        size += list[i].length + list[i + 1].length + 4;
        if (list[i] === ':status') status = Number(list[i + 1]); else raw.push([list[i], list[i + 1]]);
      }
      const wire = { protocol: 'h2', rawRequestHeaders: [['Host', url.host], ...sent], rawResponseHeaders: raw, headerBytes: size + 2, bytes: 0, framing: 0 };
      const source = {
        async *[Symbol.asyncIterator]() {
          try {
            for await (const chunk of stream) { wire.bytes += chunk.length; yield chunk; }
            if (stream.rstCode) throw new Error('The stream ended too early');
          } catch (error) { throw signal?.aborted ? error : failed(error.message, 'ECONNRESET'); }
        },
        cancel() { stream.close(8); },
      };
      resolve({ status, raw, wire, source });
    });
    if (payload?.length) stream.end(payload);
  });
}

// For Node's WebSocket: a dispatcher that opens its connection as a stream (RFC
// 8441), or null where that stays with HTTP/1.1. The server has no key to answer
// there, so the answer that the client looks for is added here.
export const socketDispatcher = url => mayUseHttp2(url) ? dispatcherFor(url) : null;
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
async function dispatcherFor(url) {
  // A socket can use up what the server takes on one connection.
  const session = await sessionFor(url, true);
  // Only the server's settings tell if it takes sockets.
  await session?.settled;
  return session && { dispatch({ path, headers }, handler) {
    let stream;
    const controller = { abort: reason => stream?.destroy(reason), pause() {}, resume() {} };
    // Node 24 has other names for what a handler hears.
    const former = !handler.onRequestStart;
    if (former) handler.onConnect(controller.abort); else handler.onRequestStart(controller);
    const pairs = Array.isArray(headers) ? headers : Object.entries(headers);
    const key = pairs.find(([name]) => name.toLowerCase() === 'sec-websocket-key')?.[1];
    const fail = error => former ? handler.onError(error) : handler.onResponseError(controller, error);
    // It isn't offered, since the native host has no compression either.
    const sent = pairs.filter(([name]) => name.toLowerCase() !== 'sec-websocket-extensions');
    try {
      if (!session.remoteSettings?.enableConnectProtocol) throw new Error('The server takes no WebSockets on HTTP/2');
      stream = open(session, { ':method': 'CONNECT', ':protocol': 'websocket', ':scheme': 'https', ':authority': url.host, ':path': path, ...fields(sent) },
        { endStream: false });
    } catch (error) { queueMicrotask(() => fail(error)); return true; }
    const closed = () => fail(failed('No response', 'EMPTY_RESPONSE'));
    stream.once('error', fail).once('close', closed);
    stream.once('response', (_, flags, list) => {
      stream.off('error', fail).off('close', closed);
      const status = Number(list[list.indexOf(':status') + 1]), accept = createHash('sha1').update(key + GUID).digest('base64');
      controller.rawHeaders = [...list.slice(list.indexOf(':status') + 2), 'sec-websocket-accept', accept].map(text => Buffer.from(text, 'latin1'));
      // Like a socket, the stream closes once the server has ended it.
      stream.once('end', () => stream.end());
      if (former ? handler.onUpgrade(status, controller.rawHeaders, stream) : handler.onRequestUpgrade(controller, status, {}, stream)) return;
      stream.on('error', () => {}).close(8);
      fail(new Error('Unexpected response ' + status));
    });
    return true;
  } };
}
