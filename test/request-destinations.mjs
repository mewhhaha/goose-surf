// What requests say they are for: the scripts of each kind of worker, what these import, and a page's
// own. Servers read it in Sec-Fetch-Dest and Sec-Fetch-Mode, service workers in request.destination.
// KS_HOST names a native host, without it the Node host runs, and with --chromium Chromium does.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const asked = new Map();
const answer = 'self.postMessage?.(1); self.onconnect = e => e.ports[0].postMessage(1);';
const scripts = {
  '/classic.js': 'importScripts("/imported-by-classic.js");' + answer,
  '/shared.js': 'importScripts("/imported-by-shared.js");' + answer,
  '/module.js': answer, '/shared-module.js': answer,
  '/service.js': `importScripts('/imported-by-service.js');
    const seen = {};
    addEventListener('activate', e => e.waitUntil(clients.claim()));
    addEventListener('fetch', e => { seen[new URL(e.request.url).pathname] = e.request.destination; });
    onmessage = e => e.source.postMessage(seen);`,
};
const server = createServer((req, res) => {
  const path = req.url.split('?')[0];
  if (path === '/favicon.ico') return res.writeHead(404).end();
  asked.set(path, [req.headers['sec-fetch-dest'], req.headers['sec-fetch-mode']]);
  const type = path === '/' || path === '/frame' ? 'text/html' : path === '/style.css' ? 'text/css' : 'text/javascript';
  if (path === '/') res.setHeader('content-security-policy', "img-src 'none'; report-uri /report");
  res.writeHead(200, {'content-type':type}).end(scripts[path] ?? (type === 'text/html' ? '<!doctype html><body>' : ''));
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;

// Starts one of each. `n` keeps a second round from sharing the workers of the first.
const load = async n => {
  const once = (target, type = 'load') => new Promise((done, fail) => { target.addEventListener(type, done, {once:true}); target.onerror = () => fail(Error('cannot load')); });
  const heard = (worker, port = worker) => new Promise((done, fail) => { port.onmessage = done; worker.onerror = () => fail(Error('no worker')); });
  await heard(new Worker('/classic.js?' + n));
  await heard(new Worker('/module.js?' + n, {type:'module'}));
  for (const [url, type] of [['/shared.js?', 'classic'], ['/shared-module.js?', 'module']]) {
    const worker = new SharedWorker(url + n, {type});
    await heard(worker, worker.port);
  }
  const add = (tag, fields) => { const e = Object.assign(document.createElement(tag), fields); const loaded = once(e); document.body.append(e); return loaded; };
  await add('script', {src:'/script.js?' + n});
  await add('script', {src:'/script.mjs?' + n, type:'module'});
  await add('link', {href:'/style.css?' + n, rel:'stylesheet'});
  await add('link', {href:'/prefetched.js?' + n, rel:'prefetch'});
  await add('iframe', {src:'/frame?' + n});
  await import('/imported.mjs?' + n);
  await fetch('/fetched.js?' + n);
};
const wanted = {
  '/classic.js':['worker', 'same-origin'], '/imported-by-classic.js':['script', 'no-cors'], '/module.js':['worker', 'same-origin'],
  '/shared.js':['sharedworker', 'same-origin'], '/imported-by-shared.js':['script', 'no-cors'], '/shared-module.js':['sharedworker', 'same-origin'],
  '/script.js':['script', 'no-cors'], '/script.mjs':['script', 'cors'], '/imported.mjs':['script', 'cors'],
  '/style.css':['style', 'no-cors'], '/prefetched.js':['empty', 'no-cors'], '/frame':['iframe', 'navigate'], '/fetched.js':['empty', 'cors'],
};
let host, browser;
try {
  if (process.argv.includes('--chromium')) browser = await chromium.launch({executablePath:process.env.CHROMIUM});
  else {
    const native = process.env.KS_HOST;
    host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'], {stdio:['ignore', 'pipe', 'inherit']});
    const [line] = await once(host.stdout, 'data');
    browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  }
  const page = await browser.newPage();
  page.setDefaultTimeout(20000);
  await page.goto(origin);
  asked.clear();
  await page.evaluate(load, 1);
  assert.deepEqual(Object.fromEntries(asked), wanted);
  console.log('ok   requests of a page and its workers');

  asked.clear();
  await page.evaluate(() => new Promise(done => {
    document.addEventListener('securitypolicyviolation', () => setTimeout(done, 50));
    document.body.append(Object.assign(new Image, {src:'/image.png'}));
  }));
  for (let i = 0; i < 100 && !asked.has('/report'); i++) await new Promise(done => setTimeout(done, 20));
  assert.deepEqual(asked.get('/report'), ['report', 'no-cors']);
  console.log('ok   reports of a policy');

  asked.clear();
  await page.evaluate(async () => {
    const claimed = new Promise(done => { navigator.serviceWorker.oncontrollerchange = done; });
    await navigator.serviceWorker.register('/service.js');
    await claimed;
  });
  assert.deepEqual(Object.fromEntries(asked), {'/service.js':['serviceworker', 'same-origin'], '/imported-by-service.js':['script', 'no-cors']});
  await page.evaluate(load, 2);
  const seen = await page.evaluate(() => new Promise(done => {
    navigator.serviceWorker.onmessage = e => done(e.data);
    navigator.serviceWorker.controller.postMessage('');
  }));
  const words = Object.fromEntries(Object.entries(wanted).map(([path, [destination]]) => [path, destination === 'empty' ? '' : destination]));
  for (const path of Object.keys(words)) assert.equal(seen[path], words[path], 'the service worker sees ' + path);
  console.log('ok   a service worker and what it sees');
} finally {
  await browser?.close();
  host?.kill();
  server.close();
}
