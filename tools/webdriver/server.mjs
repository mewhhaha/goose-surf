// The HTTP side of WebDriver Classic and the WebSockets of WebDriver BiDi, on
// loopback only.
import { createServer } from 'node:http';
import { WebSocketConnection } from '../../host/websocket.mjs';
import { Connection } from './bidi/connection.mjs';
import { match } from './capabilities.mjs';
import { CdpError } from './cdp.mjs';
import commands from './commands.mjs';
import { WebDriverError, invalid } from './errors.mjs';
import { Session } from './session.mjs';

const LIMIT = 16 * 1024 * 1024;
const route = ({ path, ...rest }) => ({ ...rest, names: [...path.matchAll(/:(\w+)/g)].map(m => m[1]), test: new RegExp(`^/session/([^/]*)/${path.replace(/:\w+/g, '([^/]+)')}$`) });
const routes = commands.map(route);

const read = async request => {
  const parts = [];
  let size = 0;
  for await (const part of request) {
    if ((size += part.length) > LIMIT) throw invalid('the request is too large');
    parts.push(part);
  }
  return Buffer.concat(parts).toString('utf8');
};
const parse = text => {
  let body;
  try { body = JSON.parse(text); } catch { throw invalid('the body is not JSON'); }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw invalid('the body is not an object');
  return body;
};

export class Driver {
  sessions = new Map();
  connections = new Set();
  // Shows the pages to assistive technology, when the one who started the driver wants that.
  accessibility = null;
  constructor(host, browser, { log } = {}) { this.host = host; this.browser = browser; this.log = log; }
  get tabs() { return [...this.sessions.values()].flatMap(session => [...session.tabs.values()]); }

  // A client gets a WebSocket of BiDi when it asks for one here, or when it
  // begins its session through one.
  async create(body, bidi = false) {
    const { capabilities, asked } = match(body, this.browser);
    if (this.sessions.size || this.starting) throw new WebDriverError('session not created', 'a session is already active');
    this.starting = true;
    try {
      const cdp = await this.host.open(), ended = it => this.sessions.delete(it.id);
      const session = await Session.create(cdp, capabilities, ended, bidi || asked.webSocketUrl ? asked.unhandledPromptBehavior ?? {} : undefined);
      if (session.bidi) capabilities.webSocketUrl = `ws://127.0.0.1:${this.server.address().port}/session/${session.id}`;
      this.sessions.set(session.id, session);
      return { sessionId: session.id, capabilities };
    } catch (error) { throw new WebDriverError('session not created', error.message); } finally { this.starting = false; }
  }
  async join(connection, { capabilities }) {
    if (connection.bidi) throw new WebDriverError('session not created', 'the connection has a session');
    const session = await this.create({ capabilities }, true);
    connection.join(this.session(session.sessionId).bidi);
    return session;
  }
  status() {
    const ready = !this.sessions.size && !this.starting;
    return { ready, message: ready ? 'ready' : 'a session is active' };
  }
  async handle(method, path, text) {
    if (path === '/status') {
      if (method !== 'GET') throw new WebDriverError('unknown method', `${method} ${path}`);
      return this.status();
    }
    if (path === '/session') {
      if (method !== 'POST') throw new WebDriverError('unknown method', `${method} ${path}`);
      return this.create(parse(text));
    }
    const whole = /^\/session\/([^/]+)$/.exec(path);
    if (whole) {
      if (method !== 'DELETE') throw new WebDriverError('unknown method', `${method} ${path}`);
      const session = this.session(whole[1]);
      return session.serial(() => { session.end(); return null; });
    }
    const near = routes.filter(r => r.test.test(path)), found = near.filter(r => r.method === method).sort((a, b) => a.names.length - b.names.length)[0];
    if (!found) throw new WebDriverError(near.length ? 'unknown method' : 'unknown command', `${method} ${path}`);
    const [, id, ...values] = found.test.exec(path), session = this.session(id);
    const body = method === 'POST' ? parse(text) : {};
    const params = Object.fromEntries(found.names.map((name, i) => [name, decodeURIComponent(values[i])]));
    return session.serial(() => this.run(session, found, body, params));
  }
  session(id) {
    const session = this.sessions.get(id);
    if (!session) throw new WebDriverError('invalid session id', `no session ${id}`);
    return session;
  }
  async run(session, { options, run }, body, params) {
    if (session.ended) throw new WebDriverError('invalid session id', 'the session has ended');
    if (!options.none) {
      if (options.top || options.prompts === 'late') session.tab; else session.frame;
      if (options.prompts === undefined) await session.prompts();
    }
    try { return await run(session, body, params) ?? null; } catch (error) {
      if (!(error instanceof CdpError) || !error.gone || options.none) throw error;
      // The browser lost what the command was about: say what has gone.
      if (options.top) session.tab; else session.frame;
      throw error;
    }
  }

  listen(port = 0) {
    this.server = createServer((request, response) => { this.#respond(request, response); });
    this.server.on('upgrade', (request, socket, head) => this.#upgrade(request, socket, head));
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(port, '127.0.0.1', () => resolve(this.server.address().port));
    });
  }
  async #respond(request, response) {
    let status = 200, body;
    try {
      this.#admit(request);
      const { pathname } = new URL(request.url, 'http://127.0.0.1');
      body = { value: await this.handle(request.method, pathname, await read(request)).finally(() => this.accessibility?.changed()) };
    } catch (error) {
      const known = error instanceof WebDriverError ? error : new WebDriverError('unknown error', error?.message ?? String(error));
      if (known !== error) this.log?.(error);
      ({ status, body } = known);
    }
    const text = Buffer.from(JSON.stringify(body));
    response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache', 'content-length': text.length });
    response.end(text);
  }
  // A connection is to a session that is there, or to none yet.
  #upgrade(request, socket, head) {
    let bidi = null;
    socket.on('error', () => {});
    try {
      this.#admit(request);
      const [, id] = /^\/session(?:\/([^/?]+))?$/.exec(request.url) ?? [undefined, ''];
      if (id !== undefined) bidi = this.sessions.get(id)?.bidi ?? null;
      if (id !== undefined && !bidi || request.headers['sec-websocket-version'] !== '13' || !request.headers['sec-websocket-key']) throw new WebDriverError('invalid session id', 'no such WebSocket');
    } catch { socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'); return; }
    const connection = new Connection(new WebSocketConnection(request, socket, head), this, bidi);
    this.connections.add(connection);
    socket.on('close', () => this.connections.delete(connection));
  }
  // Only a local program may drive the browser. A web page sends an Origin
  // or, with a GET for an image, says that it is one in Sec-Fetch-Site. One
  // that had a name rebound to this machine sends another Host.
  #admit(request) {
    const { port } = this.server.address();
    if (request.headers.origin !== undefined || request.headers['sec-fetch-site'] !== undefined || ![`127.0.0.1:${port}`, `localhost:${port}`].includes(request.headers.host))
      throw new WebDriverError('unknown error', 'only a local client may use this server');
  }
  async close() {
    for (const session of [...this.sessions.values()]) session.end();
    for (const connection of [...this.connections]) connection.close();
    this.server?.close();
    this.server?.closeAllConnections();
    this.accessibility?.close();
    await this.host.close();
  }
}
