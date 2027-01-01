// What a controller does to a page over DevTools, and what the page sees of it:
// window states, history, page ranges, pens and fingers. Found with the stock
// WebDriver Classic WPT. KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';

process.env.TZ = 'America/New_York';
const { CookieJar } = await import('../host/cookies.mjs');
const { fixtureOrigins, launchHost } = await import('../tools/webdriver/cdp.mjs');

// A cookie's date is in UTC whatever it says after the time, and in any order.
// https://httpwg.org/specs/rfc6265.html#cookie-dates
{
  const expires = date => {
    const jar = new CookieJar();
    jar.setHeader('http://a.test/', `a=b; Expires=${date}`, false);
    const [cookie] = jar.list();
    return cookie && cookie.expires;
  };
  const at = Date.UTC(2100, 5, 9, 10, 18, 14) / 1000;
  for (const date of ['Wed, 09 Jun 2100 10:18:14 GMT', 'Wed, 09 Jun 2100 10:18:14', 'Wed, 09-Jun-2100 10:18:14 GMT', 'Wed Jun  9 10:18:14 2100', 'Wed, 09 Jun 2100 10:18:14 PST', '10:18:14 2100 june 9'])
    assert.equal(expires(date), at, date);
  assert.equal(expires('Fri, 31-Dec-69 23:59:59 GMT'), Date.UTC(2069, 11, 31, 23, 59, 59) / 1000);
  for (const date of ['Thu, 01 Jan 1970 00:00:00 GMT', 'Wed, 31 Dec 1969 23:59:59 GMT', 'Sun, 09 Jun 1996 10:18:14']) assert.equal(expires(date), undefined, date);
  for (const date of ['tomorrow', '2100-06-09T10:18:14Z', '31 Feb 2100 10:18:14', '9 Jun 2100', '9 Jun 2100 24:00:00', '']) assert.equal(expires(date), -1, date);
}

const pages = {
  '/one': '<!doctype html><title>One</title>', '/two': '<!doctype html><title>Two</title>',
  '/pages': `<!doctype html><style>@page { @bottom-center { content: counter(page) " of " counter(pages) } } div { break-after: page }</style>${'<div>x</div>'.repeat(5)}`,
  '/click': `<!doctype html><style>body { margin: 0 } iframe { display: block; border: 0; width: 200px; height: 100px }</style><div style="height: 100px">x</div><script>
    const log = [], tell = what => (parent === window ? log.push(what) : parent.postMessage(what, '*'));
    onmessage = e => log.push(e.data);
    addEventListener('mousedown', () => { tell('down'); setTimeout(() => tell('timer')); Promise.resolve().then(() => tell('microtask')); });
    for (const type of ['mouseup', 'click']) addEventListener(type, () => tell(type));</script>`,
  '/fingers': `<!doctype html><style>body { margin: 0; touch-action: none } div { width: 100px; height: 100px; float: left }</style><div id=a></div><div id=b></div>
    <script>const seen = [];
    for (const type of ['touchstart', 'touchend']) addEventListener(type, e => seen.push([type, e.target.id, e.changedTouches.length, e.touches.length]));
    const pens = [];
    addEventListener('pointerdown', e => pens.push([e.pointerType, e.tiltX, e.tiltY, e.altitudeAngle, e.azimuthAngle]));</script>`,
  '/privacy': '<!doctype html><title>Privacy</title><link rel=stylesheet href="/privacy.css"><iframe src="/privacy-frame"></iframe><img src="/privacy.png"><script src="/privacy.js"></script>',
};
const scripts = {
  '/privacy.js': 'document.title = navigator.globalPrivacyControl',
  '/privacy-worker.js': "fetch('/privacy-by-worker').then(() => postMessage(navigator.globalPrivacyControl))",
  '/privacy-service.js': `onfetch = e => { if (e.request.url.endsWith('/privacy-service')) e.respondWith(fetch('/privacy-by-service').then(() => new Response(navigator.globalPrivacyControl))); };
    oninstall = () => skipWaiting(); onactivate = e => e.waitUntil(clients.claim());`,
};
// What was asked for, each with its Sec-GPC fields.
const asked = [];
const note = req => asked.push([`${req.method} ${req.url}`, ...req.rawHeaders.flatMap((name, i, all) => i % 2 || name.toLowerCase() !== 'sec-gpc' ? [] : [`${name.toLowerCase()}: ${all[i + 1]}`])]);
const server = createServer((req, res) => {
  note(req);
  if (req.url === '/privacy-to') return res.writeHead(302, { location: '/privacy' }).end();
  const shared = req.url === '/privacy-shared' && { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'x-own', 'access-control-max-age': '0' };
  res.writeHead(200, { 'content-type': scripts[req.url] ? 'text/javascript' : 'text/html', ...shared }).end(pages[req.url] ?? scripts[req.url] ?? '');
});
server.on('upgrade', (req, socket) => { note(req); socket.destroy(); });
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`, native = process.env.KS_HOST;
const host = await launchHost({ native: !!native, program: native || undefined, origins: fixtureOrigins([origin, `http://localhost:${server.address().port}`]) });
const cdp = await host.open(), events = [];
cdp.listen(event => events.push(event));
const heard = async (method, test = () => true) => {
  for (const end = Date.now() + 10000; ;) {
    const found = events.find(e => e.method === method && test(e.params, e));
    if (found) return found;
    assert(Date.now() < end, `no ${method}`);
    await new Promise(done => setTimeout(done, 10));
  }
};

const open = async (url = 'about:blank') => {
  const { targetId } = await cdp.send('Target.createTarget', { url, newWindow: true }), { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params) => cdp.send(method, params, sessionId);
  await send('Page.enable');
  const page = {
    targetId, send,
    async evaluate(expression) {
      const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
      assert(!exceptionDetails, exceptionDetails?.exception?.description);
      return result.value;
    },
    async go(path) {
      events.length = 0;
      await send('Page.navigate', { url: path.startsWith('/') ? origin + path : path });
      await heard('Page.loadEventFired', (_, e) => e.sessionId === sessionId);
    },
    close: () => cdp.send('Target.closeTarget', { targetId }),
  };
  return page;
};
const gone = async targetId => !(await cdp.send('Target.getTargets')).targetInfos.some(t => t.targetId === targetId);

try {
  // --------------------------------------------- a window, minimized and moved
  let page = await open();
  await page.go('/one');
  await page.evaluate('globalThis.seen = []; document.addEventListener("visibilitychange", () => seen.push(document.visibilityState))');
  const { windowId, bounds } = await page.send('Browser.getWindowForTarget');
  assert.equal(bounds.windowState, 'normal');
  const state = async () => [(await cdp.send('Browser.getWindowBounds', { windowId })).bounds.windowState, await page.evaluate('document.hidden')];
  await page.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } });
  assert.deepEqual(await state(), ['minimized', true]);
  // Its size alone does not bring it back.
  await page.send('Browser.setWindowBounds', { windowId, bounds: { width: 500 } });
  assert.deepEqual(await state(), ['minimized', true]);
  await page.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
  assert.deepEqual(await state(), ['normal', false]);
  await page.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } });
  await cdp.send('Target.activateTarget', { targetId: page.targetId });
  assert.deepEqual(await state(), ['normal', false]);
  assert.deepEqual(await page.evaluate('seen'), ['hidden', 'visible', 'hidden', 'visible']);
  const place = 'JSON.stringify([screenX, screenY, screenLeft, screenTop])', metrics = { width: 600, height: 400, deviceScaleFactor: 1, mobile: false };
  assert.equal(await page.evaluate(place), '[0,0,0,0]');
  await page.send('Emulation.setDeviceMetricsOverride', { ...metrics, positionX: 30, positionY: -40 });
  assert.equal(await page.evaluate(place), '[30,-40,30,-40]');
  await page.go('/two');
  assert.equal(await page.evaluate(place), '[30,-40,30,-40]', 'the next document lost the place');
  await page.send('Emulation.clearDeviceMetricsOverride');
  assert.equal(await page.evaluate(place), '[0,0,0,0]');
  assert.deepEqual(await page.evaluate(`(async () => {
    const was = document.webkitIsFullScreen;
    await document.documentElement.requestFullscreen();
    const now = document.webkitIsFullScreen;
    await document.exitFullscreen();
    return [was, now, document.webkitIsFullScreen];
  })()`), [false, true, false]);

  // -------------------------------------------------- the same address replaces
  const length = await page.evaluate('history.length');
  await page.evaluate('history.replaceState("kept", "")');
  await page.go('/two');
  assert.deepEqual(await page.evaluate('[history.length, history.state, navigation.activation.navigationType]'), [length, null, 'replace']);
  await page.go('/one');
  assert.deepEqual(await page.evaluate('[history.length, navigation.activation.navigationType]'), [length + 1, 'push']);

  // --------------------- a script closes a window that only showed one document
  await page.evaluate('window.close()');
  assert.equal(await page.evaluate('window.closed'), false);
  assert.equal(await gone(page.targetId), false, 'a script closed a window with a history');
  await page.send('Page.resetNavigationHistory');
  assert.equal(await page.evaluate('history.length'), 1);
  events.length = 0;
  await page.evaluate('window.close(); window.closed').then(closed => assert.equal(closed, true), () => {});
  await heard('Target.detachedFromTarget');
  assert.equal(await gone(page.targetId), true);

  // --------------------------------------------------------------- page ranges
  page = await open(origin + '/pages');
  await heard('Page.loadEventFired').catch(() => {});
  const print = async pageRanges => {
    const pdf = Buffer.from((await page.send('Page.printToPDF', { pageRanges })).data, 'base64').toString('latin1');
    // Each object must be where the table says, however many pages were left out.
    const table = Number(/startxref\n(\d+)/.exec(pdf)[1]), rows = pdf.slice(table).split('\n').slice(3);
    for (let i = 0; /^\d{10} 00000 n/.test(rows[i]); i++) assert.equal(pdf.slice(Number(rows[i].slice(0, 10))).startsWith(`${i + 1} 0 obj`), true, `${pageRanges}: object ${i + 1}`);
    const count = Number(/\/Count (\d+)/.exec(pdf)[1]);
    assert.equal(pdf.split('/Type/Page/').length - 1, count);
    return count;
  };
  for (const [ranges, count] of [['', 5], [' ', 5], ['1', 1], ['2-3', 2], ['2-4,3-5', 4], ['4-', 2], ['-2', 2], ['-1, 5-, 3', 3], ['3-99', 3], ['2,2', 1], ['1-', 5]]) assert.equal(await print(ranges), count, ranges);
  for (const ranges of ['x', '3-2', '0', '-', '1-2-3', '1 2', '1.5']) await assert.rejects(print(ranges), /Page range syntax error/, ranges);
  await assert.rejects(print('9-'), /exceeds page count/);
  assert.equal(await print(''), 5, 'printing must recover');

  // ----------------------- a click whose press and release arrive together
  const other = `http://localhost:${server.address().port}`;
  const button = (type, y) => page.send('Input.dispatchMouseEvent', { type, x: 20, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 });
  // In one command, or with the release sent while the page is still busy with the move.
  const click = y => page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 20, y, button: 'left', clickCount: 1, release: true });
  const queued = y => Promise.all(['mouseMoved', 'mousePressed', 'mouseReleased'].map(type => button(type, y)));
  const logged = async count => { for (const end = Date.now() + 5000; await page.evaluate('log.length') < count; ) assert(Date.now() < end, 'the click did not end'); return page.evaluate('log.splice(0)'); };
  const whole = ['down', 'microtask', 'mouseup', 'click', 'timer'];
  await page.go('/click');
  for (let i = 0; i < 20; i++) { await click(20); assert.deepEqual(await logged(5), whole, 'a timer ran within a click'); }
  await page.evaluate(`addEventListener('mousemove', () => { for (const end = performance.now() + 300; performance.now() < end; ); }, { once: true })`);
  await queued(20);
  assert.deepEqual(await logged(5), whole, 'a timer ran before a release that waited');
  await assert.rejects(page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 20, y: 20, release: true }), /only for a press/);
  // A press on its own lets the page go on.
  await button('mouseMoved', 20);
  await button('mousePressed', 20);
  assert.deepEqual(await logged(3), ['down', 'microtask', 'timer']);
  await button('mouseReleased', 20);
  assert.deepEqual(await logged(2), ['mouseup', 'click']);
  for (const base of [origin, other]) {
    await page.evaluate(`new Promise(done => { document.querySelector('iframe')?.remove(); const f = document.createElement('iframe'); f.onload = done; f.src = '${base}/click'; document.body.append(f); }).then(() => {})`);
    for (let i = 0; i < 5; i++) { await click(130); assert.deepEqual(await logged(5), whole, `in a frame of ${base}`); }
  }
  // The release of a press that took its own frame away is for what is there now.
  await page.evaluate(`new Promise(done => { document.querySelector('iframe').remove(); const f = document.createElement('iframe'); f.onload = done; f.src = '/click'; document.body.append(f); }).then(() => { const f = document.querySelector('iframe'); f.contentWindow.addEventListener('mousedown', () => { f.replaceWith(Object.assign(document.createElement('p'), { style: 'height: 100px; margin: 0' })); }); log.length = 0; })`);
  await click(130);
  const left = await page.evaluate('new Promise(done => setTimeout(() => done(log.splice(0)), 50))');
  assert(left.includes('mouseup') && !left.includes('click'), JSON.stringify(left));
  await click(20);
  assert.deepEqual(await logged(5), whole, 'clicks must recover');

  // ----------------------------------------------------------- pens and fingers
  await page.go('/fingers');
  const finger = (id, x, more) => ({ id, x, y: 50, ...more }), touch = (type, ...touchPoints) => page.send('Input.dispatchTouchEvent', { type, touchPoints });
  const seen = () => page.evaluate('seen.splice(0)');
  await touch('touchStart', finger(0, 50));
  await touch('touchStart', finger(1, 150));
  await seen();
  await touch('touchEnd', finger(0, 50), finger(1, 150));
  assert.deepEqual(await seen(), [['touchend', 'a', 2, 0], ['touchend', 'b', 2, 0]], 'fingers that go up at once');
  await touch('touchStart', finger(0, 50));
  await touch('touchStart', finger(1, 150));
  await seen();
  await touch('touchEnd', finger(1, 150));
  await touch('touchEnd');
  assert.deepEqual(await seen(), [['touchend', 'b', 1, 1], ['touchend', 'a', 1, 0]]);
  await page.evaluate('pens.length = 0');
  const lean = (altitude, azimuth) => ({ tiltX: Math.atan(Math.cos(azimuth) / Math.tan(altitude)) * 180 / Math.PI, tiltY: Math.atan(Math.sin(azimuth) / Math.tan(altitude)) * 180 / Math.PI });
  await touch('touchStart', finger(0, 50, lean(1, 2)));
  await touch('touchEnd');
  await touch('touchStart', finger(0, 50, { tiltX: 20, tiltY: 0 }));
  await touch('touchEnd');
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', pointerType: 'pen', button: 'left', clickCount: 1, x: 50, y: 50, ...lean(0.3, 0.25) });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', pointerType: 'pen', button: 'left', clickCount: 1, x: 50, y: 50 });
  const near = (list, wanted) => list.forEach((pen, i) => pen.forEach((v, j) => typeof v === 'string' || j < 3 ? assert.equal(v, wanted[i][j]) : assert(Math.abs(v - wanted[i][j]) < 1e-6, `${v} is not ${wanted[i][j]}`)));
  const pens = await page.evaluate('pens');
  assert.equal(pens.length, 3);
  near(pens, [['touch', -15, 30, 1, 2], ['touch', 20, 0, Math.PI / 2 - 20 * Math.PI / 180, 0], ['pen', 72, 39, 0.3, 0.25]]);

  // ---------------------------- Global Privacy Control, https://w3c.github.io/gpc/
  const privacy = gpc => cdp.send('Browser.setGlobalPrivacyControl', { gpc });
  assert.deepEqual(await cdp.send('Browser.getGlobalPrivacyControl'), { gpc: false }, 'it is off by default');
  for (const value of [undefined, null, 1, 'true', {}]) await assert.rejects(privacy(value), e => e.code === -32602, `${value}`);
  const own = 'navigator.globalPrivacyControl', ask = path => page.evaluate(`fetch('${path}').then(() => ${own})`);
  const loads = ['/privacy-to', '/privacy', '/privacy.css', '/privacy-frame', '/privacy.png', '/privacy.js'].map(path => 'GET ' + path).sort();
  const visit = async (path, signal) => {
    asked.length = 0;
    await page.go(path);
    assert.deepEqual(asked.splice(0).sort(), loads.map(load => [load, ...signal]));
    assert.deepEqual(await page.evaluate(`[${own}, document.title, frames[0].${own}]`), [!!signal.length, `${!!signal.length}`, !!signal.length]);
  };
  const ways = [
    ['GET /privacy-a', "fetch('/privacy-a')"], ['POST /privacy-b', "fetch('/privacy-b', { method: 'POST', body: 'x' })"],
    ['GET /privacy-worker.js', "new Promise(done => { new Worker('/privacy-worker.js').onmessage = e => done(e.data); }).then(it => { if (it !== navigator.globalPrivacyControl) throw Error('the worker sees ' + it); })"],
    ['GET /privacy-by-worker'], ['OPTIONS /privacy-shared', `fetch('${other}/privacy-shared', { headers: { 'x-own': '1' } })`], ['GET /privacy-shared'],
    ['GET /privacy-socket', "new Promise(done => { new WebSocket(location.origin.replace('http', 'ws') + '/privacy-socket').onclose = done; })"],
  ];
  const everyWay = async signal => {
    asked.length = 0;
    for (const [, run] of ways) if (run) await page.evaluate(`${run}.then(() => {})`);
    assert.deepEqual(asked.splice(0).sort(), ways.map(([name]) => [name, ...signal]).sort());
  };
  const on = ['sec-gpc: 1'];
  await visit('/privacy-to', []);
  assert.deepEqual(await page.evaluate(`(({ get, set, enumerable, configurable }) => { let error; try { get.call({}); } catch (e) { error = e.name; } return [typeof get, typeof set, enumerable, configurable, error]; })(Object.getOwnPropertyDescriptor(Navigator.prototype, 'globalPrivacyControl'))`),
    ['function', 'undefined', true, true, 'TypeError']);
  await page.evaluate("navigator.serviceWorker.register('/privacy-service.js').then(() => navigator.serviceWorker.ready).then(() => {})");
  const byService = () => page.evaluate("fetch('/privacy-service').then(r => r.text())");
  assert.equal(await byService(), 'false');
  await everyWay([]);
  // A page keeps what it began with, and the next one has the new setting.
  assert.deepEqual(await privacy(true), { gpc: true });
  assert.deepEqual(await cdp.send('Browser.getGlobalPrivacyControl'), { gpc: true });
  assert.deepEqual([await page.evaluate(own), await ask('/privacy-c'), asked.splice(0)], [false, false, [['GET /privacy-c']]]);
  await visit('/privacy-to', on);
  await everyWay(on);
  assert.deepEqual([await byService(), asked.splice(0)], ['true', [['GET /privacy-by-service', ...on]]]);
  await page.evaluate('navigator.serviceWorker.getRegistration().then(it => it.unregister()).then(() => {})');
  await visit('/privacy-to', on);
  // There is one field, whatever else the client sends, and its events have it.
  await page.send('Network.enable');
  events.length = 0;
  await ask('/privacy-d');
  const { requestId, request } = (await heard('Network.requestWillBeSent', it => it.request.url.endsWith('/privacy-d'))).params;
  assert.equal(request.headers['sec-gpc'], '1');
  assert.equal((await heard('Network.requestWillBeSentExtraInfo', it => it.requestId === requestId)).params.headers['Sec-GPC'], '1');
  await page.send('Network.setExtraHTTPHeaders', { headers: { 'Sec-GPC': '0' } });
  asked.length = 0;
  await ask('/privacy-e');
  await page.send('Network.setExtraHTTPHeaders', { headers: {} });
  await page.send('Network.disable');
  assert.deepEqual(asked.splice(0), [['GET /privacy-e', ...on]]);
  assert.deepEqual(await privacy(false), { gpc: false });
  assert.equal(await ask('/privacy-f'), true);
  // Another tab goes by the setting, and not by the page that opens it.
  await page.evaluate("new Promise(done => { const w = open('/privacy-tab'); const wait = () => w.location.pathname === '/privacy-tab' && w.document.readyState === 'complete' ? done() : setTimeout(wait, 10); wait(); }).then(() => {})");
  assert.deepEqual(asked.splice(0), [['GET /privacy-f', ...on], ['GET /privacy-tab']]);
  await visit('/privacy-to', []);
  await everyWay([]);
  await page.close();
  console.log(`automation contracts: passed on the ${native ? 'native' : 'Node'} host`);
} finally {
  cdp.close();
  await host.close();
  server.close();
}
