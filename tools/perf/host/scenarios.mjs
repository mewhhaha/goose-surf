// What hostprof.mjs drives: a small CDP client, the test server and the
// scenarios. Goose Surf and Chromium get the same calls from the same client.
import { execFileSync, spawn, fork } from 'node:child_process';
import { once } from 'node:events';
import { createHash, X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createSecureServer } from 'node:http2';
import { createServer as createTlsServer } from 'node:https';
import { connect, createServer as createTcpServer, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// CLOCK_MONOTONIC in nanoseconds, the clock trace.c uses.
export const now = () => Number(process.hrtime.bigint());

// ------------------------------------------------------------- WebSocket frames
export class Frames {
  #parts = []; #have = 0; #need = 2; #message = []; #op = 0;
  constructor(onmessage) { this.onmessage = onmessage; }
  push(chunk) {
    this.#parts.push(chunk); this.#have += chunk.length;
    while (this.#have >= this.#need) {
      const b = this.#parts.length === 1 ? this.#parts[0] : Buffer.concat(this.#parts);
      this.#parts = [b];
      let len = b[1] & 127, at = 2;
      if (len === 126) { if (b.length < 4) { this.#need = 4; return; } len = b.readUInt16BE(2); at = 4; }
      else if (len === 127) { if (b.length < 10) { this.#need = 10; return; } len = Number(b.readBigUInt64BE(2)); at = 10; }
      const masked = b[1] & 128, start = at + (masked ? 4 : 0);
      if (b.length < start + len) { this.#need = start + len; return; }
      const body = Buffer.from(b.subarray(start, start + len));
      if (masked) for (let i = 0; i < len; i++) body[i] ^= b[at + (i & 3)];
      this.#parts = [b.subarray(start + len)]; this.#have = b.length - start - len; this.#need = 2;
      const op = b[0] & 15;
      if (op === 8) { this.onclose?.(); continue; }
      if (op > 2) continue;
      if (op) this.#op = op;
      this.#message.push(body);
      if (b[0] & 128) { const whole = this.#message.length === 1 ? body : Buffer.concat(this.#message); this.#message = []; this.onmessage(whole, this.#op); }
    }
  }
}
export function frame(body, op, mask) {
  const n = body.length, head = Buffer.alloc(n < 126 ? 2 : n < 65536 ? 4 : 10);
  head[0] = 128 | op;
  if (n < 126) head[1] = n; else if (n < 65536) { head[1] = 126; head.writeUInt16BE(n, 2); } else { head[1] = 127; head.writeBigUInt64BE(BigInt(n), 2); }
  if (!mask) return Buffer.concat([head, body]);
  head[1] |= 128;
  return Buffer.concat([head, Buffer.alloc(4), body]); // an all-zero mask leaves the body as it is
}

// ------------------------------------------------------------------ CDP client
export class Client {
  sends = []; receives = []; #next = 1; #calls = new Map(); #waits = [];
  static open(browser) { return browser.pipe ? Client.#pipe(browser.pipe) : Client.#webSocket(browser.url); }
  // Messages end with a NUL byte. Node gives the browser socket pairs for its
  // descriptors 3 and 4, as Playwright and Puppeteer do.
  static #pipe([to, from]) {
    const c = new Client(); let parts = [];
    c.socket = to; c.also = from;
    c.pack = json => json + '\0';
    from.on('data', chunk => {
      c.receives.push(now());
      for (let end; (end = chunk.indexOf(0)) >= 0; chunk = chunk.subarray(end + 1)) {
        const last = chunk.subarray(0, end), body = parts.length ? Buffer.concat([...parts, last]) : last;
        parts = [];
        c.#receive(body);
      }
      if (chunk.length) parts.push(chunk);
    });
    return c;
  }
  static async #webSocket(url) {
    const c = new Client(), { hostname, port, pathname } = new URL(url);
    c.pack = json => frame(Buffer.from(json), 1, true);
    c.socket = connect(Number(port), hostname);
    c.socket.setNoDelay(true);
    await once(c.socket, 'connect');
    c.socket.write(`GET ${pathname} HTTP/1.1\r\nHost: ${hostname}:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==\r\n\r\n`);
    let head = Buffer.alloc(0);
    const frames = new Frames(body => c.#receive(body));
    await new Promise((resolve, reject) => {
      c.socket.once('error', reject);
      c.socket.on('data', chunk => {
        c.receives.push(now());
        if (!head) { frames.push(chunk); return; }
        head = Buffer.concat([head, chunk]);
        const end = head.indexOf('\r\n\r\n');
        if (end < 0) return;
        const rest = head.subarray(end + 4);
        if (!/^HTTP\/1.1 101/.test(head)) { reject(new Error(String(head))); return; }
        head = null; resolve();
        if (rest.length) frames.push(rest);
      });
    });
    return c;
  }
  #receive(body) {
    const m = JSON.parse(body);
    if (m.id) {
      const call = this.#calls.get(m.id);
      this.#calls.delete(m.id);
      if (m.error) call.reject(new Error(`${call.method}: ${m.error.message}`)); else call.resolve(m.result);
      return;
    }
    for (const w of [...this.#waits]) if (w.method === m.method && w.sessionId === m.sessionId && (!w.test || w.test(m.params))) {
      this.#waits.splice(this.#waits.indexOf(w), 1);
      w.resolve(m.params);
    }
  }
  send(method, params = {}, sessionId) {
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      this.#calls.set(id, { resolve, reject, method });
      const bytes = this.pack(JSON.stringify({ id, method, sessionId, params }));
      this.sends.push(now());
      this.socket.write(bytes);
    });
  }
  event(sessionId, method, test) { return new Promise(resolve => this.#waits.push({ sessionId, method, test, resolve })); }
  close() { this.socket.destroy(); this.also?.destroy(); }
}

export async function launch(kind, { program: other, env = {}, pipe = false, spki = '' } = {}) {
  const profile = await mkdtemp(join(tmpdir(), 'hostprof-'));
  const goose = other ?? process.env.KS_HOST ?? fileURLToPath(new URL('../../../out/ks-serve', import.meta.url));
  const [program, args] = kind === 'goose'
    // Without --engine it takes out/ks-engine of the current directory first.
    ? [goose, [pipe ? ['--remote-debugging-pipe'] : ['--port', '0'], '--engine', join(dirname(goose), 'ks-engine'), '--assets', join(dirname(goose), 'assets')].flat()]
    : [process.env.CHROMIUM ?? '/opt/pw-browsers/chromium', ['--headless', '--no-sandbox', pipe ? '--remote-debugging-pipe' : '--remote-debugging-port=0', '--hide-scrollbars',
        '--user-data-dir=' + profile, '--disable-background-networking', '--no-first-run',
        ...(spki ? ['--ignore-certificate-errors-spki-list=' + spki] : []), 'about:blank']];
  const child = spawn(program, args, { stdio: ['ignore', 'pipe', 'pipe', ...(pipe ? ['pipe', 'pipe'] : [])], env: { ...process.env, ...env } });
  let text = '';
  // Over the pipe there is nothing to wait for: the first call waits instead.
  if (pipe) for (const s of child.stdio.slice(1)) { s.on('error', () => {}); if (s !== child.stdio[4]) s.resume?.(); }
  const url = pipe ? null : await new Promise((resolve, reject) => {
    const read = d => { text += d; const m = /ws:\/\/\S+(?=\s)/.exec(text); if (m) resolve(m[0]); };
    child.stdout.on('data', read); child.stderr.on('data', read);
    child.once('error', reject);
    child.once('exit', () => reject(new Error('Browser exited: ' + text)));
  });
  return { child, url, pipe: pipe && child.stdio.slice(3), stop: async () => {
    if (child.exitCode === null && child.signalCode === null) { const gone = once(child, 'exit'); child.kill(); await gone; } // it also exits with its pipe
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } };
}

// ------------------------------------------------------------------ test server
const blob = Buffer.alloc(64 << 20, 'The quick brown fox jumps over it. ');
const noise = Buffer.alloc(4 << 20);
for (let i = 0, r = 1; i < noise.length; i++) { r = Math.imul(r, 1664525) + 1013904223 | 0; noise[i] = r >>> 24; }
const html = body => `<!doctype html><meta charset="utf-8"><title>t</title>${body}`;
const wait = ms => new Promise(done => setTimeout(done, ms));
const routes = {
  '/small': q => ['text/html', html(`<link rel="stylesheet" href="/css?${q}"><h1>Small</h1><p>page</p><script src="/js?${q}"></script>`)],
  '/blank': () => ['text/html', html('<p>blank</p>')],
  '/long': () => ['text/html', html('<p>A line of ordinary text for a long document.</p>'.repeat(20000))],
  '/css': () => ['text/css', 'h1{color:#123}p{margin:4px}'],
  '/js': () => ['text/javascript', 'document.body.dataset.ran = 1;'],
  '/tiny': () => ['text/plain', 'ok'],
  // spin: work of a known length in each fetch event
  '/service': q => ['text/javascript', `const spin = ${Number(/spin=([\d.]+)/.exec(q)?.[1] ?? 0)};
    oninstall = e => { skipWaiting(); e.waitUntil(caches.open('c').then(c => c.add('/tiny?cached'))); };
    ${/claim/.test(q) ? 'onactivate = e => e.waitUntil(clients.claim());' : ''}
    onmessage = e => e.source.postMessage(e.data + 1);
    onfetch = e => {
      const path = new URL(e.request.url).pathname;
      for (const end = performance.now() + spin; performance.now() < end;);
      if (path === '/cached') e.respondWith(caches.match('/tiny?cached'));
      else if (path === '/tiny') e.respondWith(fetch(e.request));
    };`],
  '/worker': () => ['text/javascript', 'onmessage = e => postMessage(e.data + 1)'],
  '/frames': q => ['text/html', html(Array.from({ length: 10 }, (_, i) => `<iframe src="/blank?${q}.${i}"></iframe>`).join(''))],
};
// plant: milliseconds to hold each request (server) or handshake
export function serve(certificate, plant) {
  const log = [], servers = [];
  const answer = async (req, res) => {
    const entry = [now(), 0, req.url]; log.push(entry);
    res.on('finish', () => { entry[1] = now(); });
    const [path, q = ''] = req.url.split('?');
    res.setHeader('cache-control', 'no-store');
    const delay = Number(/delay=(\d+)/.exec(q)?.[1] ?? 0) + (/plant/.test(q) ? plant.server ?? 0 : 0);
    if (/close/.test(q)) res.setHeader('connection', 'close');
    if (delay) await wait(delay);
    if (path === '/bytes' || path === '/file') {
      const n = Number(/n=(\d+)/.exec(q)[1]);
      res.setHeader('content-type', 'application/octet-stream');
      if (path === '/file') res.setHeader('content-disposition', 'attachment; filename="file.bin"');
      res.setHeader('content-length', n);
      res.end((/noise/.test(q) ? noise : blob).subarray(0, n));
      return;
    }
    const route = routes[path];
    if (!route) { res.statusCode = 404; res.end(); return; }
    const [type, body] = route(q);
    res.setHeader('content-type', type);
    res.end(body);
  };
  const server = createServer(answer);
  servers.push(server);
  if (certificate) {
    const pair = { key: readFileSync(join(certificate, 'server.key')), cert: readFileSync(join(certificate, 'server.pem')) };
    for (const tls of [createTlsServer(pair, answer), createSecureServer(pair, answer)]) {
      // Handshakes go in the log too, from the connection to "secure".
      const sockets = new Set(), front = createTcpServer({ noDelay: true }, async socket => {
        const entry = [now(), 0, 'tls handshake', socket.remotePort]; log.push(entry);
        sockets.add(socket); socket.on('close', () => sockets.delete(socket)); socket.on('error', () => {});
        if (plant.handshake) await wait(plant.handshake);
        tls.emit('connection', socket);
      });
      tls.on('secureConnection', s => { const entry = log.findLast(e => e[3] === s.remotePort && !e[1]); if (entry) entry[1] = now(); });
      tls.on('tlsClientError', () => {});
      tls.keepAliveTimeout = 60_000;
      front.drop = () => { for (const s of sockets) s.destroy(); };
      servers.push(front);
    }
  }
  server.keepAliveTimeout = 60_000;
  server.on('upgrade', (req, socket) => {
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.setNoDelay(true);
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const frames = new Frames((body, op) => { const t = now(); socket.write(frame(body, op)); log.push([t, now(), 'ws echo']); });
    frames.onclose = () => { socket.write(frame(Buffer.from([3, 232]), 8)); socket.end(); };
    socket.on('data', d => frames.push(d));
    socket.on('error', () => {});
  });
  process.on('message', what => {
    if (what === 'drop') { for (const s of servers) s.drop?.(); process.send({}); }
    else process.send({ log: log.splice(0) });
  });
  Promise.all(servers.map(s => { s.listen(0, '127.0.0.1'); return once(s, 'listening'); })).then(() => process.send({ ports: servers.map(s => s.address().port) }));
}
// A certificate authority and a certificate for 127.0.0.1, valid for a day, in
// a directory that goes away with the server. trust.c makes ks-serve accept it;
// Chromium is told the hash of its key.
function certify() {
  const dir = mkdtempSync(join(tmpdir(), 'hostprof-tls-')), at = name => join(dir, name);
  const openssl = (...args) => execFileSync('openssl', args, { stdio: ['ignore', 'ignore', 'pipe'] });
  const key = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'];
  openssl('req', '-x509', ...key, '-days', '1', '-subj', '/CN=hostprof throwaway CA', '-keyout', at('ca.key'), '-out', at('ca.pem'));
  openssl('req', '-new', ...key, '-subj', '/CN=127.0.0.1', '-keyout', at('server.key'), '-out', at('server.csr'));
  writeFileSync(at('extensions'), 'subjectAltName=IP:127.0.0.1\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n');
  openssl('x509', '-req', '-in', at('server.csr'), '-CA', at('ca.pem'), '-CAkey', at('ca.key'), '-CAcreateserial', '-days', '1', '-extfile', at('extensions'), '-out', at('server.pem'));
  execFileSync(process.env.CC ?? 'cc', ['-O2', '-fPIC', '-shared', fileURLToPath(new URL('./trust.c', import.meta.url)), '-o', at('trust.so'), '-ldl'], { stdio: 'inherit' });
  const spki = new X509Certificate(readFileSync(at('server.pem'))).publicKey.export({ type: 'spki', format: 'der' });
  return { dir, trust: at('trust.so'), ca: at('ca.pem'), spki: createHash('sha256').update(spki).digest('base64') };
}
export async function startServer({ tls = false, plant = {} } = {}) {
  const cert = tls ? certify() : null;
  const clean = () => { if (cert) rmSync(cert.dir, { recursive: true, force: true }); };
  process.on('exit', clean);
  const child = fork(fileURLToPath(new URL('./hostprof.mjs', import.meta.url)), ['--serve', cert?.dir ?? '', JSON.stringify(plant)]);
  const [{ ports }] = await once(child, 'message');
  if (cert) for (const name of ['ca.key', 'server.key']) rmSync(join(cert.dir, name)); // the server has read them
  const ask = async what => { child.send(what); return (await once(child, 'message'))[0]; };
  return { cert, origins: { http: `http://127.0.0.1:${ports[0]}`, https: `https://127.0.0.1:${ports[1]}`, h2: `https://127.0.0.1:${ports[2]}` },
    stop: () => { child.kill(); clean(); process.off('exit', clean); },
    log: async () => (await ask('log')).log, drop: () => ask('drop') };
}

// -------------------------------------------------------------------- scenarios
let unique = 0;
const evaluate = async (tab, expression, more = {}) => {
  const r = await tab.c.send('Runtime.evaluate', { expression, returnByValue: true, ...more }, tab.sessionId);
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
  return r.result.value;
};
const expect = (got, want) => { if (got !== want) throw new Error(`Expected ${want}, got ${got}`); };
async function open(x) {
  const { targetId } = await x.c.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await x.c.send('Target.attachToTarget', { targetId, flatten: true });
  const tab = { c: x.c, targetId, sessionId };
  await x.c.send('Page.enable', {}, sessionId);
  return tab;
}
async function navigate(x, tab, path) {
  const loaded = x.c.event(tab.sessionId, 'Page.loadEventFired');
  const r = await x.c.send('Page.navigate', { url: x.origin + path }, tab.sessionId);
  if (r.errorText) throw new Error(r.errorText);
  await loaded;
}
const close = (x, tab) => x.c.send('Target.closeTarget', { targetId: tab.targetId });
const shot = (x, tab) => x.c.send('Page.captureScreenshot', { format: 'png' }, tab.sessionId);
// A tab at a small page for scenarios that measure something after a load.
const ready = path => async x => { x.tab = await open(x); await navigate(x, x.tab, path); };
const settle = () => wait(30); // let work that a load left behind finish outside the timed part

const fetches = (x, n, query = '') => evaluate(x.tab, `(async()=>{let n=0;for(let i=0;i<${n};i++)n+=(await(await fetch('/tiny?${unique++}.'+i+'${query}')).text()).length;return n})()`, { awaitPromise: true });
// A page that a service worker controls. The worker's script is /service.
async function served(x) {
  await ready('/blank')(x);
  await evaluate(x.tab, `new Promise((ok,no)=>{navigator.serviceWorker.oncontrollerchange=()=>ok(1);navigator.serviceWorker.register('/service?claim&spin=${x.plant.worker ?? 0}',{scope:'/'}).catch(no)})`, { awaitPromise: true });
  await settle();
}

// n: timed operations, per: units of work in one operation (the result is per
// operation), before/after: untimed work round each one. x.phase names a part.
// group: which --table shows it. over: the server to use, http by default.
export const scenarios = {
  startup: { about: 'start the browser, open a tab, load a page, first PNG', n: 8, own: true,
    async op(x) {
      x.browser = await x.phase('process to listening', () => launch(x.kind, x.options));
      x.c = await x.phase('connect', async () => { const c = await Client.open(x.browser); x.clients.push(c); await c.send('Browser.getVersion'); return c; });
      const tab = await x.phase('open tab', () => open(x));
      await x.phase('load', () => navigate(x, tab, '/small?' + unique++));
      await x.phase('png', () => shot(x, tab));
    },
    async after(x) { x.c.close(); await x.browser.stop(); } },
  tab: { about: 'open a tab, evaluate once, close it', n: 25,
    async op(x) {
      const tab = await x.phase('create + attach', () => open(x));
      await x.phase('first evaluate', async () => expect(await evaluate(tab, '1+1'), 2));
      await x.phase('close reply', () => close(x, tab));
    } },
  tabs16: { about: 'open 16 tabs at once and evaluate in each', n: 6,
    async op(x) { x.tabs = await Promise.all(Array.from({ length: 16 }, async () => { const t = await open(x); await evaluate(t, '1'); return t; })); },
    async after(x) { await Promise.all(x.tabs.map(t => close(x, t))); await settle(); } },
  close: { about: 'close a loaded tab until targetDestroyed', n: 20,
    async start(x) { await x.c.send('Target.setDiscoverTargets', { discover: true }); },
    async before(x) { await ready('/small?' + unique++)(x); await settle(); },
    async op(x) { const gone = x.c.event(undefined, 'Target.targetDestroyed', p => p.targetId === x.tab.targetId); await close(x, x.tab); await gone; } },
  navigate: { about: 'load a page with one stylesheet and one script', n: 25, start: ready('/blank'),
    async before() { await settle(); }, op: x => navigate(x, x.tab, '/small?' + unique++) },
  'navigate-long': { about: 'load a 1 MB HTML document', n: 6, start: ready('/blank'),
    async before() { await settle(); }, op: x => navigate(x, x.tab, '/long?' + unique++) },
  'ping-host': { about: 'Browser.getVersion, one at a time', n: 10, per: 50,
    async op(x) { for (let i = 0; i < 50; i++) await x.c.send('Browser.getVersion'); } },
  'ping-page': { about: 'Runtime.evaluate("1"), one at a time', n: 10, per: 50, start: ready('/blank'),
    async op(x) { for (let i = 0; i < 50; i++) await evaluate(x.tab, '1'); } },
  'evaluate-many': { about: '500 Runtime.evaluate calls sent together', n: 8, per: 500, start: ready('/blank'),
    async op(x) { const r = await Promise.all(Array.from({ length: 500 }, (_, i) => evaluate(x.tab, `${i}+1`))); expect(r[499], 500); } },
  'result-string': { about: 'evaluate returns a 4 MB string', n: 6, start: ready('/blank'),
    async op(x) { expect((await evaluate(x.tab, '"x".repeat(4194304)')).length, 4194304); } },
  'result-json': { about: 'evaluate returns 10,000 small objects by value', n: 6, start: ready('/blank'),
    async op(x) { expect((await evaluate(x.tab, 'Array.from({length:10000},(_,i)=>({id:i,name:"item "+i,on:true}))')).length, 10000); } },
  'send-large': { about: 'evaluate a different 1 MB expression each time', n: 6, start: ready('/blank'),
    async op(x) { expect(await evaluate(x.tab, `"${unique++}${'y'.repeat(1 << 20)}".length>1e6`), true); } },
  screenshot: { about: 'capture an unchanged 1280x720 page as PNG', n: 15,
    async start(x) { await ready('/small?s')(x); await x.c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false }, x.tab.sessionId); },
    op: x => shot(x, x.tab) },
  'screenshot-large': { about: 'capture 1280x720 of changing noise, a PNG of about 3 MB', n: 6,
    async start(x) {
      await ready('/blank')(x);
      await x.c.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false }, x.tab.sessionId);
      await evaluate(x.tab, `document.body.style.margin=0;document.body.innerHTML='<canvas width=1280 height=720></canvas>';1`);
    },
    before: x => evaluate(x.tab, `{const c=document.querySelector('canvas').getContext('2d'),d=c.createImageData(1280,720),u=new Uint32Array(d.data.buffer);let r=${++unique}*7919|1;for(let i=0;i<u.length;i++){r^=r<<13;r^=r>>>17;r^=r<<5;u[i]=r|0xff000000}c.putImageData(d,0,0);1}`),
    async op(x) { x.png = (await shot(x, x.tab)).data.length; },
    async after(x) { if (x.png < 1e6) throw new Error(`The PNG has only ${x.png} characters`); } },
  'fetch-many': { about: '200 small fetches started together', n: 6, start: ready('/blank'),
    async op(x) { expect(await evaluate(x.tab, `Promise.all(Array.from({length:200},(_,i)=>fetch('/tiny?${unique++}.'+i).then(r=>r.text()))).then(a=>a.length)`, { awaitPromise: true }), 200); } },
  'fetch-serial': { about: '50 small fetches, one after another', n: 6, per: 50, start: ready('/blank'),
    async op(x) { expect(await evaluate(x.tab, `(async()=>{let n=0;for(let i=0;i<50;i++)n+=(await(await fetch('/tiny?${unique++}.'+i)).text()).length;return n})()`, { awaitPromise: true }), 100); } },
  'fetch-slow': { about: '24 fetches the server holds for 20 ms each', n: 5, start: ready('/blank'),
    async op(x) { expect(await evaluate(x.tab, `Promise.all(Array.from({length:24},(_,i)=>fetch('/tiny?delay=20&${unique++}.'+i).then(r=>r.text()))).then(a=>a.length)`, { awaitPromise: true }), 24); } },
  'fetch-large': { about: 'fetch 16 MB into an ArrayBuffer', n: 4, start: ready('/blank'),
    async op(x) { expect(await evaluate(x.tab, `fetch('/bytes?n=16777216&${unique++}').then(r=>r.arrayBuffer()).then(b=>b.byteLength)`, { awaitPromise: true }), 16777216); } },
  'fetch-binary': { about: 'fetch 4 MB of random bytes into an ArrayBuffer', n: 5, start: ready('/blank'),
    async op(x) { expect(await evaluate(x.tab, `fetch('/bytes?n=4194304&noise&${unique++}').then(r=>r.arrayBuffer()).then(b=>b.byteLength)`, { awaitPromise: true }), 4194304); } },
  download: { about: 'download a 16 MB file to disk', n: 4,
    async start(x) {
      x.dir = await mkdtemp(join(tmpdir(), 'hostprof-files-'));
      await x.c.send('Browser.setDownloadBehavior', { behavior: 'allowAndName', downloadPath: x.dir, eventsEnabled: true });
      await ready('/blank')(x);
    },
    async op(x) {
      const done = x.c.event(undefined, 'Browser.downloadProgress', p => p.state !== 'inProgress');
      await x.c.send('Page.navigate', { url: `${x.origin}/file?n=16777216&${unique++}` }, x.tab.sessionId);
      const p = await done;
      expect(p.state, 'completed'); x.file = join(x.dir, p.guid);
    },
    async after(x) { expect((await readFile(x.file)).length, 16777216); await rm(x.file); },
    async stop(x) { await rm(x.dir, { recursive: true }); } },
  'ws-open': { about: 'a page opens a WebSocket and closes it', n: 15, start: ready('/blank'),
    op: x => evaluate(x.tab, `new Promise((ok,no)=>{const s=new WebSocket(location.origin.replace('http','ws')+'/ws');s.onopen=()=>s.close();s.onclose=()=>ok(1);s.onerror=no})`, { awaitPromise: true }) },
  'ws-echo': { about: '100 WebSocket messages, each waits for its echo', n: 6, per: 100,
    async start(x) { await ready('/blank')(x); await evaluate(x.tab, `new Promise((ok,no)=>{s=new WebSocket(location.origin.replace('http','ws')+'/ws');s.onopen=()=>ok(1);s.onerror=no})`, { awaitPromise: true }); },
    async op(x) { expect(await evaluate(x.tab, `new Promise(ok=>{let n=0;s.onmessage=()=>++n<100?s.send('hi'):ok(n);s.send('hi')})`, { awaitPromise: true }), 100); } },
  'ws-large': { about: 'a 4 MB WebSocket message and its echo', n: 5,
    async start(x) { await scenarios['ws-echo'].start(x); await evaluate(x.tab, `big='z'.repeat(4194304);1`); },
    async op(x) { expect(await evaluate(x.tab, `new Promise(ok=>{s.onmessage=e=>ok(e.data.length);s.send(big)})`, { awaitPromise: true }), 4194304); } },
  workers: { about: 'start 8 workers and get one reply from each', n: 8, start: ready('/blank'),
    async op(x) { expect(await evaluate(x.tab, `Promise.all(Array.from({length:8},(_,i)=>new Promise((ok,no)=>{const w=new Worker('/worker?${unique++}');w.onerror=no;w.onmessage=e=>{w.terminate();ok(e.data)};w.postMessage(i)}))).then(a=>a.length)`, { awaitPromise: true }), 8); } },
  'worker-echo': { about: '100 messages to a worker, each waits for its reply', n: 6, per: 100,
    async start(x) { await ready('/blank')(x); await evaluate(x.tab, `new Promise((ok,no)=>{w=new Worker('/worker');w.onerror=no;w.onmessage=()=>ok(1);w.postMessage(0)})`, { awaitPromise: true }); },
    async op(x) { expect(await evaluate(x.tab, `new Promise(ok=>{w.onmessage=e=>e.data<100?w.postMessage(e.data):ok(e.data);w.postMessage(0)})`, { awaitPromise: true }), 100); } },
  frames: { about: 'load a page with 10 iframes', n: 10, start: ready('/blank'),
    async before() { await settle(); }, op: x => navigate(x, x.tab, '/frames?' + unique++) },
  timers: { about: '10 nested setTimeout(5) calls: 50 ms is ideal', n: 5, per: 10, start: ready('/blank'),
    async op(x) { expect(await evaluate(x.tab, `new Promise(ok=>{let n=0;const f=()=>++n<10?setTimeout(f,5):ok(n);setTimeout(f,5)})`, { awaitPromise: true }), 10); } },
  playwright: { about: 'playwright-core: new context, page, goto, title, PNG, close', n: 10,
    async start(x) {
      const { createRequire } = await import('node:module');
      const { chromium } = createRequire(new URL('../../../examples/package.json', import.meta.url))('playwright-core');
      x.pw = await chromium.connectOverCDP(x.browser.url);
    },
    async op(x) {
      const context = await x.phase('newContext', () => x.pw.newContext());
      const page = await x.phase('newPage', () => context.newPage());
      await x.phase('goto', () => page.goto(`${x.origin}/small?${unique++}`));
      await x.phase('title', async () => expect(await page.title(), 't'));
      await x.phase('screenshot', () => page.screenshot());
      await x.phase('close', () => context.close());
    },
    async stop(x) { await x.pw.close(); } },

  // HTTPS. The first four have a twin above that differs only in the server.
  'https-navigate': { about: 'load the small page over open HTTPS connections', group: 'https', over: 'https', n: 25, start: ready('/blank'),
    async before() { await settle(); }, op: x => navigate(x, x.tab, '/small?' + unique++) },
  'https-many': { about: '200 small HTTPS fetches started together', group: 'https', over: 'https', n: 6, start: ready('/blank'),
    op: x => scenarios['fetch-many'].op(x) },
  'https-serial': { about: '50 small HTTPS fetches, one after another', group: 'https', over: 'https', n: 6, per: 50, start: ready('/blank'),
    op: x => scenarios['fetch-serial'].op(x) },
  'https-large': { about: 'fetch 16 MB over HTTPS into an ArrayBuffer', group: 'https', over: 'https', n: 4, start: ready('/blank'),
    op: x => scenarios['fetch-large'].op(x) },
  'https-first': { about: 'load the small page when no connection is open', group: 'https', over: 'https', n: 12, start: ready('/blank'),
    async before(x) { await x.drop(); await settle(); }, op: x => navigate(x, x.tab, '/small?' + unique++) },
  'https-cold': { about: 'the first HTTPS page load of a new browser', group: 'https', over: 'https', n: 6, own: true,
    async before(x) {
      x.browser = await launch(x.kind, x.options); x.c = await Client.open(x.browser); x.clients.push(x.c);
      x.tab = await open(x); await evaluate(x.tab, '1'); await settle();
    },
    op: x => navigate(x, x.tab, '/small?' + unique++),
    async after(x) { x.c.close(); await x.browser.stop(); } },
  'https-new': { about: '20 HTTPS fetches in turn, a new connection for each', group: 'https', over: 'https', n: 6, per: 20,
    // The query makes the server close each connection. Start with none open.
    async start(x) { await ready('/blank')(x); await x.drop(); await settle(); },
    async op(x) { expect(await fetches(x, 20, '&close'), 40); } },
  'https-reused': { about: 'the same 20 fetches over one open connection', group: 'https', over: 'https', n: 10, per: 20, start: ready('/blank'),
    async op(x) { expect(await fetches(x, 20), 40); } },
  'http2-many': { about: '200 small fetches together over HTTP/2', group: 'https', over: 'h2', n: 6, start: ready('/blank'),
    op: x => scenarios['fetch-many'].op(x) },

  // Service workers
  'sw-register': { about: 'register a service worker, until it is active', group: 'sw', n: 12,
    async start(x) { await ready('/blank')(x); },
    async op(x) {
      await x.phase('register()', () => evaluate(x.tab, `navigator.serviceWorker.register('/service?${unique++}',{scope:'/'}).then(r=>{reg=r;return 1})`, { awaitPromise: true }));
      await x.phase('install, activate', () => evaluate(x.tab, `new Promise((ok,no)=>{const w=reg.installing||reg.waiting||reg.active,f=()=>w.state==='activated'?ok(1):w.state==='redundant'&&no(new Error('redundant'));w.onstatechange=f;f()})`, { awaitPromise: true }));
    },
    async after(x) { expect(await evaluate(x.tab, 'reg.unregister()', { awaitPromise: true }), true); await settle(); } },
  'sw-cached': { about: '50 fetches in turn that the worker answers from a cache', group: 'sw', n: 6, per: 50, start: served,
    async op(x) { expect(await evaluate(x.tab, `(async()=>{let n=0;for(let i=0;i<50;i++)n+=(await(await fetch('/cached')).text()).length;return n})()`, { awaitPromise: true }), 100); } },
  'sw-passed': { about: '50 fetches in turn that the worker sends to the server', group: 'sw', n: 6, per: 50, start: served,
    async op(x) { expect(await fetches(x, 50, '&plant'), 100); } },
  'sw-message': { about: '100 messages to the worker, each waits for its reply', group: 'sw', n: 6, per: 100, start: served,
    async op(x) { expect(await evaluate(x.tab, `new Promise(ok=>{const s=navigator.serviceWorker;s.onmessage=e=>e.data<100?s.controller.postMessage(e.data):ok(e.data);s.controller.postMessage(0)})`, { awaitPromise: true }), 100); } },
};

// Playwright has a socket of its own. Note when it writes and hears something.
function tap(x) {
  const { write } = Socket.prototype, seen = new WeakSet(), log = { sends: [], receives: [] };
  Socket.prototype.write = function (...a) {
    if (x.pw && x.browser.url && this !== x.c.socket && String(this.remotePort) === new URL(x.browser.url).port) {
      log.sends.push(now());
      if (!seen.has(this)) { seen.add(this); this.on('data', () => log.receives.push(now())); }
    }
    return write.apply(this, a);
  };
  x.clients.push({ ...log, close() {} });
  return () => { Socket.prototype.write = write; };
}

// A browser that stops answering ends the scenario, not the whole table.
async function limited(work, seconds = 20) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`HUNG: no answer in ${seconds} s`)), seconds * 1000); });
  try { return await Promise.race([work, late]); } finally { clearTimeout(timer); }
}
// Runs one scenario and returns the timed windows and what the client saw.
export async function run(kind, name, { program, env = {}, pipe = false, plant = {}, server, n, around } = {}) {
  const s = scenarios[name], ops = [];
  if (pipe && name === 'playwright') throw new Error('connects over a WebSocket, so it has no --pipe');
  const options = { program, env, pipe };
  if (s.over) {
    options.spki = server.cert.spki;
    if (kind === 'goose') options.env = { ...env, HOSTPROF_CA: server.cert.ca, LD_PRELOAD: [env.LD_PRELOAD, server.cert.trust].filter(Boolean).join(':') };
  }
  const x = { kind, options, plant, origin: server.origins[s.over ?? 'http'], drop: server.drop, clients: [] };
  let phases = null;
  x.phase = async (label, f) => { const t = now(); try { return await f(); } finally { phases?.push([label, t, now()]); } };
  if (!s.own) { x.browser = await launch(kind, options); x.c = await Client.open(x.browser); x.clients.push(x.c); }
  const untap = tap(x);
  try {
    // ks-serve listens before its factory is ready. Let that finish first.
    if (!s.own) { const tab = await open(x); await evaluate(tab, '1'); await close(x, tab); await settle(); }
    await limited(s.start?.(x));
    const count = n ?? s.n, warm = s.own ? 1 : 2;
    for (let i = -warm; i < count; i++) {
      await limited(s.before?.(x));
      const pid = x.browser?.child.pid;
      phases = [];
      const mark = i >= 0 && !s.own ? around?.(pid) : null, t0 = now();
      await limited(s.op(x));
      const t1 = now();
      if (i >= 0) ops.push({ t0, t1, phases, sched: mark?.() });
      phases = null;
      await s.after?.(x);
    }
    await s.stop?.(x);
  } finally {
    untap();
    if (s.own) await x.browser?.stop(); else { for (const c of x.clients) c.close(); await x.browser.stop(); }
  }
  const flat = key => x.clients.flatMap(c => c[key]).sort((a, b) => a - b);
  return { name, kind, pipe, ops, sends: flat('sends'), receives: flat('receives'), log: await server.log() };
}
