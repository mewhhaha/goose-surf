// Bodies of XMLHttpRequest that arrive in many pieces, walks through Headers and
// Cache Storage with many entries: what they give, and that their cost doesn't grow
// with the square of the size or worse.
// KS_HOST names a native host; without it the Node host runs. --chromium compares.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {CacheStore} from '../host/cache-store.mjs';

// ---------------------------------------------------------- the store by itself
{
  const store = new CacheStore();
  let reads = 0;
  const ask = (op, args) => store.ask(1, 'http://h', 'http://h', {op, ...args});
  const cacheId = ask('open', {name:'c'}).value;
  const request = (path, headers = []) => ({get url() { reads++; return 'http://h' + path; }, method:'GET', headers});
  for (let i = 0; i < 1000; i++) ask('put', {cacheId, entries:[{request:request('/' + i), response:{i, body:null}, vary:[]}]});
  const few = (op, query, options) => {
    reads = 0;
    const {value} = ask(op, {cacheId, query, options});
    assert(reads < 20, `${op} looked at ${reads} addresses`);
    return value;
  };
  assert.equal(few('match', request('/900#part')).i, 900);
  assert.equal(few('match', request('/none')), undefined);
  assert.equal(few('find', request('/901')).i, 901);
  assert.equal(few('keys', request('/902')).length, 1);
  assert.equal(few('delete', request('/900')), true);
  assert.equal(few('delete', request('/900')), false);
  reads = 0;
  ask('put', {cacheId, entries:[{request:request('/0'), response:{i:'new', body:null}, vary:[]}]});
  assert(reads < 20, `put looked at ${reads} addresses`);
  const left = ask('all', {cacheId}).value.map(r => r.i);
  assert.deepEqual([left.length, left[0], left[899], left.at(-1)], [999, 1, 901, 'new']);
}

// ------------------------------------------------------------------- in a page
const server = createServer(async (req, res) => {
  const {pathname, searchParams} = new URL(req.url, 'http://x');
  res.setHeader('Cache-Control', 'no-store');
  if (pathname === '/') return res.setHeader('Content-Type', 'text/html').end('<!doctype html>');
  if (pathname === '/many') {
    // 8 MB in pieces of 1 KB.
    const piece = Buffer.alloc(1024, 'x');
    res.setHeader('Content-Type', 'text/plain');
    for (let i = 0; i < 8192 && !res.destroyed; i++) {
      res.write(piece);
      await new Promise(setImmediate);
    }
    return res.end();
  }
  // Pieces that end in the middle of characters.
  const type = searchParams.get('type');
  if (type) res.setHeader('Content-Type', type);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const body = Buffer.from(searchParams.get('text'), searchParams.get('as') ?? 'utf8'), size = 3;
  res.setHeader('Content-Length', body.length);
  for (let at = 0; at < body.length; at += size) {
    if (searchParams.has('stop') && at > body.length / 2) return;
    res.write(body.subarray(at, at + size));
    await delay(4);
  }
  res.end();
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
let host, exited, browser;
try {
  if (process.argv.includes('--chromium')) browser = await chromium.launch({executablePath:process.env.CHROMIUM});
  else {
    host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'], {stdio:['ignore', 'pipe', 'inherit']});
    exited = once(host, 'exit');
    const [line] = await once(host.stdout, 'data');
    browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  }
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const run = (what, fn, arg) => Promise.race([page.evaluate(fn, arg), delay(20000, null, {ref:false}).then(() => { throw new Error(what + ' took too long'); })]);

  // Each response type, read only at the end or also at every event, on one object.
  const text = 'aé€😀漢 '.repeat(6), bytes = [...Buffer.from(text)];
  const bodies = await run('bodies', async text => {
    const one = new XMLHttpRequest(), out = [];
    const load = (query, type, {read = false, mime, timeout = 0, abort = false} = {}) => new Promise(done => {
      const x = mime ? new XMLHttpRequest() : one;
      const seen = [];
      let last = 0, counted = true;
      const look = () => { if (read) seen.push(x.responseText); };
      x.onreadystatechange = () => {
        if (x.readyState !== 3) return;
        look();
        if (abort && x.responseText.length > 5) {
          x.onloadend = null;
          x.abort();
          done([x.readyState, x.responseText]);
        }
      };
      x.onprogress = e => {
        look();
        if (e.loaded < last || e.loaded > e.total) counted = false;
        last = e.loaded;
      };
      x.onloadend = e => {
        const whole = type === '' || type === 'text' ? x.responseText : '';
        // What a cut character shows as is the browser's own affair.
        const grew = seen.every((s, i) => whole.startsWith(s.replace(/\ufffd+$/, '')) && s.length >= (seen[i - 1]?.length ?? 0) - 1);
        done([e.loaded, x.response, grew && (!read || seen.length > 2) && counted]);
      };
      x.open('GET', '/body?' + new URLSearchParams(query));
      x.responseType = type;
      x.timeout = timeout;
      if (mime) x.overrideMimeType(mime);
      x.send();
    });
    const plain = {text, type:'text/plain'};
    out.push(await load(plain, ''), await load(plain, '', {read:true}), await load(plain, 'text', {read:true}));
    const buffer = await load(plain, 'arraybuffer');
    out.push([buffer[0], [...new Uint8Array(buffer[1])], buffer[2]]);
    const blob = await load(plain, 'blob');
    out.push([blob[0], blob[1].type, await blob[1].text()]);
    out.push(await load({text:JSON.stringify({text}), type:'application/json'}, 'json'));
    const doc = await load({text:`<p>${text}</p>`, type:'text/html;charset=utf-8'}, 'document');
    out.push([doc[1].querySelector('p').textContent, doc[1].characterSet]);
    out.push(await load({...plain, as:'utf16le'}, 'text', {read:true, mime:'text/plain;charset=utf-16le'}));
    out.push(await load({text:'caf\xe9', as:'latin1', type:'text/plain;charset=windows-1252'}, ''));
    out.push(await load(plain, '', {abort:true}), await load({...plain, stop:1}, '', {timeout:400}), await load({text:'short', type:'text/plain'}, ''));
    return out;
  }, text);
  const n = bytes.length;
  assert.deepEqual(bodies, [
    [n, text, true], [n, text, true], [n, text, true], [n, bytes, true], [n, 'text/plain', text],
    [Buffer.byteLength(JSON.stringify({text})), {text}, true], [text, 'UTF-8'], [text.length * 2, text, true], [4, 'café', true],
    [0, ''], [0, '', true], [5, 'short', true],
  ]);

  // A walk through Headers sees what changes on the way.
  const walks = await run('headers', () => {
    const make = () => new Headers([['b', '1'], ['Set-Cookie', 'x=1'], ['a', '2'], ['set-cookie', 'y=2'], ['B', '3'], ['d', '4']]);
    const walk = change => { const h = make(), seen = []; for (const [k, v] of h) { seen.push(k + '=' + v); if (seen.length === 2) change(h); } return seen.join(); };
    const h = make(), first = [...h][0];
    first[1] = 'mine';
    const each = [];
    h.forEach((v, k) => { each.push(k + '=' + v); if (k === 'a') h.append('c', '5'); if (k === 'c') h.delete('d'); });
    const response = new Response(null, {headers:make()}), request = new Request('/', {mode:'no-cors', headers:{Accept:'x'}});
    const before = [...request.headers].join();
    request.headers.append('accept', 'y');
    request.headers.set('x-other', '1');
    return [walk(() => {}), walk(h => h.append('c', '5')), walk(h => h.append('a', '5')), walk(h => h.delete('b')), walk(h => h.set('d', '6')),
      walk(h => h.append('set-cookie', 'z=3')), walk(h => h.delete('set-cookie')), each.join(), [...h][0].join(), [...h.keys()].join(),
      [...response.headers.keys()].join(), before, [...request.headers].join()];
  });
  assert.deepEqual(walks, [
    'a=2,b=1, 3,d=4,set-cookie=x=1,set-cookie=y=2',
    'a=2,b=1, 3,c=5,d=4,set-cookie=x=1,set-cookie=y=2',
    'a=2,b=1, 3,d=4,set-cookie=x=1,set-cookie=y=2',
    'a=2,b=1, 3,set-cookie=x=1,set-cookie=y=2',
    'a=2,b=1, 3,d=6,set-cookie=x=1,set-cookie=y=2',
    'a=2,b=1, 3,d=4,set-cookie=x=1,set-cookie=y=2,set-cookie=z=3',
    'a=2,b=1, 3,d=4',
    'a=2,b=1, 3,c=5,set-cookie=x=1,set-cookie=y=2',
    'a,2', 'a,b,c,set-cookie,set-cookie', 'a,b,d', 'accept,x', 'accept,x, y',
  ]);

  // Entries keep their order, variants and options.
  const cached = await run('cache', async () => {
    const c = await caches.open('one'), other = await caches.open('two'), at = location.origin.length;
    const put = (url, body, headers = {}, vary) => c.put(new Request(url, {headers}), new Response(body, {headers:vary ? {Vary:vary} : {}}));
    const keys = async (...a) => (await c.keys(...a)).map(r => r.url.slice(at)).join();
    const all = async (...a) => (await Promise.all((await c.matchAll(...a)).map(r => r.text()))).join();
    const match = async (...a) => (await (await c.match(...a))?.text()) ?? null;
    await put('/a?1', '1');
    await put('/b#x', '2');
    await put('/a?2', '3');
    await other.put('/a?1', new Response('other'));
    const out = [await keys(), await all('/a', {ignoreSearch:true}), await match('/a'), await match('/a?2#y'), await match('/b'),
      await match(new Request('/b', {method:'HEAD'})), await match(new Request('/b', {method:'HEAD'}), {ignoreMethod:true})];
    await put('/a?1#again', '6');
    out.push(await keys(), await (await caches.match('/a?1')).text(), await c.delete('/a', {ignoreSearch:true}), await keys());
    await put('/a?1', '8');
    out.push(await all(), await (await other.match('/a?1')).text());
    const variants = [];
    await put('/v', '4', {'X-Key':'p'}, 'X-Key');
    await put('/v', '5', {'X-Key':'q'}, 'X-Key');
    variants.push(await match('/v'), await match('/v', {ignoreVary:true}), await match(new Request('/v', {headers:{'X-Key':'q'}})));
    await put('/v', '6', {'X-Key':'p'}, 'X-Key');
    variants.push(await all('/v', {ignoreVary:true}), await c.delete('/v'), await c.delete('/v', {ignoreVary:true}), await keys());
    return [out, variants];
  });
  assert.deepEqual(cached[0], ['/a?1,/b#x,/a?2', '1,3', null, '3', '2', null, '2',
    '/b#x,/a?2,/a?1#again', '6', true, '/b#x', '2,8', 'other']);
  // Chromium keeps one entry for each address, whatever Vary says.
  if (host) assert.deepEqual(cached[1], [null, '4', '5', '5,6', false, true, '/b#x,/a?1']);

  // Many of each. The limits leave room for a slow machine.
  const [names, headerTime] = await run('many headers', () => {
    const h = new Headers(Array.from({length:400}, (_, i) => ['x-' + i, 'v'])), start = performance.now();
    let n = 0;
    for (const [,] of h) n++;
    return [n, performance.now() - start];
  });
  assert.equal(names, 400);
  assert(headerTime < 2000, `a walk through 400 headers took ${headerTime} ms`);
  const [length, bodyTime] = await run('many pieces', () => new Promise(done => {
    const x = new XMLHttpRequest(), start = performance.now();
    x.responseType = 'arraybuffer';
    x.onloadend = () => done([x.response.byteLength, performance.now() - start]);
    x.open('GET', '/many');
    x.send();
  }));
  assert.equal(length, 8 << 20);
  console.log(`ok network lists (400 headers ${headerTime.toFixed(1)} ms, 8192 pieces ${bodyTime.toFixed(0)} ms)`);
} finally {
  if (host) {
    host.kill();
    await Promise.race([exited, delay(2000)]);
    if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
  } else await browser?.close();
}
process.exit();
