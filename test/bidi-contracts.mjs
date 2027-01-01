// What a controller hears of a page over DevTools, and what it can have a page
// believe: navigations, frames, workers, requests, cookies and surroundings.
// Found with the stock WebDriver BiDi WPT. KS_HOST names a native host;
// without it the Node host runs.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createSecure } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { CookieJar } from '../host/cookies.mjs';
import { fixtureOrigins, launchHost } from '../tools/webdriver/cdp.mjs';
import { fixtureAuthority } from './fixture-ca.mjs';

// ----------------------------- a cookie with a partition is for one site only
{
  const jar = new CookieJar(), set = (name, value, partitionKey) => jar.setParam({ name, value, domain: 'b.test', path: '/', sameSite: 'None', secure: true, partitionKey });
  assert(set('a', 'all') && set('a', 'mine', { topLevelSite: 'https://a.test' }));
  assert(!set('a', 'none', { topLevelSite: 'data:,x' }));
  const sent = site => jar.header('https://b.test/', 'https://www.a.test/', false, () => site);
  assert.deepEqual([sent('https:a.test'), sent('https:c.test'), sent('http:a.test')], ['a=all; a=mine', 'a=all', 'a=all']);
  assert.deepEqual(jar.list().map(c => c.partitionKey?.topLevelSite), [undefined, 'https://a.test']);
  jar.remove({ name: 'a', domain: 'b.test', partitionKey: { topLevelSite: 'https://a.test' } });
  assert.deepEqual(jar.list().map(c => c.value), ['all']);
}

const pages = {
  '/one': '<!doctype html><title>One</title>', '/two': '<!doctype html><title>Two</title>',
  '/nested': '<!doctype html><iframe id=outer src="/middle"></iframe>', '/middle': '<!doctype html><iframe src="/one"></iframe>',
  '/hop': '<!doctype html><iframe src="/hopping"></iframe>', '/hopping': '<!doctype html><script>location.href = "/slow"</script>',
  '/slow': '<!doctype html><title>Slow</title>',
  '/stay': '<!doctype html><title>Stay</title><script>addEventListener("beforeunload", e => e.preventDefault())</script>',
  '/wide': '<!doctype html><style>body { margin: 0 } div { width: 1400px; height: 10px; background: red }</style><div></div><iframe src="/sheets"></iframe>',
  '/sheets': '<!doctype html><style>p { break-after: page }</style><p>1</p><p>2</p><p>3</p>',
  '/file': '<!doctype html><input type=file multiple style="position:absolute;left:0;top:0;width:200px;height:50px"><script>const seen = []; for (const type of ["change", "cancel"]) document.querySelector("input").addEventListener(type, e => seen.push(type))</script>',
  '/shared.js': 'onconnect = e => { e.ports[0].postMessage("ready"); }', '/service.js': 'onmessage = e => e.source.postMessage([navigator.userAgent, navigator.language])',
  '/strict': `<!doctype html><script>globalThis.later = async () => { await new Promise(done => setTimeout(done)); return eval("2 + 1"); };
    // Ways to have others call eval for the page.
    const sets = name => 'ran.push("' + name + '")';
    globalThis.ran = [];
    globalThis.lent = eval.bind(null, sets("bound"));
    Object.defineProperty(globalThis, "got", { get: eval.bind(null, sets("getter")) });
    Object.defineProperty(globalThis, "put", { set: eval });
    globalThis.proxied = new Proxy(function() {}, { apply: eval.bind(null, sets("proxy")) });
    globalThis.made = Function.bind(null, sets("Function"));
    addEventListener("lent", eval.bind(null, sets("listener")));
    dispatchEvent(new Event("lent"));
    queueMicrotask(eval.bind(null, sets("microtask")));
    requestAnimationFrame(eval.bind(null, sets("frame")));
    Promise.resolve(sets("then")).then(eval);
    new URLSearchParams([["a", sets("each")]]).forEach(eval);
    new ReadableStream({ start(c) { c.enqueue(sets("size")); } }, { size: eval, highWaterMark: 9 });
  </script>`,
  '/late.js': 'setTimeout(() => { throw new Error("late"); })',
};
const headers = {
  '/strict': { 'content-security-policy': "script-src 'unsafe-inline'" },
  '/embeds': { 'cross-origin-embedder-policy': 'require-corp' }, '/embedded': { 'cross-origin-embedder-policy': 'require-corp' },
  '/shared.js': { 'content-type': 'text/javascript' }, '/service.js': { 'content-type': 'text/javascript' }, '/late.js': { 'content-type': 'text/javascript' },
};
pages['/embeds'] = '<!doctype html><iframe src="/one"></iframe><iframe src="/embedded"></iframe><iframe srcdoc="<title>Srcdoc</title>"></iframe>';
pages['/embedded'] = '<!doctype html><title>Embedded</title>';
const seen = [];
const serve = async (req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  let body = '';
  for await (const part of req) body += part;
  seen.push({ path: pathname, method: req.method, headers: req.headers, body, servername: req.socket.servername });
  if (pathname === '/slow') await new Promise(done => setTimeout(done, 300));
  if (pathname === '/secret') {
    const right = req.headers.authorization === `Basic ${Buffer.from('me:word').toString('base64')}`;
    res.writeHead(right ? 200 : 401, { 'content-type': 'text/html', ...!right && { 'www-authenticate': 'Basic realm="r"' } }).end(right ? '<!doctype html><title>In</title>' : '<!doctype html><title>Out</title>');
    return;
  }
  if (pathname === '/data') { res.writeHead(200, { 'content-type': 'text/plain', 'x-is': 'data', 'access-control-allow-origin': '*', 'access-control-allow-headers': 'x-ask', 'access-control-expose-headers': 'x-is' }).end(req.method === 'OPTIONS' ? '' : 'the data'); return; }
  const page = pages[pathname];
  res.writeHead(page === undefined ? 404 : 200, { 'content-type': 'text/html', ...headers[pathname] }).end(page ?? 'nothing');
};
const server = createServer(serve);
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const { port } = server.address(), origin = `http://127.0.0.1:${port}`, other = `http://localhost:${port}`, native = process.env.KS_HOST;
const authority = fixtureAuthority(), { cert, key } = authority.issue(), secure = createSecure({ cert, key }, serve), folder = mkdtempSync(join(tmpdir(), 'goose-surf-contracts-'));
secure.listen(0, '127.0.0.1');
await once(secure, 'listening');
const safe = `https://localhost:${secure.address().port}`;
writeFileSync(join(folder, 'ca.pem'), authority.pem);
const host = await launchHost({ native: !!native, program: native || undefined, origins: fixtureOrigins([origin, other, safe]), certificates: join(folder, 'ca.pem') });

// ------------------------------------------------------ a client and its pages
const until = async (test, what) => {
  for (const end = Date.now() + 10000; ;) {
    const got = await test();
    if (got) return got;
    assert(Date.now() < end, typeof what === 'function' ? what() : what);
    await new Promise(done => setTimeout(done, 10));
  }
};
const connect = async () => {
  const cdp = await host.open(), events = [];
  cdp.listen(event => events.push(event));
  const heard = (method, test = () => true) => until(() => events.find(e => e.method === method && test(e.params, e)), () => `no ${method} in ${events.map(e => e.method)}`);
  const attach = async targetId => {
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const send = (method, params) => cdp.send(method, params, sessionId);
    await send('Page.enable');
    return {
      targetId, sessionId, send,
      async evaluate(expression, options = {}) {
        const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, ...options });
        assert(!exceptionDetails, exceptionDetails?.exception?.description);
        return result.value;
      },
      async go(url) {
        events.length = 0;
        const said = await send('Page.navigate', { url: url.startsWith('/') ? origin + url : url });
        assert.equal(said.errorText, undefined);
        await heard('Page.loadEventFired', (_, e) => e.sessionId === sessionId);
        return said;
      },
      // The names, or what `read` makes of them, of this page's events so far.
      told: (read, ...methods) => events.filter(e => e.sessionId === sessionId && methods.includes(e.method)).map(e => read(e.params, e.method)),
      close: () => cdp.send('Target.closeTarget', { targetId }),
    };
  };
  const open = async (options = {}) => attach((await cdp.send('Target.createTarget', { url: 'about:blank', ...options })).targetId);
  return { cdp, events, heard, attach, open };
};

const first = await connect(), { cdp, events, heard, open } = first;
try {
  // ------------------------------------------- one window has the focus, or all
  const focus = page => page.evaluate('document.hasFocus()');
  {
    const a = await open({ newWindow: true }), b = await open({ newWindow: true });
    assert.deepEqual([await focus(a), await focus(b)], [true, true], 'Chrome without a screen gives every window the focus');
    await assert.rejects(cdp.send('Kitesurf.setWindowFocus', { exclusive: true }), /open already/);
    await a.close();
    await b.close();
    const single = await connect();
    await single.cdp.send('Kitesurf.setWindowFocus', { exclusive: true });
    const [c, d] = [await single.open({ newWindow: true }), await single.open({ newWindow: true })];
    assert.deepEqual([await focus(c), await focus(d)], [false, true]);
    await single.cdp.send('Target.activateTarget', { targetId: c.targetId });
    assert.deepEqual([await focus(c), await focus(d)], [true, false]);
    const behind = await single.open({ newWindow: true, background: true });
    assert.deepEqual([await focus(c), await focus(behind)], [true, false], 'a window that opened behind another took the focus');
    await c.close();
    await until(() => focus(d), 'the window before the one that closed did not get the focus');
    single.cdp.close();
  }
  // ----------------- strings that a client's code runs where the page may not
  {
    const wait = 'await new Promise(done => setTimeout(done));', refused = code => `(async () => { try { return await (${code}); } catch (e) { return e.name; } })()`;
    const own = `(async () => { ${wait} return eval('eval("2 + 1")'); })()`;
    // Only a direct eval is surely the client's own.
    const others = `(async () => { ${wait} for (const run of [() => (0, eval)('ran.push(1)'), () => new Function('ran.push(2)')(), () => lent(), () => got, () => { put = 'ran.push(3)'; }, () => proxied(), () => made()()]) try { run(); } catch (e) { if (e.name !== 'EvalError') throw e; } return ran.join(); })()`;
    for (const enabled of [false, true]) {
      const client = await connect();
      await client.cdp.send('Kitesurf.setClientEvals', { enabled });
      const page = await client.open();
      await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `globalThis.mine = async () => { ${wait} return eval('2 + 1'); }` });
      await page.go('/strict');
      assert.equal(await page.evaluate('eval("2 + 1")'), 3);
      assert.deepEqual([await page.evaluate(refused(own)), await page.evaluate(refused('mine()')), await page.evaluate(refused('later()'))],
        enabled ? [3, 3, 'EvalError'] : ['EvalError', 'EvalError', 'EvalError']);
      await page.evaluate('new Promise(done => requestAnimationFrame(() => setTimeout(done)))');
      assert.equal(await page.evaluate(others), '', 'others called eval for the page');
      await assert.rejects(client.cdp.send('Kitesurf.setClientEvals', { enabled }), /open already/);
      await page.close();
      client.cdp.close();
    }
  }
  const page = await open();
  await page.send('Runtime.enable');

  // ------------------------- a page copies by command only for an active user
  await page.go('/one');
  await page.evaluate('document.body.append("text"); globalThis.copied = 0; document.addEventListener("copy", () => copied++); 0');
  const copies = userGesture => page.evaluate('[document.execCommand("selectAll"), document.queryCommandEnabled("copy"), document.execCommand("copy"), copied].join()', { userGesture });
  assert.deepEqual([await copies(false), await copies(true)], ['true,false,false,0', 'true,true,true,1']);

  // --------------------------------------------- what a navigation came from
  await page.go('/one');
  await page.evaluate('location.hash = "a"; history.pushState(1, "", "/pushed"); history.replaceState(1, "", "/replaced")');
  await page.evaluate('new Promise(done => { onpopstate = done; history.back(); })');
  assert.deepEqual(page.told(e => [e.url.slice(origin.length), e.navigationType], 'Page.navigatedWithinDocument'),
    [['/one#a', 'fragment'], ['/pushed', 'historyApi'], ['/replaced', 'historyApi'], ['/one#a', 'other']]);
  await page.evaluate('navigation.addEventListener("navigate", e => e.intercept(), { once: true }); navigation.navigate("/mine").finished.then(() => 0)');
  assert.deepEqual(page.told(e => e.navigationType, 'Page.navigatedWithinDocument').at(-1), 'other');
  assert.deepEqual(page.told(e => e, 'Page.documentOpened'), []);
  await page.evaluate('document.open(); document.write("<title>Written</title>"); document.close()');
  assert.deepEqual(page.told(e => e.frame.url, 'Page.documentOpened'), [`${origin}/mine`]);

  // ------------------------------------------- frames that go, and that do not come
  await page.go('/nested');
  const { frameTree: { childFrames: [{ frame: { id: outer }, childFrames: [{ frame: { id: inner } }] }] } } = await page.send('Page.getFrameTree');
  await page.evaluate('document.getElementById("outer").remove()');
  assert.deepEqual(page.told(e => e.frameId, 'Page.frameDetached').filter(id => id === outer || id === inner)[0], outer, 'a frame went after those in it');
  // A frame that is on its way elsewhere has not stopped loading.
  events.length = 0;
  await page.send('Page.navigate', { url: `${origin}/hop` });
  const { params: { frame: { id: hopping } } } = await heard('Page.frameNavigated', p => p.frame.url === `${origin}/slow`);
  const steps = () => page.told((e, method) => (e.frameId ?? e.frame.id) === hopping && (e.frame?.url.slice(origin.length) ?? method.slice(10)), 'Page.frameNavigated', 'Page.frameStoppedLoading').filter(Boolean);
  await until(() => steps().at(-1) === 'StoppedLoading', 'the frame did not stop loading');
  assert.deepEqual(steps(), ['/hopping', '/slow', 'StoppedLoading']);
  // https://html.spec.whatwg.org/#check-a-navigation-response's-adherence-to-its-embedder-policy
  await page.go('/embeds');
  assert.deepEqual(await page.evaluate('Array.from(document.querySelectorAll("iframe"), f => f.contentDocument?.title ?? "refused")'), ['refused', 'Embedded', 'Srcdoc']);

  // ----------------------------- which world logged, and where an error came from
  await page.go('/one');
  const { frameTree: { frame: { id: main } } } = await page.send('Page.getFrameTree'), { executionContextId } = await page.send('Page.createIsolatedWorld', { frameId: main, worldName: 'apart' });
  const { params: { context: { id: own } } } = events.find(e => e.method === 'Runtime.executionContextCreated' && e.params.context.auxData.isDefault);
  events.length = 0;
  await page.send('Runtime.evaluate', { expression: 'console.log("aside")', contextId: executionContextId });
  await page.evaluate('console.log("here"); document.head.append(Object.assign(document.createElement("script"), { src: "/late.js" }))');
  assert.deepEqual(page.told(e => [e.args[0].value, e.executionContextId], 'Runtime.consoleAPICalled'), [['aside', executionContextId], ['here', own]]);
  assert.equal((await heard('Runtime.exceptionThrown')).params.exceptionDetails.executionContextId, own);
  // What a world declares is there for its next script, and for no other world.
  const aside = expression => page.evaluate(expression, { contextId: executionContextId });
  await aside('const kept = 1; class Kept {}');
  assert.equal(await aside('[kept, typeof Kept].join()'), '1,function');
  assert.equal(await page.evaluate('[typeof kept, typeof Kept].join()'), 'undefined,undefined');
  // One with the name of a built-in hides it and leaves it as it was, also
  // where code runs often enough to be compiled.
  await aside('const Map = 1; let Set = 2; globalThis.often = n => { let sum = 0; for (let i = 0; i < n; i++) { try { Map = 9; } catch { sum += Map; } Set = 3; } return sum + typeof Map + Set; }; 0');
  for (const n of [1, 20000]) assert.equal(await aside(`often(${n})`), `${n}number3`);
  assert.equal(await aside('[new globalThis.Map([[1, 2]]).size, typeof globalThis.Set].join()'), '1,function');

  // The globals of the page aren't there for it, however the page made them or
  // it asks, and what the page did to built-ins doesn't show.
  await page.evaluate(`window.set = 1; var declared = 2; implied = 3; function called() {}
    Object.defineProperty(window, 'defined', { get: () => 4, set() { implied = 'set'; }, configurable: true, enumerable: true }); Object.assign(window, { copied: 5 });
    window.atob = () => 'mine'; Object.defineProperty(window, 'btoa', { value: () => 'mine' }); document.body.id = 'named'; 0`);
  const names = ['set', 'declared', 'implied', 'called', 'defined', 'copied'], asks = `n => [typeof window[n], n in window, Reflect.has(window, n), typeof Reflect.get(window, n)].join()`;
  const later = (await page.send('Page.createIsolatedWorld', { frameId: main, worldName: 'later' })).executionContextId;
  for (const contextId of [executionContextId, later]) {
    const there = expression => page.evaluate(expression, { contextId });
    for (const name of names) {
      assert.equal(await there(`(${asks})('${name}') + typeof ${name} + typeof window.${name}`), 'undefined,false,false,undefinedundefinedundefined', name);
      // Often enough to be compiled.
      assert.equal(await there(`globalThis.asks_${name} = n => { let found = 0; for (let i = 0; i < n; i++) if (window.${name} !== undefined || '${name}' in window || typeof ${name} !== 'undefined' || window[['${name}'][0]] !== undefined) found++; return found; }; asks_${name}(20000)`), 0, name);
      assert.equal(await there(`try { ${name} } catch (e) { e.name }`), 'ReferenceError');
    }
    assert.equal(await there(`{ const found = []; for (const n in window) if (${JSON.stringify(names)}.includes(n)) found.push(n); found.join() }`), '');
    assert.equal(await there('[atob(btoa("a")), window.atob(window.btoa("b")), named === document.body].join()'), 'a,b,true');
    // It can use the same names.
    assert.equal(await there('window.defined = 6; implied = 7; declared = 8; [defined, window.implied, declared, delete window.implied, typeof implied].join()'), '6,7,8,true,undefined');
  }
  assert.equal(await page.evaluate('[set, declared, implied, typeof called, defined, copied, atob("YQ==")].join()'), '1,2,3,function,4,5,mine');
  // A binding for all worlds is no global of the page's.
  await page.send('Runtime.addBinding', { name: 'bound' });
  assert.equal(await aside('typeof bound'), 'function');

  // ------- scripts find what documents start with in those that they make at once
  {
    const client = await connect(), page = await client.open(), { events, heard } = client;
    await page.send('Runtime.enable');
    await page.send('Runtime.addBinding', { name: 'tell' });
    const source = 'globalThis.ran = (globalThis.ran ?? 0) + 1; console.log({ at: location.href, own: 1 }); tell("main"); early = 1;', popups = true;
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source });
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: 'globalThis.both = 1;', popups });
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: 'globalThis.theirs = 1', worldName: 'apart' });
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: 'throw new Error("mine")' });
    await page.go('/one');
    events.length = 0;
    assert.equal(await page.evaluate(`globalThis.frame = document.createElement('iframe'); document.body.append(frame);
      const found = [frame.contentWindow.ran, frame.contentWindow.early, typeof frame.contentWindow.theirs]; frame.contentWindow.mine = 1; found.join()`), '1,1,undefined');
    const frameId = (await heard('Page.frameAttached')).params.frameId;
    const at = async worldName => (await page.send('Page.createIsolatedWorld', { frameId, worldName })).executionContextId;
    const context = (await heard('Runtime.executionContextCreated', p => p.context.auxData.isDefault && p.context.auxData.frameId === frameId)).params.context.id;
    await page.evaluate('new Promise(done => setTimeout(done, 50))');
    assert.equal(await page.evaluate('[ran, mine].join()', { contextId: context }), '1,1', 'a script ran again in the same document');
    assert.equal(await page.evaluate('theirs', { contextId: await at('apart') }), 1);
    assert.deepEqual(events.filter(e => e.method === 'Runtime.bindingCalled').map(e => [e.params.payload, e.params.executionContextId]), [['main', context]]);
    const { params: { args: [{ objectId }], executionContextId } } = await heard('Runtime.consoleAPICalled');
    assert.equal(executionContextId, context);
    assert.equal((await page.send('Runtime.getProperties', { objectId, ownProperties: true })).result.find(p => p.name === 'own').value.value, 1);
    assert.equal((await heard('Runtime.exceptionThrown')).params.exceptionDetails.executionContextId, context);

    // A window has those that say so, and a client that wants them there too
    // doesn't have them twice.
    await client.cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
    const counts = 'globalThis.both = (globalThis.both ?? 0) + 1';
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: counts, popups });
    assert.equal(await page.evaluate(`globalThis.popup = open('about:blank'); [popup.both, typeof popup.ran].join()`, { userGesture: true }), '2,undefined');
    const { params: { sessionId } } = await heard('Target.attachedToTarget', p => p.waitingForDebugger), send = (method, params) => client.cdp.send(method, params, sessionId);
    await send('Page.addScriptToEvaluateOnNewDocument', { source: counts, popups, runImmediately: true });
    await send('Runtime.runIfWaitingForDebugger');
    assert.equal(await page.evaluate('popup.both'), 2);
    await send('Page.enable');
    // The first document of the same site keeps the window, and so what ran in it.
    for (const [path, both] of [['/two', 2], ['/one', 1]]) {
      events.length = 0;
      await send('Page.navigate', { url: origin + path });
      await heard('Page.loadEventFired', (_, e) => e.sessionId === sessionId);
      assert.equal((await send('Runtime.evaluate', { expression: 'both' })).result.value, both, path);
    }
    client.cdp.close();
  }

  // ------------------- a page that the user keeps goes on with what it asked for
  const stays = await open();
  await stays.go('/stay');
  for (const type of ['mousePressed', 'mouseReleased']) await stays.send('Input.dispatchMouseEvent', { type, x: 20, y: 20, button: 'left', clickCount: 1 });
  await stays.evaluate('globalThis.answer = fetch("/slow").then(r => r.text()); 0');
  const kept = stays.send('Page.navigate', { url: `${origin}/two` });
  assert.equal((await heard('Page.javascriptDialogOpening')).params.type, 'beforeunload');
  await stays.send('Page.handleJavaScriptDialog', { accept: false });
  assert.equal((await kept).errorText, 'net::ERR_ABORTED');
  assert.equal(await stays.evaluate('Promise.race([answer, new Promise(done => setTimeout(done, 3000, "nothing"))])'), pages['/slow']);
  assert.equal(await stays.evaluate('location.pathname'), '/stay');
  await stays.close();

  // ----------------------------- workers that pages share are targets by request
  events.length = 0;
  const shared = `new Promise(done => { new SharedWorker('/shared.js').port.onmessage = e => done(e.data); })`;
  await cdp.send('Target.setDiscoverTargets', { discover: true });
  assert.equal(await page.evaluate(shared), 'ready');
  assert(!events.some(e => /worker/.test(e.params.targetInfo?.type)), 'a client heard of a worker that it did not ask for');
  await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true, filter: [{ type: 'shared_worker' }, { type: 'service_worker' }] });
  const { params: { sessionId: worker, targetInfo } } = await heard('Target.attachedToTarget', p => p.targetInfo.type === 'shared_worker');
  assert.equal(targetInfo.url, `${origin}/shared.js`);
  assert.equal((await cdp.send('Runtime.evaluate', { expression: 'self.constructor.name' }, worker)).result.value, 'SharedWorkerGlobalScope');
  await page.evaluate(`navigator.serviceWorker.register('/service.js').then(() => navigator.serviceWorker.ready).then(() => 0)`);
  assert.equal((await heard('Target.attachedToTarget', p => p.targetInfo.type === 'service_worker')).params.targetInfo.url, `${origin}/service.js`);
  await cdp.send('Target.setDiscoverTargets', { discover: false });

  // ------------------------------------- surroundings, for documents that are there
  const told = `new Promise(done => { navigator.serviceWorker.onmessage = e => done(e.data); navigator.serviceWorker.ready.then(r => r.active.postMessage(0)); })`;
  await page.evaluate('document.body.append(document.createElement("iframe"))');
  await page.send('Emulation.setUserAgentOverride', { userAgent: 'Mine/1', acceptLanguage: 'sv-SE' });
  await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 3 });
  assert.deepEqual(await page.evaluate('[navigator, frames[0].navigator].map(n => [n.userAgent, n.language, n.maxTouchPoints])'), Array(2).fill(['Mine/1', 'sv-SE', 3]));
  assert.deepEqual((await cdp.send('Runtime.evaluate', { expression: '[navigator.userAgent, navigator.language]', returnByValue: true }, worker)).result.value, ['Mine/1', 'sv-SE']);
  assert.deepEqual(await page.evaluate(told), ['Mine/1', 'sv-SE']);
  await page.send('Emulation.setUserAgentOverride', { userAgent: '' });
  await page.send('Emulation.setTouchEmulationEnabled', { enabled: false });
  assert.deepEqual(await page.evaluate('[navigator.userAgent.includes("Mine"), navigator.maxTouchPoints]'), [false, Number(process.env.KS_TOUCH ?? 1)]);
  const media = (...list) => page.evaluate(`${JSON.stringify(list)}.map(q => matchMedia(q).matches)`);
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'video-color-gamut', value: 'p3' }, { name: 'forced-colors', value: 'active' }, { name: 'nav-controls', value: 'back' }] });
  assert.deepEqual(await media('(video-color-gamut: p3)', '(forced-colors: active)', '(nav-controls: back)', '(nav-controls)', '(nav-controls: none)'), [true, true, true, true, false]);
  await page.send('Emulation.setEmulatedMedia', { features: [] });
  assert.deepEqual(await media('(video-color-gamut: p3)', '(forced-colors: active)', '(nav-controls: back)'), [false, false, false]);
  await page.evaluate('globalThis.turns = []; screen.orientation.onchange = () => turns.push(screen.orientation.type + screen.orientation.angle)');
  const metrics = { width: 400, height: 300, deviceScaleFactor: 1, mobile: false };
  await page.send('Emulation.setDeviceMetricsOverride', { ...metrics, screenWidth: 1000, screenHeight: 900, screenOrientation: { type: 'portraitSecondary', angle: 180 } });
  assert.deepEqual(await media('(device-width: 1000px)', '(device-height: 900px)', '(width: 400px)'), [true, true, true]);
  assert.deepEqual(await page.evaluate('[screen.width, screen.height, screen.orientation.type, screen.orientation.angle]'), [1000, 900, 'portrait-secondary', 180]);
  await page.send('Emulation.setDeviceMetricsOverride', metrics);
  assert.deepEqual(await page.evaluate('new Promise(done => setTimeout(() => done(turns)))'), ['portrait-secondary180', 'landscape-primary0']);
  await assert.rejects(page.send('Emulation.setDeviceMetricsOverride', { ...metrics, screenOrientation: { type: 'upsideDown', angle: 0 } }), /orientation/);
  await page.send('Emulation.clearDeviceMetricsOverride');

  // --------------------------------------------- requests, and answers to them
  await page.go('/one');
  await page.send('Network.enable');
  const get = (init = '') => `fetch('/data'${init}).then(async r => [r.status, r.statusText, r.headers.get('x-is'), await r.text()].join('|'), e => e.name)`;
  const named = list => Object.fromEntries(list.map(({ name, value }) => [name.toLowerCase(), value]));
  const stop = async (patterns, expression, ...steps) => {
    events.length = seen.length = 0;
    await page.send('Fetch.enable', { patterns });
    const got = page.evaluate(expression), paused = [];
    for (const step of steps) {
      const { params } = await until(() => events.find(e => e.method === 'Fetch.requestPaused' && !paused.includes(e)), 'nothing stopped');
      paused.push(events.find(e => e.params === params));
      await step(params);
    }
    const result = await got;
    await page.send('Fetch.disable');
    return result;
  };
  const answers = [{ urlPattern: '*/data', requestStage: 'Response' }];
  const go = more => ({ requestId }) => page.send('Fetch.continueResponse', { requestId, ...more });
  assert.equal(await stop(answers, get(), async p => {
    assert.deepEqual([p.responseStatusCode, p.responseStatusText, named(p.responseHeaders)['x-is'], seen.length], [200, 'OK', 'data', 1]);
    const { body, base64Encoded } = await page.send('Fetch.getResponseBody', { requestId: p.requestId });
    assert.equal(base64Encoded && Buffer.from(body, 'base64').toString(), 'the data');
    await go()(p);
  }), '200|OK|data|the data');
  assert.equal(await stop(answers, get(), go({ responseCode: 203, responsePhrase: 'Changed', responseHeaders: [{ name: 'X-Is', value: 'other' }] })), '203|Changed|other|the data');
  assert.equal(await stop(answers, get(), p => page.send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'Failed' })), 'TypeError');
  assert.equal(await stop(answers, get(), p => page.send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 201, responseHeaders: [{ name: 'x-is', value: 'made' }], body: Buffer.from('here').toString('base64') })), '201||made|here');
  assert.equal(await stop([{ urlPattern: '*/data' }], get(), async p => {
    await assert.rejects(page.send('Fetch.continueResponse', { requestId: p.requestId }), /only continue a response/i);
    await assert.rejects(page.send('Fetch.getResponseBody', { requestId: p.requestId }), /captured after headers received/);
    const headers = [{ name: 'X-Two', value: 'a' }, { name: 'x-two', value: 'b' }];
    await page.send('Fetch.continueRequest', { requestId: p.requestId, headers, cookies: 'given=1' });
  }), '200|OK|data|the data');
  assert.deepEqual([seen[0].headers['x-two'], seen[0].headers.cookie], ['a, b', 'given=1']);
  // A wrong password is asked for again, as often as it takes.
  events.length = 0;
  await page.send('Fetch.enable', { patterns: [], handleAuthRequests: true });
  assert.equal(await page.evaluate(`fetch('/secret').then(r => r.status)`), 401);
  await page.send('Fetch.enable', { patterns: [{ urlPattern: '*' }], handleAuthRequests: true });
  cdp.listen(({ method, params }) => { if (method === 'Fetch.requestPaused' && /secret$/.test(params.request.url)) page.send('Fetch.continueRequest', { requestId: params.requestId }).catch(() => {}); });
  const entering = page.send('Page.navigate', { url: `${origin}/secret` });
  for (const [turn, password] of ['wrong', null, 'word'].entries()) {
    const { params: { requestId } } = await until(() => events.filter(e => e.method === 'Fetch.authRequired')[turn], `no question ${turn}`);
    await page.send('Fetch.continueWithAuth', { requestId, authChallengeResponse: password ? { response: 'ProvideCredentials', username: 'me', password } : { response: 'Retry' } });
  }
  await entering;
  await until(async () => await page.evaluate('document.title') === 'In', 'the right password did not do');
  await page.send('Fetch.disable');

  // ------------------------------- all there is to a request, for who asks for it
  const cross = `fetch('${other}/data', { headers: { 'x-ask': '1' } }).then(r => r.text())`, urls = () => page.told(e => [e.type, e.request.method, e.request.url], 'Network.requestWillBeSent');
  await page.go('/one');
  events.length = 0;
  await page.evaluate(`Promise.all([${cross}, fetch('data:,x').then(r => r.text())])`);
  assert.deepEqual(urls(), [['Fetch', 'GET', `${other}/data`]]);
  await page.send('Network.enable', { requestDetails: true, enableDurableMessages: true });
  await page.go('/one');
  events.length = 0;
  await page.evaluate(`fetch('${other}/data?again', { method: 'POST', body: 'x', headers: { 'x-ask': '1' } }).then(r => r.text())`);
  assert.deepEqual(page.told(e => [e.type, e.request.method], 'Network.requestWillBeSent'), [['Preflight', 'OPTIONS'], ['Fetch', 'POST']]);
  events.length = 0;
  assert.equal(await page.evaluate(`Promise.all(['data:text/x-y,abc', URL.createObjectURL(new Blob(['def']))].map(u => fetch(u).then(r => r.text()))).then(all => all.join())`), 'abc,def');
  await until(() => page.told(e => e, 'Network.loadingFinished').length === 2, 'the loads did not end');
  const local = page.told(e => [e.requestId, e.request.url.slice(0, 5)], 'Network.requestWillBeSent'), ids = Object.fromEntries(local.map(([id, url]) => [url, id]));
  assert.deepEqual(Object.keys(ids).sort(), ['blob:', 'data:']);
  await page.go('/two');
  const body = async requestId => { const { body, base64Encoded } = await page.send('Network.getResponseBody', { requestId }); return Buffer.from(body, base64Encoded ? 'base64' : 'utf8').toString(); };
  assert.deepEqual([await body(ids['data:']), await body(ids['blob:'])], ['abc', 'def'], 'the next page took the bodies of the one before');
  await page.send('Network.disable');
  await page.send('Network.enable');

  // -------------------------------------------- headers that a client sets itself
  await page.go(`${safe}/one`);
  await page.send('Network.setExtraHTTPHeaders', { headers: { Host: 'elsewhere.test', Referer: 'http://told.test/' } });
  seen.length = 0;
  assert.equal(await page.evaluate(`fetch('/data').then(r => r.status)`), 200, 'the certificate was checked for the name in Host');
  assert.deepEqual([seen[0].servername, seen[0].headers.host, seen[0].headers.referer], ['localhost', 'elsewhere.test', 'http://told.test/']);
  // Host and Connection are only what requests say, never where they go, and
  // what a page sets for them doesn't count.
  await page.send('Network.setExtraHTTPHeaders', { headers: { host: '192.0.2.1:81', Connection: 'x-nothing' } });
  const asPage = `fetch('/data', { headers: { Host: 'page.test', Connection: 'page' } }).then(r => r.status)`;
  for (const run of [() => page.go(`${safe}/two`), () => page.evaluate(asPage)]) {
    seen.length = 0;
    await run();
    assert.deepEqual(seen.map(it => [it.headers.host, it.headers.connection]), [['192.0.2.1:81', 'x-nothing']]);
  }
  // What is no header is refused like in Chrome, and what was set stays.
  for (const [header, problem] of [[{ a: 'b\r\nc: d' }, 'value'], [{ a: 'b\nc' }, 'value'], [{ a: '\0' }, 'value'], [{ a: 1 }, 'value, string expected'], [{ 'a b': '1' }, 'name'], [{ 'a\r\nb': '1' }, 'name'], [{ '': '1' }, 'name']])
    await assert.rejects(page.send('Network.setExtraHTTPHeaders', { headers: header }), e => e.message.includes(`Invalid header ${problem}`), JSON.stringify(header));
  seen.length = 0;
  assert.equal(await page.evaluate(asPage), 200);
  assert.deepEqual([seen[0].headers.host, seen[0].headers.a], ['192.0.2.1:81', undefined]);
  await page.send('Network.setExtraHTTPHeaders', { headers: { 'x-other': '1' } });
  seen.length = 0;
  assert.equal(await page.evaluate(asPage), 200);
  assert.equal(seen[0].headers.host, new URL(safe).host, 'a page set its own Host');
  assert.notEqual(seen[0].headers.connection, 'page');
  await page.send('Network.setExtraHTTPHeaders', { headers: {} });
  await cdp.send('Storage.setCookies', { cookies: [{ name: 'here', value: '1', url: origin, partitionKey: { topLevelSite: origin, hasCrossSiteAncestor: false } }, { name: 'there', value: '1', url: origin, partitionKey: { topLevelSite: 'https://a.test', hasCrossSiteAncestor: false } }] });
  await page.go('/one');
  assert.equal(seen.at(-1).headers.cookie, 'here=1');
  assert.equal(await page.evaluate('document.cookie'), 'here=1');

  // ----------------------------------------------------------------- downloads
  await page.go('/nested');
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: folder, eventsEnabled: true });
  events.length = 0;
  await page.evaluate(`{ const d = frames[0].document, a = d.body.appendChild(d.createElement('a')); a.href = '/none.bin'; a.download = 'x'; a.click(); }`);
  const { params: end } = await heard('Browser.downloadProgress', p => p.state !== 'inProgress'), { params: begun } = await heard('Browser.downloadWillBegin');
  const { frameTree: { childFrames: [{ frame: { id: from } }] } } = await page.send('Page.getFrameTree');
  assert.deepEqual([end.state, end.guid, end.receivedBytes, begun.frameId], ['canceled', begun.guid, 0, from], 'an answer of 404 was saved as the file');

  // -------------------------------------------------------- files for an input
  await page.go('/file');
  const { root: { nodeId } } = await page.send('DOM.getDocument'), { nodeId: input } = await page.send('DOM.querySelector', { nodeId, selector: 'input' });
  writeFileSync(join(folder, 'a.txt'), 'words');
  const files = [join(folder, 'a.txt'), join(folder, 'gone.txt')], taken = () => page.evaluate('seen.splice(0)');
  await page.send('DOM.setFileInputFiles', { nodeId: input, files });
  assert.deepEqual([await taken(), await page.evaluate(`Promise.all([...document.querySelector('input').files].map(f => f.text().then(t => f.name + ' ' + t)))`)], [['change'], ['a.txt words', 'gone.txt ']]);
  await page.send('DOM.setFileInputFiles', { nodeId: input, files });
  assert.deepEqual(await taken(), ['cancel'], 'the same files again are no change');
  await page.send('Page.setInterceptFileChooserDialog', { enabled: true, cancel: true });
  for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x: 10, y: 10, button: 'left', clickCount: 1 });
  assert.equal((await heard('Page.fileChooserOpened')).params.mode, 'selectMultiple');
  await until(async () => (await page.evaluate('seen.join()')) === 'cancel', 'the page did not hear that the dialog closed');

  // --------------------------------------------------------------------- prints
  await page.go('/wide');
  const print = async options => Buffer.from((await page.send('Page.printToPDF', options)).data, 'base64').toString('latin1');
  const { frameTree: { childFrames: [{ frame: { id: sheets } }] } } = await page.send('Page.getFrameTree');
  assert.equal(/\/Count (\d+)/.exec(await print({ frameId: sheets }))[1], '3', 'a frame was not printed by itself');
  await assert.rejects(print({ frameId: 'none' }));
  // How far right the red bar goes on the paper, in points.
  const right = pdf => {
    let far = 0;
    for (const [, stream] of pdf.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
      let text = stream;
      try { text = inflateSync(Buffer.from(stream, 'latin1')).toString('latin1'); } catch {}
      const scale = Number(/([\d.]+) 0 0 -?[\d.]+ [\d.]+ [\d.]+ cm/.exec(text)?.[1] ?? 1);
      for (const [, x, w] of text.matchAll(/([\d.]+) -?[\d.]+ ([\d.]+) -?[\d.]+ re/g)) far = Math.max(far, (Number(x) + Number(w)) * scale);
    }
    return far;
  };
  const [plain, shrunk] = [right(await print({})), right(await print({ shrinkToFit: true }))];
  assert(plain > 0 && shrunk > 0 && shrunk < plain, `the page is ${shrunk} wide, and ${plain} without shrinking`);
  // Body keeps its margins on both sides, so that the sheet is as long as
  // four blocks here: 1216 by 1610 pixels, where the blocks end at 1608.
  await page.evaluate("document.body.style.margin = '8px', document.body.innerHTML = '<div style=\"width:1200px;height:400px\">block</div>'.repeat(4)");
  const inches = { paperWidth: 21.59 / 2.54, paperHeight: 27.94 / 2.54, marginTop: 1 / 2.54, marginBottom: 1 / 2.54, marginLeft: 1 / 2.54, marginRight: 1 / 2.54 };
  const sheetsOf = async options => Number(/\/Count (\d+)/.exec(await print({ ...inches, ...options }))[1]);
  assert.deepEqual([await sheetsOf({}), await sheetsOf({ shrinkToFit: true })], [2, 1], 'the sheets of a page with and without shrinking');
  await page.close();
  console.log(`bidi contracts: passed on the ${native ? 'native' : 'Node'} host`);
} finally {
  cdp.close();
  await host.close();
  for (const it of [server, secure]) { it.close(); it.closeAllConnections(); }
  rmSync(folder, { recursive: true, force: true });
}
