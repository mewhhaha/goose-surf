// Focused regression tests for Mixed Content Level 2 and Upgrade Insecure Requests
// across documents, nested/data/blank/srcdoc frames, workers, SharedWorkers and WebSockets.
//   KS_HOST= node test/mixed-content-upgrade.mjs
//   KS_HOST=out/ks-serve node test/mixed-content-upgrade.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createPlain } from 'node:http';
import { createServer as createSecure } from 'node:https';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocketConnection } from '../host/websocket.mjs';
import { fixtureAuthority } from './fixture-ca.mjs';

const deps = process.env.KITESURF_TEST_DEPS ?? resolve('examples');
const { chromium } = createRequire(deps + '/')('playwright-core');
const nativeHost = process.env.KS_HOST || '';
const dir = mkdtempSync(join(tmpdir(), 'ks-sec-req-'));
const ca = fixtureAuthority();
const caPath = join(dir, 'ca.pem');
writeFileSync(caPath, ca.pem);

// Minimal valid 1x1 PNG and 44+16-byte PCM WAV so <img>/<audio>/<video> decode cleanly.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const makeWav = () => {
  const samples = 800; // 0.1s at 8kHz mono 8-bit PCM
  const buf = Buffer.alloc(44 + samples);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + samples, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(8000, 24);
  buf.writeUInt32LE(8000, 28);
  buf.writeUInt16LE(1, 32);
  buf.writeUInt16LE(8, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(samples, 40);
  buf.fill(0x80, 44);
  return buf;
};
const WAV = makeWav();

const hits = { http: [], https: [], ws: [], wss: [] };
const clearHits = () => { hits.http.length = 0; hits.https.length = 0; hits.ws.length = 0; hits.wss.length = 0; };

let httpPort = 0, httpsPort = 0;
const APP = 'web-platform.test', OTHER = 'www.web-platform.test';

const handler = scheme => (req, res) => {
  const host = req.headers.host || '';
  const url = new URL(req.url, `${scheme}://${host}`);
  hits[scheme].push(`${scheme}://${host}${req.url}`);
  const cors = {
    'access-control-allow-origin': '*',
    'timing-allow-origin': '*',
    'cache-control': 'no-store',
  };
  const csp = url.searchParams.get('csp');
  const ro = url.searchParams.get('ro');
  if (csp) cors['content-security-policy'] = csp;
  if (ro) cors['content-security-policy-report-only'] = ro;

  if (url.pathname === '/redir') {
    const to = url.searchParams.get('to');
    res.writeHead(302, { ...cors, location: to });
    res.end();
    return;
  }
  if (url.pathname === '/img.png') {
    res.writeHead(200, { ...cors, 'content-type': 'image/png' });
    res.end(PNG);
    return;
  }
  if (url.pathname === '/tone.wav') {
    res.writeHead(200, { ...cors, 'content-type': 'audio/wav' });
    res.end(WAV);
    return;
  }
  if (url.pathname === '/data') {
    res.writeHead(200, { ...cors, 'content-type': 'text/plain' });
    res.end(`ok:${scheme}`);
    return;
  }
  if (url.pathname === '/script.js') {
    res.writeHead(200, { ...cors, 'content-type': 'application/javascript' });
    res.end('window.__loadedScript = true;');
    return;
  }
  if (url.pathname === '/style.css') {
    res.writeHead(200, { ...cors, 'content-type': 'text/css' });
    res.end('body { color: rgb(1, 2, 3); }');
    return;
  }
  if (url.pathname === '/mod.js') {
    res.writeHead(200, { ...cors, 'content-type': 'application/javascript' });
    res.end(`export const scheme = ${JSON.stringify(scheme)};`);
    return;
  }
  if (url.pathname === '/worker-import.js') {
    const target = url.searchParams.get('import');
    res.writeHead(200, { ...cors, 'content-type': 'application/javascript' });
    res.end(`import { scheme } from ${JSON.stringify(target)};
if (typeof onconnect !== 'undefined') {
  onconnect = e => e.ports[0].postMessage({ scheme });
} else {
  onmessage = () => postMessage({ scheme });
}`);
    return;
  }
  if (url.pathname === '/worker.js') {
    res.writeHead(200, { ...cors, 'content-type': 'application/javascript' });
    res.end(`
async function run(cfg) {
  const out = {};
  try {
    const r = await fetch(cfg.fetchUrl);
    out.fetch = await r.text();
  } catch { out.fetch = 'blocked'; }
  out.xhr = await new Promise(done => {
    const x = new XMLHttpRequest();
    x.onload = () => done(x.responseText);
    x.onerror = () => done('blocked');
    x.open('GET', cfg.xhrUrl);
    x.send();
  });
  out.ws = await new Promise(done => {
    const ws = new WebSocket(cfg.wsUrl);
    ws.onopen = () => ws.send('ping');
    ws.onmessage = e => { const u = ws.url; ws.close(); done(e.data + '@' + u.split(':')[0]); };
    ws.onerror = () => done('blocked');
  });
  if (cfg.importUrl && typeof importScripts === 'function') {
    try { importScripts(cfg.importUrl); out.importScripts = 'ok'; }
    catch { out.importScripts = 'blocked'; }
  }
  try {
    const sx = new XMLHttpRequest();
    sx.open('GET', cfg.xhrUrl, false);
    sx.send();
    out.xhrSync = sx.responseText;
  } catch { out.xhrSync = 'blocked'; }
  return out;
}
if (typeof onconnect !== 'undefined') {
  onconnect = e => {
    const p = e.ports[0];
    p.onmessage = async ev => p.postMessage(await run(ev.data));
  };
} else {
  onmessage = async ev => postMessage(await run(ev.data));
}`);
    return;
  }
  if (url.pathname === '/import-script.js') {
    res.writeHead(200, { ...cors, 'content-type': 'application/javascript' });
    res.end('self.__imported = true;');
    return;
  }
  if (url.pathname === '/child') {
    res.writeHead(200, { ...cors, 'content-type': 'text/html' });
    res.end(`<!doctype html><script>parent.postMessage({ childScheme: location.protocol, host: location.hostname }, '*');</script>`);
    return;
  }
  if (url.pathname === '/nav-top') {
    const to = url.searchParams.get('to');
    res.writeHead(200, { ...cors, 'content-type': 'text/html' });
    res.end(`<!doctype html><script>window.addEventListener('load', () => { top.location.href = ${JSON.stringify(to)}; });</script>`);
    return;
  }
  if (url.pathname === '/landing') {
    res.writeHead(200, { ...cors, 'content-type': 'text/html' });
    res.end(`<!doctype html><script>
if (window.opener) opener.postMessage({ landed: location.protocol + '//' + location.hostname }, '*');
</script><p id="scheme">${scheme}</p>`);
    return;
  }
  if (url.pathname === '/nested-middle') {
    const httpUrl = `http://${APP}:${httpPort}/data?nested_http`;
    const httpsUrl = `https://${APP}:${httpsPort}/data?nested_https`;
    res.writeHead(200, { ...cors, 'content-type': 'text/html' });
    res.end(`<!doctype html><body><script>
onmessage = e => parent.postMessage(e.data, '*');
const f = document.createElement('iframe');
f.src = 'data:text/html,' + encodeURIComponent(\`<!doctype html><body><script>
Promise.all([
  fetch(${JSON.stringify(httpUrl)}).then(r => r.text(), () => 'blocked'),
  fetch(${JSON.stringify(httpsUrl)}).then(r => r.text(), () => 'blocked'),
]).then(([h, s]) => parent.postMessage({ nestedHttp: h, nestedHttps: s }, '*'));
<\\/script></body>\`);
document.body.append(f);
</script></body>`);
    return;
  }
  if (url.pathname === '/page') {
    const meta = url.searchParams.get('meta');
    const body = url.searchParams.get('body') || '';
    res.writeHead(200, { ...cors, 'content-type': 'text/html' });
    res.end(`<!doctype html><html><head>${meta ? `<meta http-equiv="Content-Security-Policy" content="${meta}">` : ''}</head><body>${body}</body></html>`);
    return;
  }
  res.writeHead(404, cors);
  res.end('not found');
};

const attachWs = (server, key) => {
  server.on('upgrade', (req, socket, head) => {
    hits[key].push(`${key}://${req.headers.host}${req.url}`);
    const ws = new WebSocketConnection(req, socket, head);
    ws.onmessage = msg => ws.send(`${key}:${msg}`);
  });
};

const plain = createPlain(handler('http'));
const secure = createSecure(ca.issue({ dns: [APP, OTHER, 'localhost'], ips: ['127.0.0.1'] }), handler('https'));
attachWs(plain, 'ws');
attachWs(secure, 'wss');

const listen = async s => {
  s.listen(0, '127.0.0.1');
  await once(s, 'listening');
  return s.address().port;
};

let hostProc = null, browser = null;
try {
  httpPort = await listen(plain);
  httpsPort = await listen(secure);

  const origins = [
    `https://${APP}:${httpsPort}`, `http://${APP}:${httpPort}`, `http://${APP}:${httpsPort}`,
    `https://${OTHER}:${httpsPort}`, `http://${OTHER}:${httpPort}`, `http://${OTHER}:${httpsPort}`,
    `http://127.0.0.1:${httpPort}`, `http://localhost:${httpPort}`,
    `https://127.0.0.1:${httpsPort}`, `https://localhost:${httpsPort}`,
  ];
  const env = { ...process.env };
  if (nativeHost) {
    env.KS_FIXTURE_ORIGINS = origins.join(',');
    env.KS_FIXTURE_CA = caPath;
    hostProc = spawn(nativeHost, ['--port', '0'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  } else {
    env.NODE_EXTRA_CA_CERTS = caPath;
    hostProc = spawn(process.execPath, ['--import', resolve('test/wpt-hosts.mjs'), resolve('host/ks-serve.mjs'), '--port', '0'], {
      env, stdio: ['ignore', 'pipe', 'inherit'],
    });
  }
  const [line] = await once(hostProc.stdout, 'data');
  browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const ctx = browser.contexts()[0];
  const page = await ctx.newPage();

  const HTTPS_APP = `https://${APP}:${httpsPort}`;
  const HTTP_APP = `http://${APP}:${httpPort}`;
  const HTTP_APP_UP = `http://${APP}:${httpsPort}`;
  const HTTPS_OTHER = `https://${OTHER}:${httpsPort}`;
  const HTTP_OTHER = `http://${OTHER}:${httpPort}`;
  const HTTP_OTHER_UP = `http://${OTHER}:${httpsPort}`;

  // 1. Mixed Content Level 2: autoupgrade image/audio/video, block everything else.
  for (const query of ['', '?csp=block-all-mixed-content']) {
    clearHits();
    await page.goto(`${HTTPS_APP}/page${query}`);
    const res = await page.evaluate(async cfg => {
      const loadImg = (attrs) => new Promise(done => {
        const img = document.createElement('img');
        Object.assign(img, attrs);
        img.onload = () => done({ ok: true, w: img.naturalWidth, h: img.naturalHeight });
        img.onerror = () => done({ ok: false });
        document.body.append(img);
      });
      const loadMedia = (tag, src) => new Promise(done => {
        const el = document.createElement(tag);
        el.onloadeddata = () => done('loaded');
        el.onerror = () => done('blocked');
        el.src = src;
        document.body.append(el);
      });
      const imgPlain = await loadImg({ src: `${cfg.HTTP_APP_UP}/img.png?mc_img` });
      const imgCors = await loadImg({ crossOrigin: 'anonymous', src: `${cfg.HTTP_OTHER_UP}/img.png?mc_img_cors` });
      const imgRedir = await loadImg({ src: `${cfg.HTTPS_APP}/redir?to=${encodeURIComponent(`${cfg.HTTP_APP_UP}/img.png?mc_img_redir`)}` });
      const imgTiming = performance.getEntriesByName(`${cfg.HTTPS_APP}/img.png?mc_img`).map(e => e.transferSize);
      const audio = await loadMedia('audio', `${cfg.HTTP_APP_UP}/tone.wav?mc_audio`);
      const video = await loadMedia('video', `${cfg.HTTP_APP_UP}/tone.wav?mc_video`);

      // Denials: imageset (<picture>, <img srcset>), fetch, xhr, beacon, script, css, prefetch, object, iframe, ws, redirect downgrade
      const picBlocked = await new Promise(done => {
        const p = document.createElement('picture');
        const s = document.createElement('source');
        s.srcset = `${cfg.HTTP_APP_UP}/img.png?mc_pic`;
        const img = document.createElement('img');
        img.src = `${cfg.HTTP_APP_UP}/img.png?mc_pic`;
        img.onload = () => done('loaded');
        img.onerror = () => done('blocked');
        p.append(s, img);
        document.body.append(p);
      });
      const srcsetBlocked = await new Promise(done => {
        const img = document.createElement('img');
        img.srcset = `${cfg.HTTP_APP_UP}/img.png?mc_srcset`;
        img.onload = () => done('loaded');
        img.onerror = () => done('blocked');
        document.body.append(img);
      });
      const srcsetHttpsEntries = performance.getEntriesByName(`${cfg.HTTPS_APP}/img.png?mc_srcset`).length;
      const picHttpsEntries = performance.getEntriesByName(`${cfg.HTTPS_APP}/img.png?mc_pic`).length;

      const fetchBlocked = await fetch(`${cfg.HTTP_APP}/data?mc_fetch`).then(() => 'loaded', () => 'blocked');
      const xhrBlocked = await new Promise(done => {
        const x = new XMLHttpRequest();
        x.onload = () => done('loaded');
        x.onerror = () => done('blocked');
        x.open('GET', `${cfg.HTTP_OTHER}/data?mc_xhr`);
        x.send();
      });
      navigator.sendBeacon(`${cfg.HTTP_APP}/data?mc_beacon`, 'hi');
      const scriptBlocked = await new Promise(done => {
        const s = document.createElement('script');
        s.onload = () => done('loaded');
        s.onerror = () => done('blocked');
        s.src = `${cfg.HTTP_APP}/script.js?mc_script`;
        document.body.append(s);
      });
      const cssBlocked = await new Promise(done => {
        const l = document.createElement('link');
        l.rel = 'stylesheet';
        l.onload = () => done('loaded');
        l.onerror = () => done('blocked');
        l.href = `${cfg.HTTP_APP}/style.css?mc_css`;
        document.body.append(l);
      });
      const prefetchBlocked = await new Promise(done => {
        const l = document.createElement('link');
        l.rel = 'prefetch';
        l.onload = () => done('loaded');
        l.onerror = () => done('blocked');
        l.href = `${cfg.HTTP_APP}/data?mc_prefetch`;
        document.body.append(l);
      });
      const objectBlocked = await new Promise(done => {
        const o = document.createElement('object');
        o.type = 'text/html';
        o.onload = () => done('loaded');
        o.onerror = () => done('blocked');
        o.data = `${cfg.HTTP_APP}/child?mc_object`;
        document.body.append(o);
      });
      const wsBlocked = await new Promise(done => {
        const ws = new WebSocket(`ws://${cfg.APP}:${cfg.httpPort}/ws?mc_ws`);
        ws.onopen = () => done('loaded');
        ws.onerror = () => done('blocked');
      });
      const redirBlocked = await fetch(`${cfg.HTTPS_APP}/redir?to=${encodeURIComponent(`${cfg.HTTP_APP}/data?mc_redir`)}`).then(() => 'loaded', () => 'blocked');
      const iframe = document.createElement('iframe');
      iframe.src = `${cfg.HTTP_APP}/child?mc_iframe`;
      document.body.append(iframe);
      await new Promise(r => setTimeout(r, 150));

      return { imgPlain, imgCors, imgRedir, imgTiming, audio, video, picBlocked, srcsetBlocked, srcsetHttpsEntries, picHttpsEntries, fetchBlocked, xhrBlocked, scriptBlocked, cssBlocked, prefetchBlocked, objectBlocked, wsBlocked, redirBlocked };
    }, { APP, httpPort, HTTPS_APP, HTTP_APP, HTTP_APP_UP, HTTP_OTHER, HTTP_OTHER_UP });

    assert.equal(res.imgPlain.ok, true, `plain img autoupgrade ${query}`);
    assert.equal(res.imgPlain.w, 1);
    assert.equal(res.imgCors.ok, true, `CORS img autoupgrade ${query}`);
    assert.equal(res.imgRedir.ok, true, `redirect-to-http img autoupgrade ${query}`);
    assert.ok(res.imgTiming.length === 1 && res.imgTiming[0] > 0, `upgraded img resource timing ${query}`);
    assert.equal(res.audio, 'loaded', `audio autoupgrade ${query}`);
    assert.equal(res.video, 'loaded', `video autoupgrade ${query}`);
    assert.equal(res.picBlocked, 'blocked', `<picture> denied ${query}`);
    assert.equal(res.srcsetBlocked, 'blocked', `<img srcset> denied ${query}`);
    assert.equal(res.srcsetHttpsEntries, 0);
    assert.equal(res.picHttpsEntries, 0);
    assert.equal(res.fetchBlocked, 'blocked');
    assert.equal(res.xhrBlocked, 'blocked');
    assert.equal(res.scriptBlocked, 'blocked');
    assert.equal(res.cssBlocked, 'blocked');
    assert.equal(res.prefetchBlocked, 'blocked');
    assert.equal(res.objectBlocked, 'blocked');
    assert.equal(res.wsBlocked, 'blocked');
    assert.equal(res.redirBlocked, 'blocked');
    assert.deepEqual(hits.http, [], `no HTTP mixed-content request leaked ${query}`);
    assert.deepEqual(hits.ws, [], `no WS mixed-content connection leaked ${query}`);
  }
  console.log('ok mixed-content top-level');

  // 2. Mixed Content in data: iframe, nested http->https->data iframe, and data: Worker/SharedWorker (even without block-all-mixed-content).
  clearHits();
  await page.goto(`${HTTPS_APP}/page`);
  const dataResults = await page.evaluate(async cfg => {
    const fromDataFrame = await new Promise(done => {
      const f = document.createElement('iframe');
      const onMsg = e => { if (e.source === f.contentWindow) { removeEventListener('message', onMsg); done(e.data); } };
      addEventListener('message', onMsg);
      f.src = 'data:text/html,' + encodeURIComponent(`<!doctype html><body><script>
(async () => {
  const fetchRes = await fetch(${JSON.stringify(cfg.HTTP_APP + '/data?df_fetch')}).then(() => 'loaded', () => 'blocked');
  const wsRes = await new Promise(r => { const w = new WebSocket(${JSON.stringify(`ws://${cfg.APP}:${cfg.httpPort}/ws?df_ws`)}); w.onopen = () => r('loaded'); w.onerror = () => r('blocked'); });
  const imgRes = await new Promise(r => { const i = document.createElement('img'); i.onload = () => r('loaded'); i.onerror = () => r('blocked'); i.src = ${JSON.stringify(cfg.HTTP_APP_UP + '/img.png?df_img')}; });
  const picRes = await new Promise(r => { const p = document.createElement('picture'), s = document.createElement('source'), i = document.createElement('img'); s.srcset = ${JSON.stringify(cfg.HTTP_APP_UP + '/img.png?df_pic')}; i.src = s.srcset; i.onload = () => r('loaded'); i.onerror = () => r('blocked'); p.append(s, i); document.body.append(p); });
  parent.postMessage({ fetchRes, wsRes, imgRes, picRes }, '*');
})();
<\/script></body>`);
      document.body.append(f);
    });

    const workerCode = `
async function check() {
  const f = await fetch(${JSON.stringify(cfg.HTTP_APP + '/data?dw_fetch')}).then(() => 'loaded', () => 'blocked');
  const x = await new Promise(r => { const q = new XMLHttpRequest(); q.onload = () => r('loaded'); q.onerror = () => r('blocked'); q.open('GET', ${JSON.stringify(cfg.HTTP_APP + '/data?dw_xhr')}); q.send(); });
  const w = await new Promise(r => { const s = new WebSocket(${JSON.stringify(`ws://${cfg.APP}:${cfg.httpPort}/ws?dw_ws`)}); s.onopen = () => r('loaded'); s.onerror = () => r('blocked'); });
  return { f, x, w };
}
if (typeof onconnect !== 'undefined') { onconnect = e => check().then(r => e.ports[0].postMessage(r)); }
else { onmessage = () => check().then(r => postMessage(r)); }`;
    const dw = new Worker('data:text/javascript,' + encodeURIComponent(workerCode));
    const dedicatedData = await new Promise(r => { dw.onmessage = e => r(e.data); dw.postMessage(''); });
    dw.terminate();
    const sw = new SharedWorker('data:text/javascript,' + encodeURIComponent(workerCode));
    const sharedData = await new Promise(r => { sw.port.onmessage = e => r(e.data); sw.port.start(); });
    const swMod = new SharedWorker('data:text/javascript,' + encodeURIComponent(`import ${JSON.stringify(cfg.HTTP_APP + '/mod.js?dw_mod')}; onconnect = e => e.ports[0].postMessage('loaded');`), { type: 'module' });
    const sharedModImport = await new Promise(r => {
      swMod.onerror = () => r('blocked');
      swMod.port.onmessage = () => r('loaded');
      swMod.port.start();
    });
    return { fromDataFrame, dedicatedData, sharedData, sharedModImport };
  }, { APP, httpPort, HTTP_APP, HTTP_APP_UP });

  assert.deepEqual(dataResults.fromDataFrame, { fetchRes: 'blocked', wsRes: 'blocked', imgRes: 'loaded', picRes: 'blocked' });
  assert.deepEqual(dataResults.dedicatedData, { f: 'blocked', x: 'blocked', w: 'blocked' });
  assert.deepEqual(dataResults.sharedData, { f: 'blocked', x: 'blocked', w: 'blocked' });
  assert.equal(dataResults.sharedModImport, 'blocked');
  assert.deepEqual(hits.http, [], 'no HTTP request leaked from data: iframe/workers');
  assert.deepEqual(hits.ws, [], 'no WS connection leaked from data: iframe/workers');

  // Nested iframes: http -> https -> data: must still prohibit mixed content.
  clearHits();
  await page.goto(`${HTTP_APP}/page`);
  const nested = await page.evaluate(middleUrl => new Promise(done => {
    const onMsg = e => { if (e.data && 'nestedHttp' in e.data) { removeEventListener('message', onMsg); done(e.data); } };
    addEventListener('message', onMsg);
    const f = document.createElement('iframe');
    f.src = middleUrl;
    document.body.append(f);
  }), `${HTTPS_APP}/nested-middle`);
  assert.deepEqual(nested, { nestedHttp: 'blocked', nestedHttps: 'ok:https' });
  assert.ok(!hits.http.some(u => u.includes('nested_http')), 'nested data: iframe under https must block http');

  // Sandboxed iframe (opaque origin, allow-scripts only) on HTTPS: mixed content blocked, plain img autoupgraded.
  clearHits();
  await page.goto(`${HTTPS_APP}/page`);
  const sandboxMc = await page.evaluate(cfg => new Promise(done => {
    const f = document.createElement('iframe');
    f.sandbox = 'allow-scripts';
    const onMsg = e => { if (e.source === f.contentWindow) { removeEventListener('message', onMsg); done(e.data); } };
    addEventListener('message', onMsg);
    const body = `<script>
(async () => {
  const fetchRes = await fetch(${JSON.stringify(cfg.HTTP_APP + '/data?sb_fetch')}).then(() => 'loaded', () => 'blocked');
  const xhrRes = await new Promise(r => { const x = new XMLHttpRequest(); x.onload = () => r('loaded'); x.onerror = () => r('blocked'); x.open('GET', ${JSON.stringify(cfg.HTTP_APP + '/data?sb_xhr')}); x.send(); });
  const wsRes = await new Promise(r => { const w = new WebSocket(${JSON.stringify(`ws://${cfg.APP}:${cfg.httpPort}/ws?sb_ws`)}); w.onopen = () => r('loaded'); w.onerror = () => r('blocked'); });
  const redirRes = await fetch(${JSON.stringify(`${cfg.HTTPS_APP}/redir?to=${encodeURIComponent(cfg.HTTP_APP + '/data?sb_redir')}`)}).then(() => 'loaded', () => 'blocked');
  const picRes = await new Promise(r => { const p = document.createElement('picture'), s = document.createElement('source'), i = document.createElement('img'); s.srcset = ${JSON.stringify(cfg.HTTP_APP_UP + '/img.png?sb_pic')}; i.src = s.srcset; i.onload = () => r('loaded'); i.onerror = () => r('blocked'); p.append(s, i); document.body.append(p); });
  const imgRes = await new Promise(r => { const i = document.createElement('img'); i.onload = () => r('loaded'); i.onerror = () => r('blocked'); i.src = ${JSON.stringify(cfg.HTTP_APP_UP + '/img.png?sb_img')}; });
  parent.postMessage({ fetchRes, xhrRes, wsRes, redirRes, picRes, imgRes }, '*');
})();
<\/script>`;
    f.src = `${cfg.HTTPS_APP}/page?body=${encodeURIComponent(body)}`;
    document.body.append(f);
  }), { APP, httpPort, HTTPS_APP, HTTP_APP, HTTP_APP_UP });
  assert.deepEqual(sandboxMc, { fetchRes: 'blocked', xhrRes: 'blocked', wsRes: 'blocked', redirRes: 'blocked', picRes: 'blocked', imgRes: 'loaded' });
  assert.deepEqual(hits.http, [], 'no HTTP request leaked from sandboxed iframe');
  assert.deepEqual(hits.ws, [], 'no WS connection leaked from sandboxed iframe');
  console.log('ok mixed-content data, sandboxed frames & workers');

  // 3. Upgrade Insecure Requests: document, blank/srcdoc iframes, workers, SharedWorkers, WebSocket, XHR, static imports.
  clearHits();
  await page.goto(`${HTTPS_APP}/page?csp=upgrade-insecure-requests`);
  const uirDoc = await page.evaluate(async cfg => {
    const f = await fetch(`${cfg.HTTP_OTHER_UP}/data?uir_fetch`).then(r => r.text());
    const fSameOriginMode = await fetch(`${cfg.HTTP_APP_UP}/data?uir_same`, { mode: 'same-origin' }).then(r => r.text());
    const fRedir = await fetch(`${cfg.HTTPS_APP}/redir?to=${encodeURIComponent(`${cfg.HTTP_APP_UP}/data?uir_redir`)}`).then(r => r.text());
    const xhrAsync = await new Promise(done => {
      const x = new XMLHttpRequest();
      x.onload = () => done(x.responseText);
      x.onerror = () => done('err');
      x.open('GET', `${cfg.HTTP_OTHER_UP}/data?uir_xhr`);
      x.send();
    });
    const xhrSync = (() => {
      const x = new XMLHttpRequest();
      x.open('GET', `${cfg.HTTP_APP_UP}/data?uir_sync`, false);
      x.send();
      return x.responseText;
    })();
    const ws = await new Promise(done => {
      const s = new WebSocket(`ws://${cfg.OTHER}:${cfg.httpsPort}/ws?uir_ws`);
      s.onopen = () => s.send('hi');
      s.onmessage = e => { const u = s.url; s.close(); done({ msg: e.data, scheme: u.split(':')[0] }); };
      s.onerror = () => done('err');
    });
    const pic = await new Promise(done => {
      const p = document.createElement('picture'), s = document.createElement('source'), i = document.createElement('img');
      s.srcset = `${cfg.HTTP_APP_UP}/img.png?uir_pic`;
      i.src = s.srcset;
      i.onload = () => done('loaded');
      i.onerror = () => done('err');
      p.append(s, i);
      document.body.append(p);
    });
    const iframe = await new Promise(done => {
      const fr = document.createElement('iframe');
      const onMsg = e => { if (e.source === fr.contentWindow) { removeEventListener('message', onMsg); done(e.data); } };
      addEventListener('message', onMsg);
      fr.src = `${cfg.HTTP_OTHER_UP}/child?uir_iframe`;
      document.body.append(fr);
    });
    // Blank iframe written via document.write inherits UIR.
    const blank = await new Promise(done => {
      const fr = document.createElement('iframe');
      const onMsg = e => { if (e.source === fr.contentWindow) { removeEventListener('message', onMsg); done(e.data); } };
      addEventListener('message', onMsg);
      document.body.append(fr);
      fr.contentDocument.write(`<!doctype html><script>
Promise.all([
  fetch(${JSON.stringify(cfg.HTTP_OTHER_UP + '/data?blank_fetch')}).then(r => r.text()),
  new Promise(r => { const s = new WebSocket(${JSON.stringify(`ws://${cfg.APP}:${cfg.httpsPort}/ws?blank_ws`)}); s.onopen = () => s.send('b'); s.onmessage = e => { s.close(); r(e.data); }; s.onerror = () => r('err'); }),
]).then(([f, w]) => parent.postMessage({ f, w }, '*'));
<\/script>`);
      fr.contentDocument.close();
    });
    // Sandboxed cross-origin iframe (allow-scripts only, no CSP of its own) inherits UIR from parent.
    const sandboxUir = await new Promise(done => {
      const fr = document.createElement('iframe');
      fr.sandbox = 'allow-scripts';
      const onMsg = e => { if (e.source === fr.contentWindow) { removeEventListener('message', onMsg); done(e.data); } };
      addEventListener('message', onMsg);
      const body = `<script>
(async () => {
  const f = await fetch(${JSON.stringify(cfg.HTTP_APP_UP + '/data?sb_uir_f')}).then(r => r.text(), () => 'err');
  const r = await fetch(${JSON.stringify(`${cfg.HTTPS_APP}/redir?to=${encodeURIComponent(cfg.HTTP_APP_UP + '/data?sb_uir_redir')}`)}).then(x => x.text(), () => 'err');
  const w = await new Promise(res => { const s = new WebSocket(${JSON.stringify(`ws://${cfg.APP}:${cfg.httpsPort}/ws?sb_uir_ws`)}); s.onopen = () => s.send('s'); s.onmessage = e => { const u = s.url; s.close(); res(e.data + '@' + u.split(':')[0]); }; s.onerror = () => res('err'); });
  parent.postMessage({ f, r, w }, '*');
})();
<\/script>`;
      fr.src = `${cfg.HTTPS_OTHER}/page?body=${encodeURIComponent(body)}`;
      document.body.append(fr);
    });
    // Worker constructor same-origin check MUST NOT be weakened by UIR.
    let workerSameOriginErr = '', sharedSameOriginErr = '';
    try { new Worker(`${cfg.HTTP_APP_UP}/worker.js`); } catch (e) { workerSameOriginErr = e.name; }
    try { new SharedWorker(`${cfg.HTTP_APP_UP}/worker.js`); } catch (e) { sharedSameOriginErr = e.name; }

    // Module worker & SharedWorker static imports use creator's UIR even without CSP on worker script.
    const wi = new Worker(`${cfg.HTTPS_APP}/worker-import.js?import=${encodeURIComponent(`${cfg.HTTP_OTHER_UP}/mod.js?wi`)}`, { type: 'module' });
    const workerImport = await new Promise(r => { wi.onmessage = e => r(e.data.scheme); wi.onerror = () => r('err'); wi.postMessage(''); });
    wi.terminate();
    const swi = new SharedWorker(`${cfg.HTTPS_APP}/worker-import.js?import=${encodeURIComponent(`${cfg.HTTP_OTHER_UP}/mod.js?swi`)}`, { type: 'module' });
    const sharedImport = await new Promise(r => { swi.port.onmessage = e => r(e.data.scheme); swi.onerror = () => r('err'); swi.port.start(); });

    // data: Worker and data: SharedWorker inherit UIR from page.
    const dataScript = await fetch(`${cfg.HTTPS_APP}/worker.js`).then(r => r.text());
    const taskCfg = { fetchUrl: `${cfg.HTTP_OTHER_UP}/data?dw_uir`, xhrUrl: `${cfg.HTTP_OTHER_UP}/data?dw_uir_x`, wsUrl: `ws://${cfg.OTHER}:${cfg.httpsPort}/ws?dw_uir_ws`, importUrl: `${cfg.HTTP_OTHER_UP}/import-script.js?dw_uir_i` };
    const dw = new Worker('data:text/javascript,' + encodeURIComponent(dataScript));
    const dwRes = await new Promise(r => { dw.onmessage = e => r(e.data); dw.postMessage(taskCfg); });
    dw.terminate();
    const sw = new SharedWorker('data:text/javascript,' + encodeURIComponent(dataScript));
    const swRes = await new Promise(r => { sw.port.onmessage = e => r(e.data); sw.port.start(); sw.port.postMessage(taskCfg); });

    return { f, fSameOriginMode, fRedir, xhrAsync, xhrSync, ws, pic, iframe, blank, sandboxUir, workerSameOriginErr, sharedSameOriginErr, workerImport, sharedImport, dwRes, swRes };
  }, { APP, OTHER, httpsPort, HTTPS_APP, HTTPS_OTHER, HTTP_APP_UP, HTTP_OTHER_UP });

  assert.equal(uirDoc.f, 'ok:https');
  assert.equal(uirDoc.fSameOriginMode, 'ok:https');
  assert.equal(uirDoc.fRedir, 'ok:https');
  assert.equal(uirDoc.xhrAsync, 'ok:https');
  assert.equal(uirDoc.xhrSync, 'ok:https');
  assert.deepEqual(uirDoc.ws, { msg: 'wss:hi', scheme: 'wss' });
  assert.equal(uirDoc.pic, 'loaded');
  assert.deepEqual(uirDoc.iframe, { childScheme: 'https:', host: OTHER });
  assert.deepEqual(uirDoc.blank, { f: 'ok:https', w: 'wss:b' });
  assert.deepEqual(uirDoc.sandboxUir, { f: 'ok:https', r: 'ok:https', w: 'wss:s@wss' });
  assert.equal(uirDoc.workerSameOriginErr, 'SecurityError', 'Worker same-origin check preserved');
  assert.equal(uirDoc.sharedSameOriginErr, 'SecurityError', 'SharedWorker same-origin check preserved');
  assert.equal(uirDoc.workerImport, 'https');
  assert.equal(uirDoc.sharedImport, 'https');
  assert.deepEqual(uirDoc.dwRes, { fetch: 'ok:https', xhr: 'ok:https', xhrSync: 'ok:https', ws: 'wss:ping@wss', importScripts: 'ok' });
  assert.deepEqual(uirDoc.swRes, { fetch: 'ok:https', xhr: 'ok:https', xhrSync: 'ok:https', ws: 'wss:ping@wss', importScripts: 'ok' });
  assert.deepEqual(hits.http, [], 'no un-upgraded HTTP traffic under UIR');
  assert.deepEqual(hits.ws, [], 'no un-upgraded WS traffic under UIR');
  console.log('ok upgrade-insecure-requests document & inherited contexts');

  // 4. Worker & SharedWorker delivering their own HTTP CSP: upgrade-insecure-requests (page has NO UIR).
  clearHits();
  await page.goto(`${HTTPS_APP}/page`);
  const httpWorkers = await page.evaluate(async cfg => {
    const taskCfg = { fetchUrl: `${cfg.HTTP_OTHER_UP}/data?hw_f`, xhrUrl: `${cfg.HTTP_OTHER_UP}/data?hw_x`, wsUrl: `ws://${cfg.OTHER}:${cfg.httpsPort}/ws?hw_ws`, importUrl: `${cfg.HTTP_OTHER_UP}/import-script.js?hw_i` };
    const w = new Worker(`${cfg.HTTPS_APP}/worker.js?csp=upgrade-insecure-requests`);
    const wRes = await new Promise(r => { w.onmessage = e => r(e.data); w.postMessage(taskCfg); });
    w.terminate();
    const sw = new SharedWorker(`${cfg.HTTPS_APP}/worker.js?csp=upgrade-insecure-requests`);
    const swRes = await new Promise(r => { sw.port.onmessage = e => r(e.data); sw.port.start(); sw.port.postMessage(taskCfg); });
    return { wRes, swRes };
  }, { OTHER, httpsPort, HTTPS_APP, HTTP_OTHER_UP });
  assert.deepEqual(httpWorkers.wRes, { fetch: 'ok:https', xhr: 'ok:https', xhrSync: 'ok:https', ws: 'wss:ping@wss', importScripts: 'ok' });
  assert.deepEqual(httpWorkers.swRes, { fetch: 'ok:https', xhr: 'ok:https', xhrSync: 'ok:https', ws: 'wss:ping@wss', importScripts: 'ok' });
  assert.deepEqual(hits.http, []);
  assert.deepEqual(hits.ws, []);
  console.log('ok upgrade-insecure-requests HTTP worker & SharedWorker');

  // 5. Top-level link navigation upgrades ONLY hostnames in upgradeNavigations, including dynamic <meta> + cross-origin iframe.
  clearHits();
  await page.goto(`${HTTPS_APP}/page`);
  const navResults = await page.evaluate(async cfg => {
    const openAndWait = (url) => new Promise((done, fail) => {
      const w = window.open(url);
      const timer = setTimeout(() => { removeEventListener('message', onMsg); w?.close(); fail(new Error('timeout ' + url)); }, 8000);
      const onMsg = e => {
        if (e.data && e.data.landed) {
          clearTimeout(timer);
          removeEventListener('message', onMsg);
          w?.close();
          done(e.data.landed);
        }
      };
      addEventListener('message', onMsg);
    });
    // Same host -> upgraded to https:
    const sameHost = await openAndWait(`${cfg.HTTPS_APP}/page?csp=upgrade-insecure-requests&body=${encodeURIComponent(`<a id="a" href="${cfg.HTTP_APP_UP}/landing">go</a><script>onload=()=>a.click();</script>`)}`);
    // Cross host -> NOT in upgradeNavigations -> stays http:
    const crossHost = await openAndWait(`${cfg.HTTPS_APP}/page?csp=upgrade-insecure-requests&body=${encodeURIComponent(`<a id="a" href="${cfg.HTTP_OTHER}/landing">go</a><script>onload=()=>a.click();</script>`)}`);
    // Dynamic <meta> UIR on parent -> cross-origin iframe navigates top to parent host -> upgraded!
    const dynamicMeta = await openAndWait(`${cfg.HTTPS_APP}/page?body=${encodeURIComponent(`<script>
const m = document.createElement('meta'); m.httpEquiv = 'Content-Security-Policy'; m.content = 'upgrade-insecure-requests'; document.head.append(m);
const f = document.createElement('iframe'); f.sandbox = 'allow-scripts allow-top-navigation';
f.src = ${JSON.stringify(`${cfg.HTTPS_OTHER}/nav-top?to=${encodeURIComponent(`${cfg.HTTP_APP_UP}/landing`)}`)};
document.body.append(f);
</script>`)}`);
    // Cross-origin iframe WITHOUT UIR navigates top to child's own host -> NOT in upgradeNavigations -> stays http:
    const crossIframeNoUpgrade = await openAndWait(`${cfg.HTTPS_APP}/page?csp=upgrade-insecure-requests&body=${encodeURIComponent(`<iframe sandbox="allow-scripts allow-top-navigation" src="${cfg.HTTPS_OTHER}/nav-top?to=${encodeURIComponent(`${cfg.HTTP_OTHER}/landing`)}"></iframe>`)}`);
    return { sameHost, crossHost, dynamicMeta, crossIframeNoUpgrade };
  }, { HTTPS_APP, HTTP_APP_UP, HTTPS_OTHER, HTTP_OTHER });

  assert.equal(navResults.sameHost, `https://${APP}`);
  assert.equal(navResults.crossHost, `http://${OTHER}`);
  assert.equal(navResults.dynamicMeta, `https://${APP}`);
  assert.equal(navResults.crossIframeNoUpgrade, `http://${OTHER}`);
  console.log('ok upgrade-insecure-requests navigation set');

  // 6. Denial: Content-Security-Policy-Report-Only: upgrade-insecure-requests MUST be a no-op.
  clearHits();
  await page.goto(`${HTTPS_APP}/page?ro=upgrade-insecure-requests`);
  const roHttps = await page.evaluate(async cfg => {
    const f = await fetch(`${cfg.HTTP_APP_UP}/data?ro_https`).then(() => 'loaded', () => 'blocked');
    const ws = await new Promise(r => { const s = new WebSocket(`ws://${cfg.APP}:${cfg.httpsPort}/ws?ro_ws`); s.onopen = () => r('loaded'); s.onerror = () => r('blocked'); });
    return { f, ws };
  }, { APP, httpsPort, HTTP_APP_UP });
  assert.deepEqual(roHttps, { f: 'blocked', ws: 'blocked' }, 'Report-Only UIR must not upgrade on HTTPS');
  assert.ok(!hits.https.some(u => u.includes('ro_https')));
  assert.ok(!hits.wss.some(u => u.includes('ro_ws')));

  clearHits();
  await page.goto(`${HTTP_APP}/page?ro=upgrade-insecure-requests`);
  const roHttp = await page.evaluate(async cfg => {
    const f = await fetch(`${cfg.HTTP_APP}/data?ro_http`).then(r => r.text());
    const ws = await new Promise(r => { const s = new WebSocket(`ws://${cfg.APP}:${cfg.httpPort}/ws?ro_ws_http`); s.onopen = () => s.send('x'); s.onmessage = e => { s.close(); r(e.data); }; s.onerror = () => r('err'); });
    return { f, ws };
  }, { APP, httpPort, HTTP_APP });
  assert.deepEqual(roHttp, { f: 'ok:http', ws: 'ws:x' }, 'Report-Only UIR must stay HTTP/WS on HTTP page');
  assert.ok(!hits.https.some(u => u.includes('ro_http')));
  console.log('ok report-only denial');

  // 7. Trustworthy loopback addresses (127.0.0.1 and localhost) are left alone under
  // both Mixed Content (with or without block-all-mixed-content) and Upgrade Insecure Requests.
  for (const query of ['', '?csp=block-all-mixed-content', '?csp=upgrade-insecure-requests']) {
    clearHits();
    await page.goto(`${HTTPS_APP}/page${query}`);
    const lb = await page.evaluate(async cfg => {
      const checkHost = async host => {
        const f = await fetch(`http://${host}:${cfg.httpPort}/data?lb_f_${host}`).then(r => r.text(), () => 'blocked');
        const img = await new Promise(done => {
          const i = document.createElement('img');
          i.onload = () => done('loaded');
          i.onerror = () => done('blocked');
          i.src = `http://${host}:${cfg.httpPort}/img.png?lb_img_${host}`;
        });
        const ws = await new Promise(done => {
          const s = new WebSocket(`ws://${host}:${cfg.httpPort}/ws?lb_ws_${host}`);
          s.onopen = () => s.send('lb');
          s.onmessage = e => { const scheme = s.url.split(':')[0]; s.close(); done(e.data + '@' + scheme); };
          s.onerror = () => done('blocked');
        });
        return { f, img, ws };
      };
      return { ip: await checkHost('127.0.0.1'), name: await checkHost('localhost') };
    }, { httpPort });
    assert.deepEqual(lb.ip, { f: 'ok:http', img: 'loaded', ws: 'ws:lb@ws' }, `127.0.0.1 left alone ${query}`);
    assert.deepEqual(lb.name, { f: 'ok:http', img: 'loaded', ws: 'ws:lb@ws' }, `localhost left alone ${query}`);
    assert.ok(hits.http.some(u => u.includes('lb_f_127.0.0.1')) && hits.http.some(u => u.includes('lb_img_localhost')), `loopback stayed HTTP ${query}`);
    assert.ok(hits.ws.some(u => u.includes('lb_ws_127.0.0.1')) && hits.ws.some(u => u.includes('lb_ws_localhost')), `loopback stayed WS ${query}`);
    assert.ok(!hits.https.some(u => u.includes('lb_')) && !hits.wss.some(u => u.includes('lb_')), `loopback never upgraded ${query}`);
  }
  console.log('ok trustworthy loopback left alone');

  await page.close();
} finally {
  if (browser) await browser.close().catch(() => {});
  if (hostProc) {
    hostProc.kill();
    await Promise.race([once(hostProc, 'exit'), delay(3000)]);
  }
  plain.closeAllConnections?.(); plain.close();
  secure.closeAllConnections?.(); secure.close();
  rmSync(dir, { recursive: true, force: true });
}
process.exit(0);
