// Small files and styles from strangers. A picture that says an impossible size
// has no pixels of another one, and none of the others stops its page.
// KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {deflateSync, crc32} from 'node:zlib';

const chunk = (type, data) => {
  const b = Buffer.alloc(12 + data.length);
  b.writeUInt32BE(data.length); b.write(type, 4, 'latin1'); data.copy(b, 8);
  b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)), 8 + data.length);
  return b;
};
const png = (w, h, rows) => {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 6;
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
};
const woff = (tables, megabytes) => {
  const data = deflateSync(Buffer.alloc(megabytes << 20)), at = 44 + tables * 20, head = Buffer.alloc(at);
  head.writeUInt32BE(0x774f4646); head.writeUInt32BE(0x10000, 4); head.writeUInt16BE(tables, 12);
  for (let i = 0; i < tables; i++) for (const [k, v] of [0x61626364, at, data.length, megabytes << 20, 0].entries()) head.writeUInt32BE(v, 44 + i * 20 + k * 4);
  return Buffer.concat([head, data]).toString('base64');
};
const row = [0, ...Array(4).fill([11, 22, 33, 255]).flat()];
const theirs = png(4, 4, Buffer.from(Array(4).fill(row).flat()));
const odd = png(0xffffffff, 0xffffffff, Buffer.alloc(64));
const serve = (type, body) => createServer((_, res) => res.writeHead(200, {'Content-Type': type}).end(body)).listen(0, '127.0.0.1');
const other = serve('image/png', theirs), own = serve('text/html', '<!doctype html><body>');
await Promise.all([once(other, 'listening'), once(own, 'listening')]);

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');
try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  let page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${own.address().port}/`);
  const [direct, through] = await page.evaluate(async ([odd, theirs]) => {
    const load = src => new Promise(done => { const i = new Image(); i.onload = () => done(i); i.onerror = () => done(null); i.src = src; });
    const first = await load(odd), second = await load(theirs);
    const read = i => {
      const c = document.createElement('canvas'), g = c.getContext('2d');
      if (i) g.drawImage(i, 0, 0, 4, 1, 0, 0, 4, 1);
      try { return [...g.getImageData(0, 0, 4, 1).data].some(Boolean) ? 'pixels' : 'nothing'; } catch (e) { return e.name; }
    };
    return [read(second), read(first)];
  }, ['data:image/png;base64,' + odd.toString('base64'), `http://127.0.0.1:${other.address().port}/`]);
  assert.equal(direct, 'SecurityError');
  assert.equal(through, 'nothing');

  const box = style => `<div style="width:16px;height:16px;background:red;${style}">x</div>`;
  const nest = (open, n, inner, close = '}') => open.repeat(n) + inner + close.repeat(n);
  const survives = {
    'a font of 13 bytes': `<script>document.fonts.add(new FontFace('a', new Uint8Array([119,79,70,70,0,1,0,0,0,0,0,0,1]))); document.fonts.load('9px a').catch(() => {})</script>`,
    'a font whose tables are all the same bytes': `<script>document.fonts.add(new FontFace('a', Uint8Array.from(atob('${woff(400, 20)}'), c => c.charCodeAt(0)))); document.fonts.load('9px a').catch(() => {})</script>`,
    'lists nested in lists': `<style>${nest('p,b{', 30, 'color:red')}</style><p>x`,
    'deep :is()': `<style>${nest(':is(', 20000, 'p', ')')}{color:red}</style><p>x`,
    'deep :not()': `<style>${nest(':not(', 20000, 'p', ')')}{color:red}</style><p>x`,
    'a wide blur': box('filter:blur(2000px)'), 'an endless blur': box('filter:blur(1e18px)'),
    'a far shadow': box('filter:drop-shadow(9999px 0 red)'),
    'a long dashed side': box('width:1e18px;border:2px dashed'), 'a long dotted side': box('width:1e18px;border:5px dotted'),
    'a long round dotted side': box('width:1e18px;border:5px dotted;border-radius:9px'),
  };
  for (const [name, html] of Object.entries(survives)) {
    const test = async () => { await page.setContent('<!doctype html>' + html); await page.screenshot(); return page.evaluate(() => 1 + 1); };
    let timer;
    const late = new Promise((_, no) => { timer = setTimeout(no, 8000, new Error('took too long')); });
    const got = await Promise.race([test(), late]).catch(e => String(e.message).split('\n')[0]);
    clearTimeout(timer);
    assert.equal(got, 2, name + ': ' + got);
  }
  // What people do write still works.
  await page.setContent(`<!doctype html><style>div,p{b,i{&.a,.b &{color:rgb(1,2,3)}}} ${nest(':is(', 100, 'u', ')')}{color:rgb(4,5,6)}</style><p><b class=a>x</b><u>y</u>`);
  assert.deepEqual(await page.evaluate(() => ['b', 'u'].map(s => getComputedStyle(document.querySelector(s)).color)), ['rgb(1, 2, 3)', 'rgb(4, 5, 6)']);
  await browser.close();
  console.log('hostile files: ok');
} finally { host.kill(); other.close(); own.close(); await exited; }
