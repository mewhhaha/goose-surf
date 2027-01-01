// A document hears when another takes its place, and what it sends then still
// arrives, also from the documents in its frames.
// KS_HOST names a native host; without it the Node host runs. --chromium compares.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');

const got = [], pages = {
  unload: '<body onunload="navigator.sendBeacon(\'/beacon\', \'markup\')">',
  markup: '<body onpagehide="navigator.sendBeacon(\'/beacon\', \'markup\')">', frame: '<iframe src=/child></iframe>', holder: '<iframe allow="unload *" src=/one></iframe>',
  child: '<script>addEventListener("pagehide", () => navigator.sendBeacon("/beacon", "child"))</script>',
};
const server = createServer((request, response) => {
  if (request.method === 'POST') {
    let body = '';
    request.on('data', part => { body += part; }).on('end', () => {
      got.push(`${request.url} ${body} ${new URL(request.headers.referer ?? 'http://none/none').pathname.slice(1)}`);
      response.end();
    });
    return;
  }
  if (request.url === '/download') response.statusCode = 204;
  else response.setHeader('content-type', 'text/html');
  response.setHeader('permissions-policy', 'unload=*'); // without it Chromium no longer has that event
  response.end(request.url === '/download' ? '' : '<!doctype html>' + (pages[request.url.slice(1)] ?? '<body>'));
}).listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}/`;

let host, exited, browser;
if (process.argv.includes('--chromium')) browser = await chromium.launch({executablePath: process.env.CHROMIUM});
else {
  const native = process.env.KS_HOST;
  host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
    {stdio: ['ignore', 'pipe', 'inherit']});
  exited = once(host, 'exit');
}
try {
  if (host) {
    const [line] = await once(host.stdout, 'data');
    browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  }
  const context = browser.contexts()[0] ?? await browser.newContext();
  const all = async wanted => { for (let i = 0; i < 400 && got.length < wanted.length; i++) await delay(25); };
  // Runs `setup` in a page at `path`, then `leave`, and tells what the server got.
  const sent = async (path, setup, leave, wanted) => {
    const page = await context.newPage();
    await page.goto(origin + path);
    got.length = 0;
    await page.evaluate(setup);
    await leave(page);
    if (leave !== stay) await all(wanted);
    if (!page.isClosed()) {
      // Nothing comes twice when the next one goes too.
      await page.goto(origin + 'last');
      await page.close();
    }
    await all(wanted);
    assert.deepEqual([...got].sort(), wanted, `${path} ${setup} ${leave}`);
  };
  const stay = page => page.evaluate(() => { location.hash = 'x'; history.pushState(0, '', '/pushed'); }).then(() => page.goto(origin + 'download').catch(() => {}));
  const go = page => page.goto(origin + 'next');
  const hide = () => addEventListener('pagehide', () => navigator.sendBeacon('/beacon', 'x'));
  await sent('one', hide, go, ['/beacon x one']);
  await sent('one', hide, page => page.reload(), ['/beacon x one']);
  await sent('one', hide, page => page.close(), ['/beacon x one']);
  await sent('one', hide, async page => { await page.evaluate(() => { location.href = '/next'; }).catch(() => {}); await page.waitForURL('**/next'); }, ['/beacon x one']);
  await sent('one', () => document.addEventListener('visibilitychange', () => navigator.sendBeacon('/beacon', document.visibilityState)), go, ['/beacon hidden one']);
  await sent('one', () => { document.body.setAttribute('onpagehide', 'navigator.sendBeacon("/beacon", "body")'); }, go, ['/beacon body one']);
  await sent('markup', () => {}, go, ['/beacon markup markup']);
  await sent('one', () => addEventListener('pagehide', () => { fetch('/fetch', {method: 'POST', body: 'k', keepalive: true}); }), go, ['/fetch k one']);
  await sent('frame', () => {}, go, ['/beacon child child']);
  await sent('one', () => {
    window.log = [];
    addEventListener('pagehide', () => log.push('pagehide ' + document.visibilityState));
    document.addEventListener('visibilitychange', () => { log.push(document.visibilityState); navigator.sendBeacon('/beacon', log.join()); });
  }, go, ['/beacon pagehide visible,hidden one']);
  // Unloading comes last, in one document after the other.
  const unload = () => {
    window.log = [];
    for (const type of ['unload', 'pagehide', 'visibilitychange']) (type === 'visibilitychange' ? document : window).addEventListener(type, () => log.push(type));
    addEventListener('unload', () => navigator.sendBeacon('/beacon', log.join()));
  };
  for (const leave of [go, page => page.reload(), page => page.close(), page => page.goto(origin.replace('127.0.0.1', 'localhost') + 'next')])
    await sent('one', unload, leave, ['/beacon pagehide,visibilitychange,unload one']);
  await sent('unload', () => {}, go, ['/beacon markup unload']);
  // A page comes before the document in its frame.
  await sent('holder', () => {
    window.log = [];
    for (const [name, win] of [['page', window], ['frame', frames[0]]]) for (const type of ['pagehide', 'unload']) win.addEventListener(type, () => log.push(name + ' ' + type));
    frames[0].addEventListener('unload', () => navigator.sendBeacon('/beacon', log.join()));
  }, go, ['/beacon page pagehide,page unload,frame pagehide,frame unload holder']);
  // A document that goes can't put anything in the place of the next one.
  // Nor can it stop that, or add to the history: not as it hears, and not soon after.
  const codes = ["location.href = '/other'", 'location.reload()', 'history.back()', "open('/other', '_self')", "location.hash = 'x'",
    "location.href = 'javascript:\"here\"'", "document.open(); document.write('here'); document.close()", "navigation.navigate('/other').committed.catch(() => {})",
    "document.body.innerHTML = '<form action=/other>'; document.forms[0].submit()", 'stop()', "history.pushState(1, '', '/pushed')"];
  const soon = code => `setInterval(() => { ${code} }, 0); const c = new MessageChannel(); c.port1.onmessage = () => { ${code} }; c.port2.postMessage(1)`;
  const tries = [];
  for (const type of ['pagehide', 'unload']) for (const code of codes) for (const late of [false, true]) for (const framed of [false, true]) {
    // Chromium keeps the entry of a frame's pushState.
    if (!framed || !code.includes('pushState')) tries.push([type, late ? soon(code) : code, framed]);
  }
  await Promise.all(Array.from({length: 6}, async () => {
    for (let next; (next = tries.shift());) {
      const [type, code, framed] = next, page = await context.newPage();
      await page.goto(origin + 'one');
      await page.goto(origin + (framed ? 'holder' : 'one?2'));
      const doc = framed ? page.frames()[1] : page, steps = await page.evaluate(() => history.length);
      await doc.evaluate(([type, code]) => addEventListener(type, new Function(code), {once: true}), [type, code]);
      await doc.evaluate(() => { setTimeout(() => { location = '/next'; }); });
      await doc.waitForURL('**/next').catch(error => { throw Error(`${next}: ${doc.url()}`, {cause: error}); });
      await delay(80);
      assert.deepEqual([doc.url(), await doc.evaluate(() => document.body.textContent.trim()), await page.evaluate(() => history.length)], [origin + 'next', '', steps + 1], String(next));
      await page.close();
    }
  }));
  {
    const page = await context.newPage(), popups = [];
    page.on('popup', popup => popups.push(popup));
    await page.goto(origin + 'one');
    await page.evaluate(() => addEventListener('pagehide', () => { window.open('/other'); }));
    await page.goto(origin + 'next');
    await delay(100);
    assert.deepEqual([popups.length, page.url()], [0, origin + 'next']);
    await page.close();
  }
  {
    // What is gone for good has nowhere to go.
    const page = await context.newPage();
    await page.goto(origin + 'holder');
    assert.deepEqual(await page.evaluate(() => {
      const frame = document.querySelector('iframe'), {location} = frame.contentWindow;
      frame.remove();
      location.hash = 'x';
      location.href = '/other';
      location.reload();
      return [location.href, location.hash];
    }), [origin + 'one', '']);
    await page.close();
  }
  // The page around it stays, and still says what its frame shows.
  for (const [path, end] of [['/other', '/other'], ['/download', '']]) {
    const page = await context.newPage();
    await page.goto(origin + 'holder');
    await page.evaluate(path => { window.go = () => setTimeout(() => { window.went = true; document.querySelector('iframe').src = path; }); }, path);
    const doc = page.frames()[1];
    await doc.evaluate(() => { addEventListener('pagehide', () => parent.go(), {once: true}); setTimeout(() => { location = '/next'; }); });
    await page.waitForFunction(() => window.went);
    if (end) await doc.waitForURL('**' + end);
    await delay(100);
    // Whichever document is there now works as before.
    await doc.evaluate(() => { history.pushState(1, '', '/pushed'); });
    assert.equal(await doc.evaluate(() => location.pathname), '/pushed');
    await doc.evaluate(() => { setTimeout(() => { location = '/one'; }); });
    await doc.waitForURL('**/one');
    await page.close();
  }
  // A dialog can't keep the next page waiting, and neither can a slow answer.
  await sent('one', () => addEventListener('pagehide', () => { alert('no'); navigator.sendBeacon('/beacon', 'after'); }), go, ['/beacon after one']);
  // Nothing comes to it after that.
  await sent('one', () => {
    addEventListener('message', e => navigator.sendBeacon('/beacon', e.data));
    addEventListener('pagehide', () => { postMessage('late', '*'); navigator.sendBeacon('/beacon', 'last'); });
  }, go, ['/beacon last one']);
  // What stays doesn't hear anything.
  await sent('one', hide, stay, ['/beacon x pushed']);
  console.log('ok requests of a document that goes away');
} finally {
  await browser?.close().catch(() => {});
  host?.kill();
  await Promise.race([exited, delay(5000, undefined, {ref: false})]);
  server.close();
}
