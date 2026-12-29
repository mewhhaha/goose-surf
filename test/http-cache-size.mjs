// The browser process keeps only a few answers that it can neither use again nor
// check with the server: force-cache still finds the last ones, and a crawl
// doesn't grow. All others stay, and no page loses an answer it waits for.
// KS_HOST names a native host, without it the Node host runs, and with KS_REAL
// Chromium does, without the parts on size.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const real = !!process.env.KS_REAL, native = process.env.KS_HOST;

if (!real) {
  // ------------------------------------------------------- the cache by itself
  const {HttpCache} = await import('../host/network.mjs');
  const MiB = 1024 * 1024, cache = new HttpCache(), other = new HttpCache();
  const put = (c, url, headers, size, status = 200) => c.store('http://h/' + url, status, 'OK', Object.entries(headers), [], Buffer.alloc(size));
  const has = (c, url) => !!c.lookup('http://h/' + url, []);
  const usable = {
    lifetime: {'cache-control': 'max-age=60'}, expires: {expires: new Date(Date.now() + 1e5).toUTCString()}, etag: {etag: '"1"'},
    modified: {'last-modified': new Date(0).toUTCString()}, checked: {'cache-control': 'no-cache', etag: '"1"'},
    late: {'cache-control': 'max-age=0, stale-while-revalidate=60'},
  };
  const useless = {
    plain: {}, checkless: {'cache-control': 'no-cache', expires: new Date(Date.now() + 1e5).toUTCString()}, stale: {'cache-control': 'max-age=0'},
    old: {'cache-control': 'max-age=5', age: '9'}, whileless: {'cache-control': 'stale-while-revalidate=60'},
  };
  for (const [name, headers] of Object.entries({...usable, ...useless})) put(cache, name, headers, 1000);
  put(cache, 'part', {etag: '"1"', 'content-range': 'bytes 0-999/2000'}, 1000, 206);
  for (const name of [...Object.keys({...usable, ...useless}), 'part']) assert(has(cache, name), name + ' is there at first');
  // Contexts share the room.
  for (let i = 0; i < 10; i++) put(i % 2 ? cache : other, 'large' + i, {}, MiB);
  for (const name in usable) assert(has(cache, name), name + ' stays');
  for (const name of [...Object.keys(useless), 'part']) assert(!has(cache, name), name + ' goes');
  assert(!has(other, 'large0') && has(other, 'large8') && has(cache, 'large9'), 'the last ones stay');
  put(cache, 'huge', {}, 11 * MiB);
  assert(has(cache, 'huge') && !has(cache, 'large9') && has(cache, 'etag'), 'one that is larger than the room');
  cache.clear(); other.clear();
  // Evicting an unchecked Vary variant must not drop a fresh sibling at the same URL.
  cache.store('http://h/vary', 200, 'OK', [['vary', 'X-V'], ['cache-control', 'no-cache']], [['x-v', 'A']], Buffer.alloc(MiB));
  cache.store('http://h/vary', 200, 'OK', [['vary', 'X-V'], ['cache-control', 'max-age=3600']], [['x-v', 'B']], Buffer.from('FRESH-B'));
  for (let i = 0; i < 9; i++) put(cache, 'vary-push' + i, {'cache-control': 'no-cache'}, MiB);
  assert(!cache.lookup('http://h/vary', [['x-v', 'A']]), 'unchecked Vary sibling evicted');
  assert.equal(cache.lookup('http://h/vary', [['x-v', 'B']])?.bytes.toString(), 'FRESH-B', 'fresh Vary sibling preserved');
  cache.clear();
  for (let i = 0; i < 8; i++) put(cache, 'again' + i, {}, MiB);
  assert(has(cache, 'again0') && has(cache, 'again7'), 'an empty cache has all its room');
  cache.clear();
  console.log('ok   what the cache keeps');
}

const hits = new Map(), letters = 'abcdefghijklmnopqrstuvwxyz';
const body = (n, size) => (n + letters[n % 26]).padEnd(100, letters[n % 26]).repeat(size / 100);
const server = createServer((q, r) => {
  const url = new URL(q.url, 'http://x'), [, what, n] = url.pathname.split('/');
  hits.set(q.url, (hits.get(q.url) ?? 0) + 1);
  if (what === 'page') { r.setHeader('content-type', 'text/html'); return r.end(`<!doctype html><title>${n}</title><p>${n}</p><!--${body(+n, 200000)}-->`); }
  if (what === 'module') { r.setHeader('content-type', 'text/javascript'); return r.end(`export default ${n}; /*${body(+n, 2e6)}*/`); }
  if (what === 'checked') { r.setHeader('etag', '"1"'); if (q.headers['if-none-match']) return r.writeHead(304).end(); }
  if (what === 'fresh') r.setHeader('cache-control', 'max-age=600');
  if (what === 'vary-cache') {
    r.setHeader('vary', 'X-V');
    r.setHeader('content-type', 'text/plain');
    if (q.headers['x-v'] === 'A') {
      r.setHeader('cache-control', 'no-cache');
      return r.end('A'.repeat(1024 * 1024));
    }
    r.setHeader('cache-control', 'max-age=3600');
    return r.end(`FRESH-B-${hits.get(q.url)}`);
  }
  r.setHeader('content-type', 'text/plain');
  r.end(body(+n || 0, +url.searchParams.get('size') || 1000));
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;
const asked = path => hits.get(path) ?? 0;

const host = !real && spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
const exited = host && once(host, 'exit');
let browser;
try {
  if (real) browser = await chromium.launch({executablePath: process.env.CHROMIUM});
  else browser = await chromium.connectOverCDP(/ws:\S+/.exec(String((await once(host.stdout, 'data'))[0]))[0]);
  const page = await browser.newPage();
  page.setDefaultTimeout(20000);
  const get = (path, cache = 'default') => page.evaluate(async ([path, cache]) => {
    try { return await (await fetch(path, {cache, mode: 'same-origin'})).text(); } catch { return null; }
  }, [path, cache]);

  await page.goto(origin + '/page/0');
  for (const what of ['plain', 'checked', 'fresh']) for (const n of [1, 2]) {
    const path = `/${what}/${n}`;
    assert.equal(await get(path, 'only-if-cached'), null, path + ' is unknown');
    await get(path);
    for (const mode of ['force-cache', 'only-if-cached']) assert.equal(await get(path, mode), body(n, 1000), `${path} with ${mode}`);
    assert.equal(asked(path), 1, `${path} was asked for once`);
    assert.equal(await get(path), body(n, 1000), path + ' again');
    assert.equal(asked(path), what === 'fresh' ? 1 : 2, path + ' is asked for again unless it is fresh');
  }
  console.log('ok   small answers are found again');

  // A crawl, whose last answer can be read by the client, and which can go back.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  let last;
  cdp.on('Network.responseReceived', e => { if (e.type === 'Document') last = e.requestId; });
  const crawl = async (from, to) => {
    for (let n = from; n < to; n++) { await page.goto(`${origin}/page/${n}`); }
    assert.equal(await page.textContent('p'), String(to - 1));
    assert((await cdp.send('Network.getResponseBody', {requestId: last})).body.includes(body(to - 1, 200000)), 'the body of the last page');
  };
  const weight = () => Number(/^Pss:\s+(\d+)/m.exec(readFileSync(`/proc/${host.pid}/smaps_rollup`, 'utf8'))[1]) / 1024;
  await crawl(1, 150);
  if (!real) {
    const before = weight();
    await crawl(150, 550);
    const grown = weight() - before;
    assert(grown < 60, `the browser process has ${grown.toFixed(0)} MiB more after 400 pages of 0.2 MB`);
    console.log(`ok   a crawl (${grown.toFixed(1)} MiB more)`);
  }
  await page.goBack();
  assert.equal(await page.textContent('p'), real ? '148' : '548');
  if (!real) for (const path of ['/fresh/1', '/checked/1']) {
    const before = asked(path);
    assert.equal(await get(path, 'only-if-cached'), body(1, 1000), path + ' from before the crawl');
    assert.equal(asked(path), before);
  }
  console.log('ok   other answers stay, and the page before is there');

  // Many large ones at once, that several ask for and that push each other out.
  const sums = await page.evaluate(async () => {
    const frames = await Promise.all([1, 2, 3].map(() => new Promise(done => {
      const f = document.createElement('iframe'); f.onload = () => done(f); f.src = '/plain/9'; document.body.append(f);
    })));
    const large = Array.from({length: 12}, (_, i) => i);
    const all = [window, ...frames.map(f => f.contentWindow)].flatMap(w => [
      ...large.map(async n => (await w.eval(`import('/module/${n}')`)).default === n),
      ...large.map(async n => { const t = await (await w.fetch('/plain/' + n + '?size=2000000')).text(); return t.length === 2000000 && t.startsWith(String(n)); }),
    ]);
    return (await Promise.all(all)).filter(ok => !ok).length;
  });
  assert.equal(sums, 0, 'answers that did not arrive whole');
  console.log('ok   large answers at once');

  // Evicting an unchecked Vary variant must leave a fresh sibling at the same URL cached.
  const varyRes = await page.evaluate(async () => {
    const a = await (await fetch('/vary-cache', {headers: {'X-V': 'A'}})).text();
    const b1 = await (await fetch('/vary-cache', {headers: {'X-V': 'B'}})).text();
    for (let i = 0; i < 9; i++) await (await fetch(`/plain/${100 + i}?size=1048576`)).text();
    const b2 = await (await fetch('/vary-cache', {headers: {'X-V': 'B'}})).text();
    return {aLen: a.length, b1, b2};
  });
  assert.equal(varyRes.aLen, 1024 * 1024);
  assert.equal(varyRes.b1, varyRes.b2, 'fresh Vary sibling survived unchecked eviction');
  assert.equal(asked('/vary-cache'), 2, 'fresh Vary sibling served from cache without refetch');
  console.log('ok   Vary fresh sibling survives unchecked eviction');
} finally {
  if (real) await browser?.close();
  else { host.kill(); await exited; }
}
process.exit();
