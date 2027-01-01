// The WebDriver Classic server of tools/webdriver.mjs, over its wire: what it
// refuses, and the commands that stock WPT fixtures build on.
// KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { createServer as createPlain } from 'node:net';
import { fileURLToPath } from 'node:url';

const tool = fileURLToPath(new URL('../tools/webdriver.mjs', import.meta.url)), native = process.env.KS_HOST;
const ELEMENT = 'element-6066-11e4-a52e-4f735466cecf', SHADOW = 'shadow-6066-11e4-a52e-4f735466cecf';
const WINDOW = 'window-fcc6-11e5-b4f8-330a88ab9d7f', FRAME = 'frame-075b-4da1-b6ba-e579c2d3230a';
const hostArgs = ['--host', native ? 'native' : 'node', ...native ? ['--program', native] : []];
const listen = async server => { server.listen(0, '127.0.0.1'); await once(server, 'listening'); return server.address().port; };

// ------------------------------------------------- what it will not start with
for (const origin of ['http://example.org:80', 'https://192.0.2.1:443', 'http://10.0.0.1:8000', 'http://0.0.0.0:8000', 'http://127.0.0.1', 'http://127.0.0.1:0',
  'file:///tmp', 'http://test.example:80', '*', 'http://*:8000', 'http://127.0.0.1.example.org:80', 'http://user@127.0.0.1:80', 'http://127.0.0.1:80/path']) {
  const { status, stderr } = spawnSync(process.execPath, [tool, ...hostArgs, '--fixture-origin', origin], { encoding: 'utf8', timeout: 20000 });
  assert.notEqual(status, 0, origin);
  assert.match(stderr, /not a loopback fixture origin/, origin);
}
assert.match(spawnSync(process.execPath, [tool, ...hostArgs], { encoding: 'utf8', timeout: 20000 }).stderr, /name at least one --fixture-origin/);
if (native) assert.match(spawnSync(process.execPath, [tool, ...hostArgs, '--fixture-origin', 'http://site.test:80,http://*.site.test:80'], { encoding: 'utf8', timeout: 20000 }).stderr, /exact names only: \*\.site\.test/);

// -------------------------------------------------------------------- fixtures
const pages = {
  '/form': `<!doctype html><title>Form</title><style>body{margin:0}#cover{position:absolute;top:300px;width:100px;height:50px;background:red}</style>
    <input id=text value=ab><input id=box type=checkbox><button id=go onclick="this.textContent='gone'">go</button><textarea id=area></textarea>
    <select id=list><option>one<option>two</select><p id=words>Some  <b>bold</b> words</p><a href="/next">Go on</a>
    <button id=under style="position:absolute;top:310px;left:10px">under</button><div id=cover></div><div id=none style="display:none">x</div>
    <div id=open></div><div id=closed></div><script>
    document.getElementById('open').attachShadow({mode:'open'}).innerHTML='<i>in</i>';document.getElementById('closed').attachShadow({mode:'closed'}).innerHTML='<u>in</u>'</script>`,
  '/next': '<!doctype html><title>Next</title><p>next',
  '/frames': '<!doctype html><title>Frames</title><iframe src="/inner"></iframe>',
  '/inner': '<!doctype html><title>Inner</title><p id=here>here</p><iframe src="/next"></iframe>',
  '/pages': `<!doctype html><style>div{break-after:page}</style>${[1, 2, 3, 4, 5].map(n => `<div>Page ${n}</div>`).join('')}`,
  '/close': '<!doctype html><a href="javascript:window.close()">close</a>',
};
const seen = [];
let forbidden = 0;
const other = createServer((req, res) => { forbidden++; res.end('no'); }), foreign = await listen(other);
const fixture = createServer((req, res) => {
  seen.push(req.url);
  if (req.url === '/away') { res.writeHead(302, { location: `http://127.0.0.1:${foreign}/` }).end(); return; }
  if (req.url === '/reach') {
    res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><title>Reach</title><img src="http://127.0.0.1:${foreign}/img"><iframe src="http://127.0.0.1:${foreign}/frame"></iframe>
      <script>window.said = []; fetch('http://127.0.0.1:${foreign}/fetch', { mode: 'no-cors' }).then(() => said.push('reached'), () => said.push('refused'));</script>`);
    return;
  }
  const page = pages[req.url.split('?')[0]];
  res.writeHead(page ? 200 : 404, { 'content-type': 'text/html', ...req.url.startsWith('/form') && { 'set-cookie': 'plain=1; Expires=Wed, 09 Jun 2100 10:18:14' } });
  res.end(page ?? '');
});
const origin = `http://127.0.0.1:${await listen(fixture)}`, named = ['site.test', 'www.site.test'].map(name => origin.replace('127.0.0.1', name));
// Says a TLS alert to whatever comes, so no handshake with it can end well.
let handshakes = 0;
const untrusted = createPlain(socket => { handshakes++; socket.on('error', () => {}); socket.end(Buffer.from([0x15, 3, 1, 0, 2, 2, 40])); }), secure = await listen(untrusted);

const child = spawn(process.execPath, [tool, ...hostArgs, '--fixture-origin', [origin, ...named].join(), ...native ? [] : ['--fixture-origin', `https://127.0.0.1:${secure}`]],
  // Loading settings around the tool do not reach the host: it would not start with these.
  { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, KS_FIXTURE_CA: '/nonexistent/ca.pem', KS_FIXTURE_H2: 'none', KS_FIXTURE_PROXY: 'none' } });
const ended = once(child, 'exit');
const port = await new Promise((resolve, reject) => {
  let said = '';
  child.stdout.on('data', part => { const found = /listening on http:\/\/127\.0\.0\.1:(\d+)\//.exec(said += part); if (found) resolve(Number(found[1])); });
  child.once('exit', code => reject(new Error(`the server ended with ${code}`)));
});

const send = (method, path, body, headers = {}) => new Promise((resolve, reject) => {
  const text = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body);
  const sent = request({ host: '127.0.0.1', port, method, path, headers: { 'content-length': Buffer.byteLength(text), ...headers }, timeout: 40000 }, async answer => {
    let said = '';
    for await (const part of answer) said += part;
    resolve({ status: answer.statusCode, ...JSON.parse(said) });
  });
  sent.on('timeout', () => sent.destroy(new Error(`no answer to ${method} ${path}`)));
  sent.on('error', reject);
  sent.end(text);
});
const ok = async (...args) => { const { status, value } = await send(...args); assert.equal(status, 200, `${args[0]} ${args[1]}: ${JSON.stringify(value)}`); return value; };
const no = async (error, status, ...args) => {
  const { status: got, value } = await send(...args);
  assert.deepEqual([value?.error, got], [error, status], `${args[0]} ${args[1]}: ${JSON.stringify(value)}`);
  assert.equal(typeof value.message, 'string');
  assert.equal(typeof value.stacktrace, 'string');
  return value;
};
const until = async (test, what) => { for (const end = Date.now() + 10000; ;) { const got = await test(); if (got) return got; assert(Date.now() < end, what); await new Promise(done => setTimeout(done, 20)); } };

try {
  // ------------------------------------------------------- who may drive it
  assert.equal((await ok('GET', '/status')).ready, true);
  for (const headers of [{ origin }, { origin: 'null' }, { 'sec-fetch-site': 'cross-site' }, { host: `rebound.example:${port}` }, { host: '127.0.0.1:1' }]) {
    await no('unknown error', 500, 'GET', '/status', undefined, headers);
    await no('unknown error', 500, 'POST', '/session', { capabilities: {} }, headers);
  }
  await no('unknown command', 404, 'GET', '/nothing');
  await no('unknown method', 405, 'GET', '/session');
  await no('invalid argument', 400, 'POST', '/session', '{');
  await no('session not created', 500, 'POST', '/session', { capabilities: { alwaysMatch: { acceptInsecureCerts: true } } });
  await no('invalid argument', 400, 'POST', '/session', { capabilities: { alwaysMatch: { webSocketUrl: 'yes' } } });
  await no('invalid argument', 400, 'POST', '/session', { capabilities: { alwaysMatch: { timeouts: { other: 1 } } } });

  let session, path;
  const start = async (capabilities = {}) => {
    session = await ok('POST', '/session', { capabilities: { alwaysMatch: capabilities } });
    path = `/session/${session.sessionId}`;
    return session.capabilities;
  };
  const get = name => ok('GET', path + name), post = (name, body = {}) => ok('POST', path + name, body), remove = name => ok('DELETE', path + name);
  const find = async (value, using = 'css selector') => (await post('/element', { using, value }))[ELEMENT];
  const script = (source, ...args) => post('/execute/sync', { script: source, args });
  const go = url => post('/url', { url: url.startsWith('/') ? origin + url : url });

  const capabilities = await start({ timeouts: { script: 5000 } });
  assert.equal(capabilities.browserName, 'goose-surf');
  assert.equal(capabilities.acceptInsecureCerts, false);
  assert.deepEqual(capabilities.timeouts, { implicit: 0, pageLoad: 300000, script: 5000 });
  assert.equal(capabilities.webSocketUrl, undefined);
  assert.equal((await ok('GET', '/status')).ready, false);
  await no('session not created', 500, 'POST', '/session', { capabilities: {} });
  await post('/timeouts', { other: 1, implicit: 10 });
  assert.deepEqual(await get('/timeouts'), { implicit: 10, pageLoad: 300000, script: 5000 });

  // ------------------------------------------- only designated fixture origins
  await no('unknown error', 500, 'POST', `${path}/url`, { url: `http://127.0.0.1:${foreign}/` });
  await no('unknown error', 500, 'POST', `${path}/url`, { url: 'http://unlisted.test/' });
  await no('unknown error', 500, 'POST', `${path}/url`, { url: 'http://192.0.2.1/' });
  await no('unknown error', 500, 'POST', `${path}/url`, { url: origin + '/away' });
  await no('unknown error', 500, 'POST', `${path}/url`, { url: 'file:///etc/hostname' });
  await no('invalid argument', 400, 'POST', `${path}/url`, { url: '/form' });
  await go('/reach');
  assert.deepEqual(await until(async () => { const list = await script('return window.said'); return list.length && list; }, 'the fetch did not end'), ['refused']);
  assert.equal(forbidden, 0, 'a page reached a server that is no fixture');
  // The listed names are this machine, and no name next to them is.
  for (const own of named) {
    await go(own + '/form');
    assert.deepEqual([await get('/url'), (await get('/cookie')).map(it => it.domain)], [own + '/form', [new URL(own).hostname]]);
  }
  seen.length = 0;
  for (const name of ['other.site.test', 'www.www.site.test', 'site.test.example.org', 'localhost'])
    await no('unknown error', 500, 'POST', `${path}/url`, { url: origin.replace('127.0.0.1', name) + '/form' });
  await no('unknown error', 500, 'POST', `${path}/url`, { url: `http://site.test:${foreign}/` });
  assert.deepEqual([seen, forbidden], [[], 0]);
  // Certificates are checked, whatever a client asks for.
  await no('unknown error', 500, 'POST', `${path}/url`, { url: `https://127.0.0.1:${secure}/` });
  if (native) assert.equal(handshakes, 0);

  // --------------------------------------------------- Global Privacy Control
  assert.deepEqual(await get('/privacy'), { gpc: false });
  for (const gpc of [undefined, null, 1, 'true', [], {}]) await no('invalid argument', 400, 'POST', `${path}/privacy`, { gpc });
  assert.deepEqual([await post('/privacy', { gpc: true }), await get('/privacy')], [{ gpc: true }, { gpc: true }]);
  await go('/next');
  assert.equal(await script('return navigator.globalPrivacyControl'), true);

  // ---------------------------------------------------- documents and elements
  await go('/form');
  assert.deepEqual([await get('/url'), await get('/title')], [`${origin}/form`, 'Form']);
  assert.match(await get('/source'), /<title>Form<\/title>/);
  const text = await find('#text'), missing = await no('no such element', 404, 'POST', `${path}/element`, { using: 'css selector', value: '#nowhere' });
  assert.match(missing.message, /nowhere/);
  await no('invalid selector', 400, 'POST', `${path}/element`, { using: 'css selector', value: '[' });
  assert.equal((await post('/elements', { using: 'xpath', value: '//input' })).length, 2);
  assert.equal(await get(`/element/${text}/name`), 'input');
  assert.equal(await get(`/element/${await find('#words')}/text`), 'Some bold words');
  assert.equal(await get(`/element/${await find('#box')}/selected`), false);
  await post(`/element/${await find('#box')}/click`);
  assert.equal(await get(`/element/${await find('#box')}/selected`), true);
  await post(`/element/${text}/value`, { text: 'cé' });
  assert.equal(await get(`/element/${text}/property/value`), 'abcé');
  await post(`/element/${text}/clear`);
  assert.equal(await get(`/element/${text}/property/value`), '');
  await post(`/element/${await find('#list option:last-child')}/click`);
  assert.equal(await script('return document.getElementById("list").value'), 'two');
  await no('element click intercepted', 400, 'POST', `${path}/element/${await find('#under')}/click`, {});
  await no('element not interactable', 400, 'POST', `${path}/element/${await find('#none')}/click`, {});
  assert.equal(await get(`/element/${await find('#go')}/computedrole`), 'button');
  assert.equal(await get(`/element/${await find('#go')}/computedlabel`), 'go');
  for (const [host, tag] of [['open', 'i'], ['closed', 'u']]) {
    const root = (await get(`/element/${await find(`#${host}`)}/shadow`))[SHADOW], inner = await post(`/shadow/${root}/element`, { using: 'css selector', value: tag });
    assert.equal(await get(`/element/${inner[ELEMENT]}/text`), 'in', host);
  }
  await no('no such shadow root', 404, 'GET', `${path}/element/${text}/shadow`);
  // A cookie's date without a zone is in UTC, and one without SameSite says so.
  assert.deepEqual(await get('/cookie/plain'), { name: 'plain', value: '1', path: '/', domain: '127.0.0.1', secure: false, httpOnly: false, expiry: Date.UTC(2100, 5, 9, 10, 18, 14) / 1000, sameSite: 'None' });
  await no('invalid cookie domain', 400, 'POST', `${path}/cookie`, { cookie: { name: 'a', value: 'b', domain: 'example.org' } });
  await remove('/cookie');
  assert.deepEqual(await get('/cookie'), []);

  // ------------------------------------------------------------------- scripts
  assert.deepEqual(await script('return [arguments[0].id, {a: [null, undefined, 1.5]}, window]', { [ELEMENT]: text }), ['text', { a: [null, null, 1.5] }, { [WINDOW]: await get('/window') }]);
  assert.equal(await post('/execute/async', { script: 'const done = arguments[1]; setTimeout(() => done(arguments[0] + 1), 5)', args: [41] }), 42);
  assert.equal(await script('return Promise.resolve(7)'), 7);
  assert.match((await no('javascript error', 500, 'POST', `${path}/execute/sync`, { script: 'throw new TypeError("mine")', args: [] })).message, /TypeError: mine/);
  await no('javascript error', 500, 'POST', `${path}/execute/sync`, { script: 'const a = {}; a.a = a; return a', args: [] });
  await post('/timeouts', { script: 50 });
  await no('script timeout', 500, 'POST', `${path}/execute/async`, { script: '', args: [] });
  await post('/timeouts', { script: 5000 });

  // ------------------------------------------------------------------- actions
  await go('/form');
  await no('stale element reference', 404, 'GET', `${path}/element/${text}/text`);
  await script('window.log = []; for (const type of ["mousedown", "mouseup", "click", "dblclick", "keydown"]) addEventListener(type, e => log.push(e.key ?? type))');
  const at = { type: 'pointerMove', x: 0, y: 0, origin: { [ELEMENT]: await find('#area') } }, down = { type: 'pointerDown', button: 0 }, up = { type: 'pointerUp', button: 0 };
  await post('/actions', { actions: [{ type: 'pointer', id: 'mouse', actions: [at, down, up, down, up] }] });
  assert.deepEqual(await script('return log.splice(0)'), ['mousedown', 'mouseup', 'click', 'mousedown', 'mouseup', 'click', 'dblclick']);
  await post('/actions', { actions: [{ type: 'key', id: 'keys', actions: [{ type: 'keyDown', value: '\uE008' }, { type: 'keyDown', value: 'x' }] }] });
  await remove('/actions');
  assert.deepEqual(await script('return [log, document.getElementById("area").value]'), [['Shift', 'X'], 'X']);
  await no('move target out of bounds', 500, 'POST', `${path}/actions`, { actions: [{ type: 'pointer', id: 'mouse', actions: [{ type: 'pointerMove', x: -5, y: 0 }] }] });
  await no('invalid argument', 400, 'POST', `${path}/actions`, { actions: [{ type: 'pointer', id: 'mouse', actions: [{ type: 'pointerDown', button: -1 }] }] });

  // -------------------------------------------------------------------- frames
  await go('/frames');
  await post('/frame', { id: 0 });
  assert.equal(await get(`/element/${await find('#here')}/text`), 'here');
  assert.equal(await script('return document.title'), 'Inner');
  assert.deepEqual(Object.keys(await script('return window')), [FRAME]);
  await post('/frame', { id: { [ELEMENT]: await find('iframe') } });
  assert.equal(await script('return document.title'), 'Next');
  assert.equal(await get('/title'), 'Frames');
  await post('/frame/parent');
  assert.equal(await script('return document.title'), 'Inner');
  await no('no such frame', 404, 'POST', `${path}/frame`, { id: 5 });
  await no('no such window', 404, 'POST', `${path}/execute/sync`, { script: 'window.frameElement.remove()', args: [] });
  await no('no such window', 404, 'GET', `${path}/url`);
  await post('/frame', { id: null });
  assert.equal(await get('/url'), `${origin}/frames`);

  // ------------------------------------------------------- history and windows
  await go('/next');
  await post('/back');
  assert.equal(await get('/title'), 'Frames');
  await post('/forward');
  assert.equal(await get('/title'), 'Next');
  const length = await script('return history.length');
  await go('/next');
  assert.equal(await script('return history.length'), length, 'the same address made another entry');
  await post('/refresh');
  const first = await get('/window'), { handle, type } = await post('/window/new', { type: 'window' });
  assert.equal(type, 'window');
  assert.deepEqual((await get('/window/handles')).sort(), [first, handle].sort());
  assert.equal(await get('/window'), first);
  await post('/window', { handle });
  await go('/close');
  assert.equal(await script('return history.length'), 1, 'the empty first document stayed in the history');
  await post(`/element/${await find('a')}/click`);
  await until(async () => (await get('/window/handles')).length === 1, 'window.close() did not close the window');
  await no('no such window', 404, 'GET', `${path}/title`);
  await no('no such window', 404, 'POST', `${path}/window`, { handle });
  await post('/window', { handle: first });
  assert.deepEqual(await post('/window/rect', { x: 30, y: 40, width: 700, height: 500 }), { x: 30, y: 40, width: 700, height: 500 });
  const state = () => script('return [screenX, screenY, outerWidth, outerHeight, document.hidden, !!document.fullscreenElement]');
  assert.deepEqual(await state(), [30, 40, 700, 500, false, false]);
  await post('/window/minimize');
  assert.deepEqual(await state(), [30, 40, 700, 500, true, false]);
  await post('/window/fullscreen');
  assert.deepEqual(await state(), [0, 0, 1920, 1080, false, true]);
  await post('/window/maximize');
  assert.deepEqual(await state(), [0, 0, 1920, 1080, false, false]);

  // ------------------------------------------------------------------- prompts
  await no('no such alert', 404, 'GET', `${path}/alert/text`);
  await script('window.got = 0; setTimeout(() => { got = prompt("Name?", "me"); })');
  await until(async () => (await send('GET', `${path}/alert/text`)).value === 'Name?', 'no prompt');
  await post('/alert/text', { text: 'you' });
  await post('/alert/accept');
  assert.equal(await script('return got'), 'you');
  await script('setTimeout(() => { got = confirm("Sure?"); })');
  await until(async () => (await send('GET', `${path}/alert/text`)).value === 'Sure?', 'no prompt');
  const blocked = await no('unexpected alert open', 500, 'GET', `${path}/title`);
  assert.deepEqual(blocked.data, { text: 'Sure?' });
  assert.equal(await script('return got'), false);

  // ------------------------------------------------------- pictures and prints
  await post('/window/rect', { width: 400, height: 300 });
  const png = Buffer.from(await get('/screenshot'), 'base64');
  assert.deepEqual([png.toString('latin1', 1, 4), png.readUInt32BE(16), png.readUInt32BE(20)], ['PNG', 400, 300]);
  assert.equal(await get('/screenshot'), png.toString('base64'), 'the same picture came out in other bytes');
  await go('/pages');
  const printed = async pageRanges => /\/Count (\d+)/.exec(Buffer.from(await post('/print', { pageRanges }), 'base64').toString('latin1'))[1];
  assert.deepEqual([await printed([]), await printed(['2-3', 5]), await printed(['4-'])], ['5', '3', '2']);
  await no('invalid argument', 400, 'POST', `${path}/print`, { pageRanges: ['3-2'] });

  // -------------------------------------------------- one session, then another
  await remove('');
  await no('invalid session id', 404, 'GET', `${path}/url`);
  assert.equal((await ok('GET', '/status')).ready, true);
  await start({ unhandledPromptBehavior: 'ignore' });
  assert.equal(await get('/url'), 'about:blank');
  assert.deepEqual(await get('/privacy'), { gpc: false }, 'a session kept the setting of another');
  await go('/next');
  assert.equal(await script('return navigator.globalPrivacyControl'), false);
  assert.deepEqual(await get('/cookie'), [], 'a session kept the cookies of another');
  assert.deepEqual(await remove('/window'), []);
  await no('invalid session id', 404, 'GET', `${path}/url`);
  assert.equal(forbidden, 0);
  console.log(`webdriver server: passed on the ${native ? 'native' : 'Node'} host`);
} finally {
  child.kill('SIGTERM');
  const [code] = await ended;
  for (const server of [other, fixture, untrusted]) { server.close(); server.closeAllConnections?.(); }
  assert.equal(code, 0, 'the server did not stop cleanly');
}
