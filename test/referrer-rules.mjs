// Referrer Policy and Fetch referrer rules: SharedWorker & nested worker script referrers,
// redirect stripping for non-script requests and document.referrer, element & meta policies
// (including legacy meta keywords), 4,096-character length truncation, opaque/about:blank
// denials, and strict Referrer-Policy header parsing.
// KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const { chromium } = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');

const seenA = new Map();
const seenB = new Map();
let originA, originB;

const record = (map, req) => {
  const path = req.url;
  map.set(path, req.headers.referer ?? null);
};

const serverA = createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  if (u.pathname === '/favicon.ico') return res.writeHead(404).end();
  record(seenA, req);
  const cors = req.headers.origin ? { 'access-control-allow-origin': req.headers.origin } : {};
  const rp = u.searchParams.get('rp');
  const baseHeaders = { 'cache-control': 'no-store', ...cors, ...(rp ? { 'referrer-policy': rp } : {}) };

  if (u.pathname === '/sw-classic.js' || u.pathname === '/sw-module.js') {
    const ref = req.headers.referer ?? null;
    res.writeHead(200, { ...baseHeaders, 'content-type': 'text/javascript' });
    return res.end(`onconnect = e => e.ports[0].postMessage(${JSON.stringify(ref)});`);
  }
  if (u.pathname === '/outer-worker.js') {
    const childUrl = u.searchParams.get('child');
    const childType = u.searchParams.get('childType') || 'classic';
    res.writeHead(200, { ...baseHeaders, 'content-type': 'text/javascript' });
    return res.end(`
      const w = new Worker(${JSON.stringify(childUrl)}, { type: ${JSON.stringify(childType)} });
      w.onmessage = e => postMessage(e.data);
      w.onerror = () => postMessage('WORKER_ERROR');
    `);
  }
  if (u.pathname === '/inner-worker.js') {
    const ref = req.headers.referer ?? null;
    res.writeHead(200, { ...baseHeaders, 'content-type': 'text/javascript' });
    return res.end(`postMessage(${JSON.stringify(ref)});`);
  }
  if (u.pathname === '/sync-worker.js') {
    const target = u.searchParams.get('target');
    const imp = u.searchParams.get('imp');
    res.writeHead(200, { ...baseHeaders, 'content-type': 'text/javascript' });
    return res.end(`
      importScripts(${JSON.stringify(imp)});
      const x = new XMLHttpRequest();
      x.open('GET', ${JSON.stringify(target)}, false);
      x.send();
      postMessage({ xhr: x.responseText, imp: self.importedRef });
    `);
  }
  if (u.pathname === '/imported.js') {
    const ref = req.headers.referer ?? null;
    res.writeHead(200, { ...baseHeaders, 'content-type': 'text/javascript' });
    return res.end(`self.importedRef = ${JSON.stringify(ref)};`);
  }
  if (u.pathname === '/echo') {
    res.writeHead(200, { ...baseHeaders, 'content-type': 'text/plain' });
    return res.end(req.headers.referer ?? 'NONE');
  }
  if (u.pathname === '/echo-script.js') {
    const key = u.searchParams.get('k') || 'default';
    const ref = req.headers.referer ?? null;
    res.writeHead(200, { ...baseHeaders, 'content-type': 'text/javascript' });
    return res.end(`(window.__scriptRefs = window.__scriptRefs || {})[${JSON.stringify(key)}] = ${JSON.stringify(ref)};`);
  }
  if (u.pathname === '/echo-frame.html') {
    const ref = req.headers.referer ?? null;
    res.writeHead(200, { ...baseHeaders, 'content-type': 'text/html' });
    return res.end(`<!doctype html><script>parent.postMessage({ header: ${JSON.stringify(ref)}, docRef: document.referrer }, '*');</script>`);
  }
  if (u.pathname === '/pixel.svg') {
    res.writeHead(200, { ...baseHeaders, 'content-type': 'image/svg+xml' });
    return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>');
  }
  if (u.pathname === '/header-invalid') {
    res.writeHead(200, [
      ['content-type', 'text/html'],
      ['cache-control', 'no-store'],
      ['referrer-policy', 'origin'],
      ['referrer-policy', 'origin no-referrer'],
      ['referrer-policy', 'no-referrer'],
    ]);
    return res.end('<!doctype html><p>invalid header</p>');
  }
  if (u.pathname === '/header-legacy-always') {
    res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store', 'referrer-policy': 'always' });
    return res.end('<!doctype html><p>legacy always in header</p>');
  }
  if (u.pathname === '/page' || u.pathname.startsWith('/creator/') || u.pathname.startsWith('/from/')) {
    const meta = u.searchParams.get('meta');
    const html = `<!doctype html><head>${meta ? `<meta name="referrer" content="${meta}">` : ''}</head><body>ok</body>`;
    res.writeHead(200, { ...baseHeaders, 'content-type': 'text/html' });
    return res.end(html);
  }
  res.writeHead(404).end();
});

const serverB = createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  if (u.pathname === '/favicon.ico') return res.writeHead(404).end();
  record(seenB, req);
  const cors = req.headers.origin ? { 'access-control-allow-origin': req.headers.origin } : {};
  if (u.pathname === '/bounce') {
    const to = u.searchParams.get('to');
    res.writeHead(301, { ...cors, location: to, 'cache-control': 'no-store' });
    return res.end();
  }
  if (u.pathname === '/echo') {
    res.writeHead(200, { ...cors, 'content-type': 'text/plain', 'cache-control': 'no-store' });
    return res.end(req.headers.referer ?? 'NONE');
  }
  if (u.pathname === '/echo-frame.html') {
    const ref = req.headers.referer ?? null;
    res.writeHead(200, { ...cors, 'content-type': 'text/html', 'cache-control': 'no-store' });
    return res.end(`<!doctype html><script>parent.postMessage({ header: ${JSON.stringify(ref)}, docRef: document.referrer }, '*');</script>`);
  }
  res.writeHead(404).end();
});

serverA.listen(0, '127.0.0.1');
serverB.listen(0, '127.0.0.1');
await Promise.all([once(serverA, 'listening'), once(serverB, 'listening')]);
originA = `http://127.0.0.1:${serverA.address().port}`;
originB = `http://127.0.0.1:${serverB.address().port}`;

let host, browser;
try {
  const native = process.env.KS_HOST;
  host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const [line] = await once(host.stdout, 'data');
  browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  page.setDefaultTimeout(20000);

  // 1. SharedWorker script request uses creator document as referrer (never the worker URL),
  //    respects creator's Referrer-Policy (including no-referrer denial and origin),
  //    and data: SharedWorker inherits creator's referrer policy.
  await page.goto(`${originA}/creator/doc.html?q=1`);
  const swDefault = await page.evaluate(async () => {
    const ask = (url, opts) => new Promise((ok, bad) => {
      const w = new SharedWorker(url, opts);
      w.port.onmessage = e => ok(e.data);
      w.onerror = () => bad(new Error('sw error'));
      w.port.start();
    });
    return {
      classic: await ask('/sw-classic.js?case=default', { name: 'c1' }),
      module: await ask('/sw-module.js?case=default', { name: 'm1', type: 'module' }),
    };
  });
  assert.equal(swDefault.classic, `${originA}/creator/doc.html?q=1`);
  assert.equal(swDefault.module, `${originA}/creator/doc.html?q=1`);

  await page.goto(`${originA}/creator/secret.html?rp=no-referrer`);
  const swNoRef = await page.evaluate(async originA => {
    const ask = (url, opts) => new Promise((ok, bad) => {
      const w = new SharedWorker(url, opts);
      w.port.onmessage = e => ok(e.data);
      w.onerror = () => bad(new Error('sw error'));
      w.port.start();
    });
    const dataUrl = `data:text/javascript,onconnect = e => { fetch(${JSON.stringify(originA + '/echo?swdata=1')}).then(r => r.text()).then(t => e.ports[0].postMessage(t)); };`;
    return {
      classic: await ask('/sw-classic.js?case=noref', { name: 'c2' }),
      module: await ask('/sw-module.js?case=noref', { name: 'm2', type: 'module' }),
      dataFetch: await ask(dataUrl, { name: 'd2' }),
    };
  }, originA);
  assert.equal(swNoRef.classic, null);
  assert.equal(swNoRef.module, null);
  assert.equal(swNoRef.dataFetch, 'NONE');

  await page.goto(`${originA}/creator/path.html?rp=origin`);
  const swOrigin = await page.evaluate(() => new Promise((ok, bad) => {
    const w = new SharedWorker('/sw-classic.js?case=origin', { name: 'c3' });
    w.port.onmessage = e => ok(e.data);
    w.onerror = () => bad(new Error('sw error'));
    w.port.start();
  }));
  assert.equal(swOrigin, `${originA}/`);
  console.log('ok   shared worker script referrer and policy inheritance');

  // 2. Nested dedicated worker script request uses parent worker URL & policy (not top document).
  //    Sync XHR & importScripts inside a worker use worker URL & policy.
  await page.goto(`${originA}/page?rp=unsafe-url`);
  const nested = await page.evaluate(async () => {
    const run = (url, opts) => new Promise((ok, bad) => {
      const w = new Worker(url, opts);
      w.onmessage = e => { w.terminate(); ok(e.data); };
      w.onerror = () => bad(new Error('worker error'));
    });
    const full = await run('/outer-worker.js?rp=unsafe-url&child=%2Finner-worker.js%3Fn%3D1&childType=classic');
    const orig = await run('/outer-worker.js?rp=origin&child=%2Finner-worker.js%3Fn%3D2&childType=module', { type: 'module' });
    const denied = await run('/outer-worker.js?rp=no-referrer&child=%2Finner-worker.js%3Fn%3D3&childType=classic');
    const syncFull = await run('/sync-worker.js?rp=unsafe-url&target=%2Fecho%3Fs%3D1&imp=%2Fimported.js%3Fs%3D1');
    const syncDenied = await run('/sync-worker.js?rp=no-referrer&target=%2Fecho%3Fs%3D2&imp=%2Fimported.js%3Fs%3D2');
    return { full, orig, denied, syncFull, syncDenied };
  });
  assert.equal(nested.full, `${originA}/outer-worker.js?rp=unsafe-url&child=%2Finner-worker.js%3Fn%3D1&childType=classic`);
  assert.equal(nested.orig, `${originA}/`);
  assert.equal(nested.denied, null);
  assert.equal(nested.syncFull.xhr, `${originA}/sync-worker.js?rp=unsafe-url&target=%2Fecho%3Fs%3D1&imp=%2Fimported.js%3Fs%3D1`);
  assert.equal(nested.syncFull.imp, `${originA}/sync-worker.js?rp=unsafe-url&target=%2Fecho%3Fs%3D1&imp=%2Fimported.js%3Fs%3D1`);
  assert.equal(nested.syncDenied.xhr, 'NONE');
  assert.equal(nested.syncDenied.imp, null);
  console.log('ok   nested worker, importScripts, and sync XHR referrers');

  // 3. Cross-origin redirect back to same-origin (swap-origin) strips referrer for
  //    classic no-cors <script> and <iframe> (both HTTP Referer and document.referrer).
  for (const [rp, expected] of [['same-origin', null], ['origin-when-cross-origin', `${originA}/`]]) {
    seenA.clear();
    seenB.clear();
    await page.goto(`${originA}/from/secret?rp=${rp}`);
    const out = await page.evaluate(async ([originA, originB, rp]) => {
      const scriptTarget = `${originA}/echo-script.js?k=${rp}`;
      const scriptBounce = `${originB}/bounce?to=${encodeURIComponent(scriptTarget)}`;
      await new Promise((ok, bad) => {
        const s = document.createElement('script');
        s.src = scriptBounce;
        s.onload = ok;
        s.onerror = bad;
        document.body.append(s);
      });
      const frameTarget = `${originA}/echo-frame.html?k=${rp}`;
      const frameBounce = `${originB}/bounce?to=${encodeURIComponent(frameTarget)}`;
      const frameMsg = await new Promise(ok => {
        addEventListener('message', e => ok(e.data), { once: true });
        const f = document.createElement('iframe');
        f.src = frameBounce;
        document.body.append(f);
      });
      return { scriptRef: window.__scriptRefs[rp], frameMsg };
    }, [originA, originB, rp]);
    assert.equal(out.scriptRef, expected, `classic script swap-origin (${rp})`);
    assert.equal(out.frameMsg.header, expected, `iframe header swap-origin (${rp})`);
    assert.equal(out.frameMsg.docRef, expected ?? '', `iframe document.referrer swap-origin (${rp})`);
  }
  console.log('ok   redirect referrer stripping for script and iframe');

  // 4. <a target="iframe" referrerpolicy / rel=noreferrer>, <svg><a>, invalid img referrerpolicy, prefetch.
  await page.goto(`${originA}/from/links?rp=unsafe-url`);
  const links = await page.evaluate(async originA => {
    const clickIntoFrame = (svg, attrs, href) => new Promise(ok => {
      const name = 'f_' + Math.random().toString(36).slice(2);
      const f = document.createElement('iframe');
      f.name = name;
      document.body.append(f);
      addEventListener('message', e => ok(e.data), { once: true });
      if (svg) {
        const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        const a = document.createElementNS('http://www.w3.org/2000/svg', 'a');
        a.setAttribute('href', href);
        a.setAttribute('target', name);
        for (const [k, v] of Object.entries(attrs)) a.setAttribute(k, v);
        s.append(a);
        document.body.append(s);
        a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      } else {
        const a = document.createElement('a');
        a.href = href;
        a.target = name;
        for (const [k, v] of Object.entries(attrs)) a.setAttribute(k, v);
        document.body.append(a);
        a.click();
      }
    });
    const aNoRef = await clickIntoFrame(false, { referrerpolicy: 'no-referrer' }, `${originA}/echo-frame.html?a=1`);
    const aRelNoRef = await clickIntoFrame(false, { rel: 'noreferrer' }, `${originA}/echo-frame.html?a=2`);
    const svgOrigin = await clickIntoFrame(true, { referrerpolicy: 'origin' }, `${originA}/echo-frame.html?a=3`);
    await new Promise(ok => {
      const l = document.createElement('link');
      l.rel = 'prefetch';
      l.setAttribute('referrerpolicy', 'no-referrer');
      l.href = `${originA}/echo?prefetch=1`;
      l.onload = l.onerror = ok;
      document.head.append(l);
    });
    return { aNoRef, aRelNoRef, svgOrigin };
  }, originA);
  assert.deepEqual(links.aNoRef, { header: null, docRef: '' });
  assert.deepEqual(links.aRelNoRef, { header: null, docRef: '' });
  assert.deepEqual(links.svgOrigin, { header: `${originA}/`, docRef: `${originA}/` });
  assert.equal(seenA.get('/echo?prefetch=1'), null);

  // Invalid img referrerpolicy must not override a stricter document policy.
  seenA.clear();
  await page.goto(`${originA}/page?rp=no-referrer`);
  await page.evaluate(originA => new Promise(ok => {
    const img = document.createElement('img');
    img.setAttribute('referrerpolicy', 'not-a-valid-policy');
    img.onload = img.onerror = ok;
    img.src = `${originA}/pixel.svg?invalid-rp=1`;
    document.body.append(img);
  }), originA);
  assert.equal(seenA.get('/pixel.svg?invalid-rp=1'), null);
  console.log('ok   element referrerpolicy and rel=noreferrer denials');

  // 5. Legacy <meta name="referrer"> keywords work in <meta> but NOT in HTTP headers;
  //    invalid HTTP Referrer-Policy header fails the whole header list.
  await page.goto(`${originA}/page?meta=never`);
  assert.equal(await page.evaluate(() => fetch('/echo?meta=never').then(r => r.text())), 'NONE');

  await page.goto(`${originA}/page?meta=unsafe-url`);
  const metaSrcdoc = await page.evaluate(async originB => {
    const runSrcdoc = meta => new Promise(ok => {
      addEventListener('message', e => ok(e.data), { once: true });
      const f = document.createElement('iframe');
      f.srcdoc = `<meta name="referrer" content="${meta}"><script>fetch(${JSON.stringify(originB + '/echo?m=' + meta)}).then(r => r.text()).then(t => parent.postMessage(t, '*'));</scr` + 'ipt>';
      document.body.append(f);
    });
    return {
      def: await runSrcdoc('default'),
      legacyOrigin: await runSrcdoc('origin-when-crossorigin'),
      always: await runSrcdoc('always'),
    };
  }, originB);
  assert.equal(metaSrcdoc.def, `${originA}/`);
  assert.equal(metaSrcdoc.legacyOrigin, `${originA}/`);
  assert.equal(metaSrcdoc.always, `${originA}/page?meta=unsafe-url`);

  await page.goto(`${originA}/header-legacy-always`);
  // HTTP header 'always' is NOT a valid Referrer-Policy token; default strict-origin-when-cross-origin applies.
  assert.equal(await page.evaluate(b => fetch(b + '/echo?hdr=always').then(r => r.text()), originB), `${originA}/`);

  await page.goto(`${originA}/header-invalid`);
  // One invalid Referrer-Policy header invalidates the header list -> default policy -> same-origin sends full URL.
  assert.equal(await page.evaluate(() => fetch('/echo?hdr=invalid').then(r => r.text())), `${originA}/header-invalid`);
  console.log('ok   legacy meta referrer keywords and strict header parsing');

  // 6. 4,096-character boundary (4K passes full; 4K+1 cuts to origin across all request types).
  await page.goto(`${originA}/page?rp=unsafe-url`);
  const lengthRes = await page.evaluate(async originA => {
    const testAt = async len => {
      history.replaceState(null, '', '/' + 'A'.repeat(len - (originA.length + 1)));
      const fetchRef = await fetch(`/echo?len=${len}`).then(r => r.text());
      await new Promise((ok, bad) => {
        const s = document.createElement('script');
        s.src = `/echo-script.js?k=len${len}`;
        s.onload = ok;
        s.onerror = bad;
        document.body.append(s);
      });
      const frameMsg = await new Promise(ok => {
        addEventListener('message', e => ok(e.data), { once: true });
        const f = document.createElement('iframe');
        f.src = `/echo-frame.html?len=${len}`;
        document.body.append(f);
      });
      const workerRef = await new Promise((ok, bad) => {
        const w = new Worker(`/inner-worker.js?len=${len}`);
        w.onmessage = e => { w.terminate(); ok(e.data); };
        w.onerror = bad;
      });
      const swRef = await new Promise((ok, bad) => {
        const w = new SharedWorker(`/sw-classic.js?len=${len}`, { name: 'len' + len });
        w.port.onmessage = e => ok(e.data);
        w.onerror = bad;
        w.port.start();
      });
      return { url: location.href, fetchRef, scriptRef: window.__scriptRefs['len' + len], frameMsg, workerRef, swRef };
    };
    return { exact4K: await testAt(4096), over4K: await testAt(4097) };
  }, originA);
  assert.equal(lengthRes.exact4K.url.length, 4096);
  assert.equal(lengthRes.exact4K.fetchRef, lengthRes.exact4K.url);
  assert.equal(lengthRes.exact4K.scriptRef, lengthRes.exact4K.url);
  assert.equal(lengthRes.exact4K.frameMsg.header, lengthRes.exact4K.url);
  assert.equal(lengthRes.exact4K.frameMsg.docRef, lengthRes.exact4K.url);
  assert.equal(lengthRes.exact4K.workerRef, lengthRes.exact4K.url);
  assert.equal(lengthRes.exact4K.swRef, lengthRes.exact4K.url);

  assert.equal(lengthRes.over4K.url.length, 4097);
  assert.equal(lengthRes.over4K.fetchRef, `${originA}/`);
  assert.equal(lengthRes.over4K.scriptRef, `${originA}/`);
  assert.equal(lengthRes.over4K.frameMsg.header, `${originA}/`);
  assert.equal(lengthRes.over4K.frameMsg.docRef, `${originA}/`);
  assert.equal(lengthRes.over4K.workerRef, `${originA}/`);
  assert.equal(lengthRes.over4K.swRef, `${originA}/`);
  console.log('ok   4,096-character referrer truncation boundary');

  // 7. Sandboxed opaque-origin iframe never sends a referrer; about:blank iframe omits client referrer
  //    but applies inherited policy to an explicit same-origin referrer URL.
  await page.goto(`${originA}/page?rp=origin`);
  const isolated = await page.evaluate(async ([originA, originB]) => {
    const sandboxFetch = await new Promise(ok => {
      addEventListener('message', e => ok(e.data), { once: true });
      const f = document.createElement('iframe');
      f.sandbox = 'allow-scripts';
      f.srcdoc = `<meta name="referrer" content="always"><script>fetch(${JSON.stringify(originB + '/echo?sb=1')}).then(r => r.text()).then(t => parent.postMessage(t, '*'));</scr` + 'ipt>';
      document.body.append(f);
    });
    const sandboxNav = await new Promise(ok => {
      addEventListener('message', e => ok(e.data), { once: true });
      const f = document.createElement('iframe');
      f.sandbox = 'allow-scripts';
      f.srcdoc = `<meta name="referrer" content="always"><script>location.href = ${JSON.stringify(originB + '/echo-frame.html?sb=2')};</scr` + 'ipt>';
      document.body.append(f);
    });
    const blank = await new Promise(ok => {
      const f = document.createElement('iframe');
      f.onload = () => {
        const s = f.contentDocument.createElement('script');
        s.textContent = `Promise.all([
          fetch(${JSON.stringify(originA + '/echo?blank=client')}).then(r => r.text()),
          fetch(${JSON.stringify(originA + '/echo?blank=explicit')}, { referrer: ${JSON.stringify(originA + '/custom/path')} }).then(r => r.text()),
        ]).then(([client, explicit]) => parent.postMessage({ client, explicit }, '*'));`;
        addEventListener('message', e => ok(e.data), { once: true });
        f.contentDocument.body.append(s);
      };
      document.body.append(f);
    });
    return { sandboxFetch, sandboxNav, blank };
  }, [originA, originB]);
  assert.equal(isolated.sandboxFetch, 'NONE');
  assert.deepEqual(isolated.sandboxNav, { header: null, docRef: '' });
  assert.deepEqual(isolated.blank, { client: 'NONE', explicit: `${originA}/` });
  console.log('ok   opaque-origin and about:blank referrer denials');
} finally {
  await browser?.close().catch(() => {});
  host?.kill();
  serverA.close();
  serverB.close();
}
