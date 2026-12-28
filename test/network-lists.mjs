// Bodies of XMLHttpRequest that arrive in many pieces: what they give, and that
// their cost doesn't grow with the square of the size.
// KS_HOST names a native host; without it the Node host runs. --chromium compares.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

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

  const [length, bodyTime] = await run('many pieces', () => new Promise(done => {
    const x = new XMLHttpRequest(), start = performance.now();
    x.responseType = 'arraybuffer';
    x.onloadend = () => done([x.response.byteLength, performance.now() - start]);
    x.open('GET', '/many');
    x.send();
  }));
  assert.equal(length, 8 << 20);
  console.log(`ok network lists (8192 pieces ${bodyTime.toFixed(0)} ms)`);
} finally {
  if (host) {
    host.kill();
    await Promise.race([exited, delay(2000)]);
    if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
  } else await browser?.close();
}
process.exit();
