// The driver's connection to a Goose Surf host: one host process on loopback,
// and one DevTools connection, with a browser of its own, for each session.
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const loopback = new URL('./loopback.mjs', import.meta.url).href;

export class CdpConnection {
  #socket; #next = 1; #pending = new Map(); #listeners = new Set(); #closed = false;
  constructor(socket) {
    this.#socket = socket;
    socket.onmessage = ({ data }) => this.#receive(JSON.parse(data));
    socket.onclose = () => this.#end();
  }
  static open(url) {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.onopen = () => resolve(new CdpConnection(socket));
      socket.onerror = event => reject(new Error(`cannot reach the browser: ${event.message || 'connection failed'}`));
    });
  }
  get closed() { return this.#closed; }
  listen(listener) { this.#listeners.add(listener); return () => this.#listeners.delete(listener); }
  send(method, params = {}, sessionId) {
    if (this.#closed) return Promise.reject(new CdpError('the browser has gone', 'closed'));
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject, method, sessionId });
      this.#socket.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
    });
  }
  close() { this.#socket.close(); this.#end(); }
  #receive(message) {
    if (message.id === undefined) {
      for (const listener of [...this.#listeners]) listener(message);
      // What a page was still to answer, it never will.
      if (message.method === 'Target.detachedFromTarget') for (const [id, { sessionId, reject, method }] of this.#pending) if (sessionId === message.params.sessionId) {
        this.#pending.delete(id);
        reject(new CdpError('the page has gone', 'closed', method));
      }
      return;
    }
    const waiting = this.#pending.get(message.id);
    this.#pending.delete(message.id);
    if (message.error) waiting?.reject(new CdpError(message.error.message, message.error.code, waiting.method));
    else waiting?.resolve(message.result ?? {});
  }
  #end() {
    if (this.#closed) return;
    this.#closed = true;
    for (const { reject, method } of this.#pending.values()) reject(new CdpError('the browser has gone', 'closed', method));
    this.#pending.clear();
    for (const listener of [...this.#listeners]) listener({ method: 'closed', params: {} });
  }
}

export class CdpError extends Error {
  constructor(message, code, method) { super(message); this.code = code; this.method = method; }
  // The document, frame or page that the command was for has gone.
  get gone() { return this.code === 'closed' || /Cannot find context|context was destroyed|No session with given id|Session closed|Target closed|No frame|Could not find (object|node)|page has gone|closed/i.test(this.message); }
}

const LOOPBACK = /^(127(?:\.\d{1,3}){3}|\[::1\]|localhost)$/;

// Every origin a fixture server may have. A name other than loopback's must
// belong to the reserved `test` domain. Both hosts connect it to 127.0.0.1.
export const fixtureOrigins = list => list.map(text => {
  const m = /^(https?|wss?):\/\/((?:\*\.)?[a-z0-9.-]+|\[::1\]):(\d{1,5})$/i.exec(text);
  const host = m?.[2].toLowerCase();
  if (!m || !(LOOPBACK.test(host) || /^(\*\.)?([a-z0-9-]+\.)+test$/.test(host)) || !(m[3] > 0 && m[3] < 65536))
    throw new Error(`not a loopback fixture origin with a port: ${text}`);
  return { scheme: m[1].toLowerCase(), host, port: Number(m[3]) };
});

export async function launchHost({ native = false, program, engine, assets, origins = [], certificates, environment = process.env } = {}) {
  const env = { ...environment, KS_TOUCH: environment.KS_TOUCH ?? '1' };
  for (const name of ['NODE_OPTIONS', 'NODE_TLS_REJECT_UNAUTHORIZED', 'NODE_EXTRA_CA_CERTS', 'KS_FIXTURE_ORIGINS', 'KS_FIXTURE_CA', 'KS_FIXTURE_H2', 'KS_FIXTURE_PROXY', 'KS_WEBDRIVER_ORIGINS']) delete env[name];
  const args = [];
  if (native) {
    // The native host enforces the origins itself, and has them in full. A
    // WebSocket's is that of the server it begins with. HTTPS needs the
    // authority as well, which only the driver's own option names.
    const wide = origins.find(o => o.host.startsWith('*.'));
    if (wide) throw new Error(`the native host takes exact names only: ${wide.host}`);
    env.KS_FIXTURE_ORIGINS = [...new Set(origins.map(o => `${o.scheme.replace('ws', 'http')}://${o.host}:${o.port}`))].join(',');
    if (certificates) env.KS_FIXTURE_CA = resolve(certificates);
    program ??= `${root}out/ks-serve`;
  } else {
    env.KS_WEBDRIVER_ORIGINS = JSON.stringify(origins);
    if (certificates) env.NODE_EXTRA_CA_CERTS = resolve(certificates);
    args.push('--import', loopback, program ?? `${root}host/ks-serve.mjs`);
    program = process.execPath;
  }
  args.push('--host', '127.0.0.1', '--port', '0');
  if (engine) args.push('--engine', engine);
  if (assets) args.push('--assets', assets);
  const child = spawn(program, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'inherit'] });
  const url = await new Promise((done, reject) => {
    let said = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('the browser host did not start in 30 seconds')); }, 30000);
    const fail = why => { clearTimeout(timer); reject(new Error(`the browser host did not start: ${why}`)); };
    child.once('error', error => fail(error.message));
    child.once('exit', (code, signal) => fail(`exit ${code ?? signal}`));
    child.stdout.on('data', data => {
      if (said === null) return;
      said += data;
      const found = /listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser)/.exec(said);
      if (found) { said = null; clearTimeout(timer); done(found[1]); }
    });
  });
  return {
    url, child,
    open: () => CdpConnection.open(url),
    close: () => new Promise(done => {
      if (child.exitCode !== null || child.signalCode) return done();
      const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
      child.once('exit', () => { clearTimeout(timer); done(); });
      child.kill('SIGTERM');
    }),
  };
}
