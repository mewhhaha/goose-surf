// The WebDriver BiDi side of tools/webdriver.mjs, over its wire: who may
// connect, how sessions begin and end, what commands answer and which events
// come, in which order. KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { createServer as createSecure } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureAuthority } from './fixture-ca.mjs';

const tool = fileURLToPath(new URL('../tools/webdriver.mjs', import.meta.url)), native = process.env.KS_HOST;
const hostArgs = ['--host', native ? 'native' : 'node', ...native ? ['--program', native] : []];
const folder = mkdtempSync(join(tmpdir(), 'goose-surf-bidi-'));
const listen = async server => { server.listen(0, '127.0.0.1'); await once(server, 'listening'); return server.address().port; };
const until = async (test, what) => {
  for (const end = Date.now() + 10000; ;) {
    const got = await test();
    if (got) return got;
    assert(Date.now() < end, what);
    await new Promise(done => setTimeout(done, 10));
  }
};

// -------------------------------------------------------------------- fixtures
const pages = {
  '/one': '<!doctype html><title>One</title><p id=here class=a>one</p><p class=a>two</p><div id=host></div><script>document.getElementById("host").attachShadow({mode:"closed"}).innerHTML="<b>in</b>"</script>',
  '/two': '<!doctype html><title>Two</title><p id=low>low',
  '/framed': '<!doctype html><title>Framed</title><iframe src="/two"></iframe>',
  '/log': '<!doctype html><script>console.warn("early", {a: 1}); setTimeout(() => { throw new RangeError("late") })</script>',
  '/stay': '<!doctype html><button style="position:absolute;left:0;top:0;width:50px;height:50px">b</button><script>addEventListener("beforeunload", e => e.preventDefault())</script>',
  '/closing': '<!doctype html><input style="position:absolute;left:0;top:0;width:200px;height:50px" onmousedown="window.close()">',
  '/files': '<!doctype html><input id=file type=file multiple style="position:absolute;left:0;top:0;width:200px;height:50px">',
};
const seen = [];
let forbidden = 0;
const other = createServer((req, res) => { forbidden++; res.end('no'); }), foreign = await listen(other);
const serve = async (req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  let body = '';
  for await (const part of req) body += part;
  seen.push({ path: pathname, method: req.method, headers: req.headers, body });
  if (pathname === '/secret') {
    const right = req.headers.authorization === `Basic ${Buffer.from('me:word').toString('base64')}`;
    res.writeHead(right ? 200 : 401, { 'content-type': 'text/html', ...!right && { 'www-authenticate': 'Basic realm="r"' } }).end(right ? '<!doctype html><title>In</title>' : 'out');
    return;
  }
  if (pathname === '/data') { res.writeHead(200, { 'content-type': 'text/plain', 'x-is': 'data' }).end('the data'); return; }
  if (pathname === '/file') { res.writeHead(200, { 'content-disposition': 'attachment; filename="a.txt"' }).end('saved'); return; }
  res.writeHead(pages[pathname] ? 200 : 404, { 'content-type': 'text/html' }).end(pages[pathname] ?? '');
};
const fixture = createServer(serve), origin = `http://127.0.0.1:${await listen(fixture)}`;
const abroad = origin.replace('127.0.0.1', 'localhost');
const authority = fixtureAuthority(), { cert, key } = authority.issue();
const secure = createSecure({ cert, key }, serve), safe = `https://127.0.0.1:${await listen(secure)}`;
writeFileSync(join(folder, 'ca.pem'), authority.pem);

// ------------------------------------------------------------------ the driver
const start = async (certificates, environment = {}) => {
  const child = spawn(process.execPath, [tool, ...hostArgs, ...[origin, abroad, safe].flatMap(it => ['--fixture-origin', it]), ...certificates ? ['--certificates', certificates] : []],
    { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, ...environment } });
  const ended = once(child, 'exit');
  const port = await new Promise((resolve, reject) => {
    let said = '';
    child.stdout.on('data', part => { const found = /listening on http:\/\/127\.0\.0\.1:(\d+)\//.exec(said += part); if (found) resolve(Number(found[1])); });
    child.once('exit', code => reject(new Error(`the server ended with ${code}`)));
  });
  const stop = async () => { child.kill('SIGTERM'); const [code] = await ended; assert.equal(code, 0, 'the server did not stop cleanly'); };
  const classic = (method, path, body) => new Promise((resolve, reject) => {
    const text = body === undefined ? '' : JSON.stringify(body);
    const sent = request({ host: '127.0.0.1', port, method, path, headers: { 'content-length': Buffer.byteLength(text) }, timeout: 40000 }, async answer => {
      let said = '';
      for await (const part of answer) said += part;
      resolve({ status: answer.statusCode, ...JSON.parse(said) });
    });
    sent.on('timeout', () => sent.destroy(new Error(`no answer to ${method} ${path}`)));
    sent.on('error', reject);
    sent.end(text);
  });
  return { port, stop, classic };
};
// What the server says to the request for a WebSocket.
const knock = (port, path, headers = {}) => new Promise((resolve, reject) => {
  const sent = request({ host: '127.0.0.1', port, path, timeout: 10000, headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'AAAAAAAAAAAAAAAAAAAAAA==', ...headers } });
  sent.on('upgrade', (answer, socket) => { socket.destroy(); resolve(answer.statusCode); });
  sent.on('response', answer => { answer.resume(); resolve(answer.statusCode); });
  sent.on('timeout', () => sent.destroy(new Error('no answer')));
  sent.on('error', reject);
  sent.end();
});
class Client {
  events = [];
  #next = 1; #pending = new Map();
  static async open(url) {
    const client = new Client(), socket = client.socket = new WebSocket(url);
    client.closed = new Promise(resolve => { socket.onclose = resolve; });
    socket.onmessage = ({ data }) => client.#receive(JSON.parse(data));
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    return client;
  }
  #receive(message) {
    if (message.type === 'event') { this.events.push(message); return; }
    const waiting = this.#pending.get(message.id);
    this.#pending.delete(message.id);
    waiting?.(message);
  }
  raw(message, id) { return new Promise(resolve => { this.#pending.set(id, resolve); this.socket.send(typeof message === 'string' ? message : JSON.stringify(message)); }); }
  send(method, params = {}) { const id = this.#next++; return this.raw({ id, method, params }, id); }
  async ok(method, params) {
    const answer = await this.send(method, params);
    assert.equal(answer.type, 'success', `${method} ${JSON.stringify(params)}: ${JSON.stringify(answer)}`);
    return answer.result;
  }
  async no(error, method, params) {
    const answer = await this.send(method, params);
    assert.deepEqual([answer.type, answer.error], ['error', error], `${method} ${JSON.stringify(params)}: ${JSON.stringify(answer)}`);
    assert.equal(typeof answer.message, 'string');
    return answer;
  }
  // The events of these names so far, which are then forgotten.
  take(...names) { const found = this.events.filter(e => names.includes(e.method)); this.events = this.events.filter(e => !names.includes(e.method)); return found.map(e => e.params); }
  heard(method, test = () => true) { return until(() => this.events.find(e => e.method === method && test(e.params))?.params, `no ${method}: ${JSON.stringify(this.events).slice(0, 2000)}`); }
}

// --------------------------------- one session that both protocols work with
const together = async ({ port, classic }) => {
  const ELEMENT = 'element-6066-11e4-a52e-4f735466cecf', SHADOW = 'shadow-6066-11e4-a52e-4f735466cecf';
  const WINDOW = 'window-fcc6-11e5-b4f8-330a88ab9d7f', FRAME = 'frame-075b-4da1-b6ba-e579c2d3230a';
  const { value: shared } = await classic('POST', '/session', { capabilities: { alwaysMatch: { webSocketUrl: true, unhandledPromptBehavior: 'dismiss' } } });
  const both = await Client.open(shared.capabilities.webSocketUrl);
  const ask = async (method, path, body) => {
    const { status, value } = await classic(method, `/session/${shared.sessionId}/${path}`, body);
    assert.equal(status, 200, `${method} ${path}: ${JSON.stringify(value)}`);
    return value;
  };
  const refuses = async (error, method, path, body) => assert.equal((await classic(method, `/session/${shared.sessionId}/${path}`, body)).value.error, error, `${method} ${path}`);
  const execute = (script, ...args) => ask('POST', 'execute/sync', { script, args });
  const top = await ask('GET', 'window'), typeOf = async sharedId => (await both.ok('script.callFunction', { functionDeclaration: 'node => node.nodeType', target: { context: top }, arguments: [{ sharedId }], awaitPromise: false })).result.value;
  const see = async expression => (await both.ok('script.evaluate', { expression, target: { context: top }, awaitPromise: false, serializationOptions: { maxDomDepth: 1 } })).result;

  // A node has one name, whoever found it.
  await ask('POST', 'url', { url: `${origin}/one` });
  const here = (await ask('POST', 'element', { using: 'css selector', value: '#here' }))[ELEMENT], { sharedId: same } = await see('here');
  assert.equal(here, same);
  assert.equal(await typeOf(here), 1);
  assert.equal(await ask('GET', `element/${same}/text`), 'one');
  const [owner] = await ask('POST', 'elements', { using: 'css selector', value: '#host' }), inside = (await ask('GET', `element/${owner[ELEMENT]}/shadow`))[SHADOW];
  assert.equal(inside, (await see('host')).value.shadowRoot.sharedId, 'a closed shadow root has two names');
  assert.equal(await typeOf(inside), 11);
  assert.equal(await execute('return arguments[0].firstChild.localName', { [SHADOW]: inside }), 'b');
  // It is only taken for what it is.
  const { value: { children: [{ sharedId: words }] } } = await see('here'), { sharedId: loose } = await see('document.createDocumentFragment()');
  await refuses('no such element', 'GET', `element/${words}/text`);
  await refuses('no such shadow root', 'POST', `shadow/${loose}/element`, { using: 'css selector', value: '*' });
  await refuses('no such element', 'GET', `element/${same}0/text`.replace('f.', 'g.'));
  assert.deepEqual(await execute('return [arguments[0], { again: arguments[0], first: document.querySelector("p") }, window]', { [ELEMENT]: same }),
    [{ [ELEMENT]: here }, { again: { [ELEMENT]: here }, first: { [ELEMENT]: here } }, { [WINDOW]: top }]);
  // Nor after it has gone from the page.
  await see('here.remove()');
  await refuses('stale element reference', 'GET', `element/${same}/text`);
  await ask('POST', 'url', { url: `${origin}/framed` });
  await refuses('stale element reference', 'GET', `element/${same}/text`);
  await both.no('no such node', 'script.callFunction', { functionDeclaration: 'node => node', target: { context: top }, arguments: [{ sharedId: here }], awaitPromise: false });
  // Windows and frames are contexts. An element belongs to one of them.
  const { contexts: [{ children: [{ context: child }] }] } = await both.ok('browsingContext.getTree');
  assert.deepEqual(await execute('return { all: [frames[0], self], page: frames[0].parent }'), { all: [{ [FRAME]: child }, { [WINDOW]: top }], page: { [WINDOW]: top } });
  assert.equal(await execute('return arguments[0].document.title', { [FRAME]: child }), 'Two');
  const { nodes: [{ sharedId: low }] } = await both.ok('browsingContext.locateNodes', { context: child, locator: { type: 'css', value: '#low' } });
  await refuses('no such element', 'GET', `element/${low}/text`);
  await ask('POST', 'frame', { id: { [ELEMENT]: (await see('document.querySelector("iframe")')).sharedId } });
  assert.equal(await ask('GET', `element/${low}/text`), 'low');
  await ask('POST', 'frame', { id: null });
  // Classic leaves a page that would rather stay, but not without telling.
  await both.ok('session.subscribe', { events: ['browsingContext.userPromptOpened', 'browsingContext.userPromptClosed'] });
  await ask('POST', 'url', { url: `${origin}/stay` });
  await ask('POST', `element/${(await see('document.querySelector("button")')).sharedId}/click`, {});
  await ask('POST', 'url', { url: `${origin}/two` });
  assert.deepEqual(both.events.map(({ params }) => [params.type, params.handler ?? params.accepted]), [['beforeunload', 'accept'], ['beforeunload', true]]);
  await refuses('no such alert', 'GET', 'alert/text');
  // Either can end the session for both, and leaves nothing to the next one.
  await both.ok('storage.setCookie', { cookie: { name: 'left', value: { type: 'string', value: '1' }, domain: '127.0.0.1' } });
  assert.equal((await ask('GET', 'cookie/left')).value, '1');
  await ask('POST', 'window/new', { type: 'tab' });
  await both.ok('session.end');
  await both.closed;
  await refuses('invalid session id', 'GET', 'url');
  assert.equal(await knock(port, `/session/${shared.sessionId}`), 400);
  await until(async () => (await classic('GET', '/status')).value.ready, 'the session did not end');
  const { value: plain } = await classic('POST', '/session', { capabilities: {} });
  assert(!('webSocketUrl' in plain.capabilities));
  assert.equal(await knock(port, `/session/${plain.sessionId}`), 400, 'a session without BiDi took a WebSocket');
  await classic('POST', `/session/${plain.sessionId}/url`, { url: `${origin}/two` });
  assert.deepEqual([(await classic('GET', `/session/${plain.sessionId}/cookie`)).value, (await classic('GET', `/session/${plain.sessionId}/window/handles`)).value.length], [[], 1]);
  assert.equal((await classic('DELETE', `/session/${plain.sessionId}`)).status, 200);
};

// ------------------------------- without an authority, there is no HTTPS there
// Nor does one that the environment names reach the host.
{
  const plain = await start(null, { KS_FIXTURE_CA: join(folder, 'ca.pem') });
  try {
    const client = await Client.open(`ws://127.0.0.1:${plain.port}/session`);
    await client.ok('session.new', { capabilities: {} });
    const { contexts: [{ context }] } = await client.ok('browsingContext.getTree');
    await client.no('unknown error', 'browsingContext.navigate', { context, url: `${safe}/one`, wait: 'complete' });
    assert.deepEqual(seen, [], 'a page was had with a certificate that nobody named');
  } finally { await plain.stop(); }
}

const { port, stop, classic } = await start(join(folder, 'ca.pem'));
try {
  // ------------------------------------------------------- who may drive it
  const socket = `ws://127.0.0.1:${port}/session`;
  assert.equal(await knock(port, '/session'), 101);
  for (const headers of [{ origin }, { origin: 'null' }, { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-origin' }, { host: `rebound.example:${port}` }, { host: '127.0.0.1:1' }])
    assert.equal(await knock(port, '/session', headers), 400, JSON.stringify(headers));
  for (const path of ['/', '/status', '/session/', '/session/none', '/session/none/more', '/session?x']) assert.equal(await knock(port, path), 400, path);
  assert.equal(await knock(port, '/session', { 'sec-websocket-version': '8' }), 400);

  // --------------------------------------------- messages, and no session yet
  const early = await Client.open(socket);
  assert.equal((await early.ok('session.status')).ready, true);
  await early.no('invalid session id', 'browsingContext.getTree');
  for (const message of ['{', '[]', '"a"', '{"id":-1,"method":"session.status","params":{}}', '{"method":"session.status","params":{}}', '{"id":1.5,"method":"session.status","params":{}}'])
    assert.equal((await early.raw(message, null)).error, 'invalid argument', message);
  assert.equal((await early.raw({ id: 900, method: 5, params: {} }, 900)).error, 'invalid argument');
  assert.equal((await early.raw({ id: 901, method: 'session.status' }, 901)).error, 'invalid argument');
  await early.no('unknown command', 'session.nothing');
  await early.no('session not created', 'session.new', { capabilities: { alwaysMatch: { acceptInsecureCerts: true } } });
  await early.no('session not created', 'session.new', { capabilities: { alwaysMatch: { proxy: { proxyType: 'manual', httpProxy: '127.0.0.1:1' } } } });

  // ---------------------------------------------- a session that BiDi begins
  const made = await early.ok('session.new', { capabilities: { alwaysMatch: { unhandledPromptBehavior: { default: 'ignore' } } } });
  assert.equal(made.capabilities.browserName, 'goose-surf');
  assert.equal(made.capabilities.webSocketUrl, `ws://127.0.0.1:${port}/session/${made.sessionId}`);
  await early.no('session not created', 'session.new', { capabilities: {} });
  assert.equal((await classic('GET', '/status')).value.ready, false);
  const late = await Client.open(made.capabilities.webSocketUrl);
  assert.equal((await late.ok('browsingContext.getTree')).contexts.length, 1);
  await early.ok('session.end');
  await Promise.all([early.closed, late.closed]);
  assert.equal(await knock(port, `/session/${made.sessionId}`), 400);
  await until(async () => (await classic('GET', '/status')).value.ready, 'the session did not end');

  // ----------------------------- one of Classic's, which both protocols drive
  const { value: { sessionId, capabilities: { webSocketUrl } } } = await classic('POST', '/session', { capabilities: { alwaysMatch: { webSocketUrl: true, unhandledPromptBehavior: { default: 'ignore' } } } });
  assert.equal(webSocketUrl, `ws://127.0.0.1:${port}/session/${sessionId}`);
  const client = await Client.open(webSocketUrl), ok = client.ok.bind(client), no = client.no.bind(client);
  const { contexts: [{ context, url, userContext, clientWindow }] } = await ok('browsingContext.getTree');
  assert.deepEqual([url, userContext], ['about:blank', 'default']);
  assert.equal((await classic('GET', `/session/${sessionId}/window`)).value, context, 'a window is not the context that it is');
  assert.equal((await ok('browser.getClientWindows')).clientWindows[0].clientWindow, clientWindow);
  const go = (path, wait = 'complete') => ok('browsingContext.navigate', { context, url: path.startsWith('/') ? origin + path : path, wait });
  const run = async (expression, options = {}) => {
    const { type, result, exceptionDetails } = await ok('script.evaluate', { expression, target: { context }, awaitPromise: true, ...options });
    assert.equal(type, 'success', exceptionDetails?.text);
    return result.value;
  };

  // ------------------------------------------- only designated fixture origins
  for (const url of [`http://127.0.0.1:${foreign}/`, 'http://unlisted.test/', 'http://192.0.2.1/', 'https://example.org/', 'file:///etc/hostname'])
    await no('unknown error', 'browsingContext.navigate', { context, url, wait: 'complete' });
  assert.equal(forbidden, 0, 'a page reached a server that is no fixture');
  await go(`${safe}/one`);
  assert.equal(await run('isSecureContext && location.protocol'), 'https:');

  // ------------------------------------------------------------ subscriptions
  for (const events of [[], ['nothing'], ['log.nothing'], ['log.entryAdded.more'], ['browsingContext', 5]]) await no('invalid argument', 'session.subscribe', { events });
  await no('no such frame', 'session.subscribe', { events: ['log.entryAdded'], contexts: ['none'] });
  await no('no such user context', 'session.subscribe', { events: ['log.entryAdded'], userContexts: ['none'] });
  await no('invalid argument', 'session.unsubscribe', { events: ['log.entryAdded'] });
  await no('invalid argument', 'session.unsubscribe', { subscriptions: ['none'] });
  const first = await ok('session.subscribe', { events: ['browsingContext'] });
  assert.deepEqual(client.take('browsingContext.contextCreated').map(e => [e.context, e.parent, e.url]), [[context, null, `${safe}/one`]], 'what is there already was not told');
  await go('/framed');
  const { contexts: [{ children: [{ context: child }] }] } = await ok('browsingContext.getTree', { root: context });
  await no('invalid argument', 'browsingContext.close', { context: child });
  const story = client.events.splice(0).filter(e => e.params.context === context).map(e => e.method.split('.')[1]);
  assert.deepEqual(story, ['navigationStarted', 'navigationCommitted', 'domContentLoaded', 'load']);
  await go(`${origin}/framed#part`);
  assert.equal(client.take('browsingContext.fragmentNavigated')[0].url, `${origin}/framed#part`);
  await run('history.pushState(null, "", "/pushed")');
  assert.equal((await client.heard('browsingContext.historyUpdated')).url, `${origin}/pushed`);
  assert.deepEqual(client.take('browsingContext.fragmentNavigated'), []);
  await ok('session.unsubscribe', { subscriptions: [first.subscription] });
  client.events.length = 0;
  await go('/two');
  assert.deepEqual(client.events, [], 'an event came that nobody is subscribed to');
  // For one page only.
  const { context: second } = await ok('browsingContext.create', { type: 'tab' });
  const { subscription: here } = await ok('session.subscribe', { events: ['browsingContext.load'], contexts: [second] });
  await go('/one');
  await ok('browsingContext.navigate', { context: second, url: `${origin}/two`, wait: 'complete' });
  assert.deepEqual(client.take('browsingContext.load').map(e => e.context), [second]);
  await ok('session.unsubscribe', { subscriptions: [here] });
  await ok('browsingContext.close', { context: second });
  await no('no such frame', 'browsingContext.getTree', { root: second });

  // ---------------------------------------------------------- scripts and logs
  await no('no such frame', 'script.evaluate', { expression: '1', target: { context: 'none' }, awaitPromise: false });
  assert.deepEqual((await ok('script.evaluate', { expression: '({a: [1, -0, 2n, null, undefined], b: new Map([["k", /x/g]])})', target: { context }, awaitPromise: false })).result.value, [
    ['a', { type: 'array', value: [{ type: 'number', value: 1 }, { type: 'number', value: '-0' }, { type: 'bigint', value: '2' }, { type: 'null' }, { type: 'undefined' }] }],
    ['b', { type: 'map', value: [['k', { type: 'regexp', value: { pattern: 'x', flags: 'g' } }]] }],
  ]);
  const thrown = await ok('script.evaluate', { expression: '\nthrow new TypeError("mine")', target: { context }, awaitPromise: false });
  assert.deepEqual([thrown.type, thrown.exceptionDetails.text, thrown.exceptionDetails.lineNumber, thrown.exceptionDetails.exception.type], ['exception', 'TypeError: mine', 1, 'error']);
  const { nodes: [{ sharedId, value: node }] } = await ok('browsingContext.locateNodes', { context, locator: { type: 'css', value: '#here' } });
  assert.deepEqual([node.localName, node.attributes, node.childNodeCount], ['p', { id: 'here', class: 'a' }, 1]);
  assert.equal((await ok('script.callFunction', { functionDeclaration: 'node => node.textContent', target: { context }, arguments: [{ sharedId }], awaitPromise: false })).result.value, 'one');
  // What a sandbox makes stays in it, and what the page makes stays out of it.
  const apartFrom = { target: { context, sandbox: 'apart' } };
  await run('window.theirs = 3');
  assert.equal(await run('typeof theirs + typeof window.theirs', apartFrom), 'undefinedundefined');
  await run('const own = 1; window.mine = 2;', apartFrom);
  assert.equal(await run('`${own} ${mine} ${document.title}`', apartFrom), '1 2 One');
  assert.equal(await run('`${typeof own} ${typeof mine}`'), 'undefined undefined');
  // Without an awaited promise, its handle can be disowned.
  const { result: { type, handle }, realm } = await ok('script.evaluate', { expression: 'Promise.resolve(3)', target: { context }, awaitPromise: false, resultOwnership: 'root' });
  assert.equal(type, 'promise');
  await ok('script.disown', { handles: [handle], target: { realm } });
  await no('no such handle', 'script.callFunction', { functionDeclaration: 'x => x', target: { context }, arguments: [{ handle }], awaitPromise: false });
  const { script } = await ok('script.addPreloadScript', { functionDeclaration: 'say => { window.before = document.readyState; say("hello"); }', arguments: [{ type: 'channel', value: { channel: 'c' } }] });
  const { subscription: logs } = await ok('session.subscribe', { events: ['log.entryAdded', 'script.message'] });
  await go('/log');
  assert.equal(await run('window.before'), 'loading');
  assert.deepEqual(client.take('script.message').map(e => [e.channel, e.data, e.source.context]), [['c', { type: 'string', value: 'hello' }, context]]);
  await client.heard('log.entryAdded', e => e.type === 'javascript');
  assert.deepEqual(client.take('log.entryAdded').map(e => [e.type, e.level, e.text, e.method, e.args?.length, e.source.context]),
    [['console', 'warn', 'early Object(1)', 'warn', 2, context], ['javascript', 'error', 'RangeError: late', undefined, undefined, context]]);
  // A script finds it in the documents that it makes at once.
  client.events.length = 0;
  assert.equal(await run('{ const f = document.createElement("iframe"), w = open("about:blank"); document.body.append(f); const found = [f.contentWindow.before, w.before].join(); f.remove(); w.close(); found }', { userActivation: true }), 'complete,complete');
  await ok('script.removePreloadScript', { script });
  await no('no such script', 'script.removePreloadScript', { script });
  await ok('session.unsubscribe', { subscriptions: [logs] });

  // A press can close its own window. Only an action after it is refused.
  const { subscription: loads } = await ok('session.subscribe', { events: ['browsingContext.load'] });
  for (let i = 0; i < 24; i++) {
    client.events.length = 0;
    await run(`window.open('${origin}/closing') && 0`);
    const { context: closing } = await client.heard('browsingContext.load'), press = [{ type: 'pointerMove', x: 10, y: 10 }, { type: 'pointerDown', button: 0 }];
    await (i % 8 ? ok : no.bind(null, 'no such frame'))('input.performActions', { context: closing, actions: [{ type: 'pointer', id: 'mouse', actions: i % 8 ? press : [...press, { type: 'pause', duration: 200 }, { type: 'pointerUp', button: 0 }] }] });
  }
  await ok('session.unsubscribe', { subscriptions: [loads] });

  // ------------------------------------------------------------------ prompts
  const { subscription: prompts } = await ok('session.subscribe', { events: ['browsingContext.userPromptOpened', 'browsingContext.userPromptClosed'] });
  const asked = client.send('script.evaluate', { expression: 'prompt("Name?", "me")', target: { context }, awaitPromise: false });
  const opened = await client.heard('browsingContext.userPromptOpened');
  assert.deepEqual([opened.type, opened.message, opened.defaultValue, opened.handler], ['prompt', 'Name?', 'me', 'ignore']);
  await ok('browsingContext.handleUserPrompt', { context, userText: 'you' });
  assert.equal((await asked).result.result.value, 'you');
  await no('no such alert', 'browsingContext.handleUserPrompt', { context });
  client.events.length = 0;
  // A page keeps its place only if its user touched it and then says so.
  await go('/stay');
  await go('/one');
  assert.deepEqual(client.events, [], 'a page that nobody touched asked to stay');
  await go('/stay');
  await ok('input.performActions', { context, actions: [{ type: 'pointer', id: 'mouse', actions: [{ type: 'pointerMove', x: 10, y: 10 }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }] }] });
  for (const [accept, end] of [[false, '/stay'], [true, '/two']]) {
    const leaving = client.send('browsingContext.navigate', { context, url: `${origin}/two`, wait: 'complete' });
    assert.equal((await client.heard('browsingContext.userPromptOpened')).type, 'beforeunload');
    await ok('browsingContext.handleUserPrompt', { context, accept });
    assert.equal((await leaving).type, accept ? 'success' : 'error');
    assert.equal(await run('location.pathname'), end);
    assert.equal((await client.heard('browsingContext.userPromptClosed')).accepted, accept);
    client.events.length = 0;
  }
  await ok('session.unsubscribe', { subscriptions: [prompts] });

  // ------------------------------------------------------------------- network
  const { subscription: net } = await ok('session.subscribe', { events: ['network'] });
  await go('/two');
  const [before] = client.take('network.beforeRequestSent');
  assert.deepEqual([before.request.url, before.request.method, before.isBlocked, before.redirectCount], [`${origin}/two`, 'GET', false, 0]);
  assert.deepEqual(client.take('network.responseStarted', 'network.responseCompleted').map(e => [e.request.request, e.response.status, e.response.mimeType]), Array(2).fill([before.request.request, 200, 'text/html']));
  await no('invalid argument', 'network.addIntercept', { phases: ['beforeRequestSent'], urlPatterns: [{ type: 'string', pattern: 'http://*/' }] });
  await no('no such request', 'network.continueRequest', { request: 'none' });
  await no('no such intercept', 'network.removeIntercept', { intercept: 'none' });
  const stopped = async (phase, event, act) => {
    const { intercept } = await ok('network.addIntercept', { phases: [phase], urlPatterns: [{ type: 'pattern', pathname: '/data' }] });
    client.events.length = seen.length = 0;
    const got = run('fetch("/data", {method: "POST", body: "sent"}).then(async r => [r.status, r.headers.get("x-is"), await r.text()].join(" "), e => e.name)');
    const { request: { request: id }, isBlocked, intercepts } = await client.heard(event);
    assert.deepEqual([isBlocked, intercepts], [true, [intercept]]);
    await act(id);
    await ok('network.removeIntercept', { intercept });
    return got;
  };
  const text = value => ({ type: 'string', value });
  assert.equal(await stopped('beforeRequestSent', 'network.beforeRequestSent', id => ok('network.continueRequest', { request: id, method: 'PUT', body: text('other'), headers: [{ name: 'X-New', value: text('1') }] })), '200 data the data');
  assert.deepEqual([seen[0].method, seen[0].body, seen[0].headers['x-new']], ['PUT', 'other', '1']);
  assert.equal(await stopped('beforeRequestSent', 'network.beforeRequestSent', id => ok('network.failRequest', { request: id })), 'TypeError');
  assert.equal(await stopped('beforeRequestSent', 'network.beforeRequestSent', id => ok('network.provideResponse', { request: id, statusCode: 201, headers: [{ name: 'x-is', value: text('mine') }], body: text('made') })), '201 mine made');
  assert.deepEqual(seen, [], 'a request that was answered here was sent all the same');
  assert.equal(await stopped('responseStarted', 'network.responseStarted', id => ok('network.continueResponse', { request: id, statusCode: 203, headers: [{ name: 'x-is', value: text('later') }] })), '203 later the data');
  const { intercept } = await ok('network.addIntercept', { phases: ['authRequired'] });
  const entering = client.send('browsingContext.navigate', { context, url: `${origin}/secret`, wait: 'complete' });
  const { request: { request: locked } } = await client.heard('network.authRequired');
  await ok('network.continueWithAuth', { request: locked, action: 'provideCredentials', credentials: { type: 'password', username: 'me', password: 'word' } });
  assert.equal((await entering).type, 'success');
  assert.equal(await run('document.title'), 'In');
  await ok('network.removeIntercept', { intercept });
  const { collector } = await ok('network.addDataCollector', { dataTypes: ['request', 'response'], maxEncodedDataSize: 1000 });
  client.events.length = 0;
  await run('fetch("/data", {method: "POST", body: "sent"}).then(r => r.text())');
  const { request: { request: kept } } = await client.heard('network.responseCompleted');
  for (const [dataType, value] of [['request', 'sent'], ['response', 'the data']]) assert.deepEqual((await ok('network.getData', { request: kept, dataType })).bytes, text(value));
  await ok('network.disownData', { request: kept, dataType: 'response', collector });
  await no('no such network data', 'network.getData', { request: kept, dataType: 'response' });
  await ok('network.removeDataCollector', { collector });
  await ok('network.setExtraHeaders', { headers: [{ name: 'X-All', value: text('yes') }] });
  await go('/two');
  assert.equal(seen.at(-1).headers['x-all'], 'yes');
  await ok('network.setExtraHeaders', { headers: [] });
  await ok('session.unsubscribe', { subscriptions: [net] });

  // ----------------------------------------------- cookies and user contexts
  const { userContext: apart } = await ok('browser.createUserContext');
  const { context: guest } = await ok('browsingContext.create', { type: 'window', userContext: apart });
  await ok('storage.setCookie', { cookie: { name: 'a', value: text('1'), domain: '127.0.0.1', sameSite: 'lax' } });
  assert.deepEqual((await ok('storage.getCookies', { filter: { name: 'a' } })).cookies.map(c => [c.value.value, c.sameSite, c.domain]), [['1', 'lax', '127.0.0.1']]);
  assert.deepEqual((await ok('storage.getCookies', { partition: { type: 'context', context: guest } })).cookies, [], 'a user context has the cookies of another');
  assert.equal(await run('document.cookie'), 'a=1');
  await ok('storage.deleteCookies', { filter: { name: 'a' } });
  assert.equal(await run('document.cookie'), '');
  // A frame of another site has the cookies that other sites may have, and an
  // origin has its own and those that were kept for its pages.
  const secret = { secure: true, sameSite: 'none' };
  for (const [name, domain, rest] of [['lax', 'localhost', {}], ['none', 'localhost', secret], ['page', '127.0.0.1', {}]]) await ok('storage.setCookie', { cookie: { name, value: text('1'), domain, ...rest } });
  await ok('storage.setCookie', { cookie: { name: 'kept', value: text('1'), domain: 'localhost', ...secret }, partition: { type: 'storageKey', sourceOrigin: origin } });
  await ok('storage.setCookie', { cookie: { name: 'away', value: text('1'), domain: 'localhost', ...secret }, partition: { type: 'storageKey', sourceOrigin: 'http://away.test' } });
  await go('/framed');
  await run(`new Promise(done => { const f = document.createElement('iframe'); f.onload = done; f.src = '${abroad}/two'; document.body.append(f); })`, { awaitPromise: true });
  const [{ children: [near, far] }] = (await ok('browsingContext.getTree', { root: context })).contexts;
  const names = async partition => (await ok('storage.getCookies', { partition })).cookies.map(c => c.name).sort().join();
  const inFrame = frame => names({ type: 'context', context: frame.context }), ofOrigin = sourceOrigin => names({ type: 'storageKey', sourceOrigin });
  assert.deepEqual([far.url, await inFrame(far), await inFrame(near), await names({ type: 'context', context })], [`${abroad}/two`, 'kept,none', 'kept,lax,none,page', 'kept,lax,none,page']);
  assert.deepEqual([await ofOrigin(origin), await ofOrigin(abroad), await ofOrigin('http://away.test')], ['kept,page', 'lax,none', 'away']);
  await ok('storage.deleteCookies', { partition: { type: 'storageKey', sourceOrigin: origin } });
  assert.equal(await names({ type: 'storageKey' }), 'away,lax,none');
  await ok('storage.deleteCookies');
  // So does it have to ask for its storage.
  const mayStore = async frame => (await ok('script.evaluate', { expression: "navigator.permissions.query({ name: 'storage-access' }).then(s => s.state)", target: { context: frame.context }, awaitPromise: true })).result.value;
  const states = async () => [await mayStore({ context }), await mayStore(near), await mayStore(far)];
  const allow = (state, rest) => ok('permissions.setPermission', { descriptor: { name: 'storage-access' }, state, origin, ...rest });
  assert.deepEqual(await states(), ['granted', 'prompt', 'prompt']);
  await allow('granted', { embeddedOrigin: abroad });
  assert.deepEqual(await states(), ['granted', 'prompt', 'granted']);
  await allow('denied', { embeddedOrigin: abroad });
  assert.deepEqual(await states(), ['granted', 'prompt', 'prompt'], 'a page is told that it was refused');
  await allow('prompt');
  assert.deepEqual(await states(), ['prompt', 'prompt', 'prompt']);
  await no('invalid argument', 'browser.removeUserContext', { userContext: 'default' });
  await no('unsupported operation', 'browser.createUserContext', { acceptInsecureCerts: true });
  await no('unsupported operation', 'browser.createUserContext', { proxy: { proxyType: 'manual', httpProxy: '127.0.0.1:1' } });

  // ---------------------------------------------------------------- emulation
  await ok('emulation.setTimezoneOverride', { timezone: 'Asia/Tokyo', contexts: [context] });
  await ok('emulation.setLocaleOverride', { locale: 'sv-SE', userContexts: ['default'] });
  await ok('emulation.setUserAgentOverride', { userAgent: 'Mine/1' });
  assert.equal(await run('[new Date(0).getHours(), navigator.language, navigator.userAgent].join()'), '9,sv-SE,Mine/1');
  await ok('emulation.setTimezoneOverride', { timezone: null, contexts: [context] });
  await ok('emulation.setLocaleOverride', { locale: null, userContexts: ['default'] });
  await ok('emulation.setUserAgentOverride', { userAgent: null });
  assert.equal(await run('navigator.userAgent.includes("Mine")'), false);
  await no('invalid argument', 'emulation.setTimezoneOverride', { timezone: 'Nowhere/None', contexts: [context] });

  // -------------------------------------------------------- files that go in or out
  await go('/files');
  writeFileSync(join(folder, 'in.txt'), 'words');
  const { nodes: [input] } = await ok('browsingContext.locateNodes', { context, locator: { type: 'css', value: '#file' } });
  await ok('input.setFiles', { context, element: { sharedId: input.sharedId }, files: [join(folder, 'in.txt'), join(folder, 'none.txt')] });
  assert.equal(await run('Promise.all([...file.files].map(async f => f.name + "=" + await f.text())).then(all => all.join())'), 'in.txt=words,none.txt=');
  await ok('browser.setDownloadBehavior', { downloadBehavior: { type: 'allowed', destinationFolder: folder } });
  await ok('session.subscribe', { events: ['browsingContext.downloadWillBegin', 'browsingContext.downloadEnd', 'input.fileDialogOpened'] });
  await run('{ const a = document.body.appendChild(document.createElement("a")); a.href = "/file"; a.download = ""; a.click(); }');
  const saved = await client.heard('browsingContext.downloadEnd');
  assert.equal(client.take('browsingContext.downloadWillBegin')[0].suggestedFilename, 'a.txt');
  assert.deepEqual([saved.status, saved.context, readFileSync(saved.filepath, 'utf8')], ['complete', context, 'saved']);
  client.events.length = 0;
  await ok('browser.setDownloadBehavior', { downloadBehavior: { type: 'denied' } });
  // A window that opens only for a file is no place to look for it.
  const { subscription: starts } = await ok('session.subscribe', { events: ['browsingContext.navigationStarted'], contexts: [context] });
  await run('{ const a = document.body.appendChild(document.createElement("a")); a.href = "/file"; a.target = "_blank"; a.click(); a.remove(); }', { userActivation: true });
  const filed = await client.heard('browsingContext.downloadWillBegin'), [began] = client.take('browsingContext.navigationStarted');
  assert.deepEqual([filed.context, filed.navigation, filed.url, (await client.heard('browsingContext.downloadEnd')).context], [context, began.navigation, began.url, context]);
  await ok('session.unsubscribe', { subscriptions: [starts] });
  for (const { context: id } of (await ok('browsingContext.getTree', {})).contexts) if (id !== context) await ok('browsingContext.close', { context: id });
  client.events.length = 0;
  await run('document.querySelector("a").click()');
  assert.equal((await client.heard('browsingContext.downloadEnd')).status, 'canceled');
  await ok('input.performActions', { context, actions: [{ type: 'pointer', id: 'mouse', actions: [{ type: 'pointerMove', x: 10, y: 10 }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }] }] });
  const dialog = await client.heard('input.fileDialogOpened');
  assert.deepEqual([dialog.context, dialog.multiple, dialog.element.sharedId], [context, true, input.sharedId]);

  // ------------------------------------------------------- pictures and prints
  await ok('browsingContext.setViewport', { context, viewport: { width: 400, height: 300 }, devicePixelRatio: 2 });
  const png = Buffer.from((await ok('browsingContext.captureScreenshot', { context })).data, 'base64');
  assert.deepEqual([png.toString('latin1', 1, 4), png.readUInt32BE(16), png.readUInt32BE(20)], ['PNG', 800, 600]);
  assert.match(Buffer.from((await ok('browsingContext.print', { context })).data, 'base64').toString('latin1'), /^%PDF-/);

  // ------------------------------------------------ what there isn't, by name
  for (const [method, params] of [
    ['bluetooth.simulateAdapter', { context, state: 'powered-on' }], ['webExtension.install', { extensionData: { type: 'path', path: '/none' } }],
    ['browsingContext.startScreencast', { context }], ['emulation.setScrollbarTypeOverride', { scrollbarType: 'classic', contexts: [context] }],
    ['userAgentClientHints.setClientHintsOverride', { clientHints: { mobile: true }, contexts: [context] }],
  ]) assert((await no('unsupported operation', method, params)).message.length > 5);

  // ------------------------------------------------------------------ the end
  await ok('browser.removeUserContext', { userContext: apart });
  await no('no such frame', 'browsingContext.getTree', { root: guest });
  assert.equal((await classic('DELETE', `/session/${sessionId}`)).status, 200);
  await client.closed;
  // The next session starts anew.
  const next = await Client.open(socket);
  await next.ok('session.new', { capabilities: {} });
  const { contexts } = await next.ok('browsingContext.getTree');
  assert.deepEqual(contexts.map(it => it.url), ['about:blank']);
  assert.deepEqual((await next.ok('browser.getUserContexts')).userContexts, [{ userContext: 'default' }]);
  await next.ok('browser.close');
  await next.closed;
  await until(async () => (await classic('GET', '/status')).value.ready, 'the session did not end');
  await together({ port, classic });
  assert.equal(forbidden, 0);
  console.log(`webdriver bidi: passed on the ${native ? 'native' : 'Node'} host`);
} finally {
  await stop();
  for (const server of [other, fixture, secure]) { server.close(); server.closeAllConnections(); }
  rmSync(folder, { recursive: true, force: true });
}
