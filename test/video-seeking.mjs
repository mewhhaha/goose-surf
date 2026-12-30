// Seeks in paused films: the picture is the one a film that was never sought
// before shows, whatever came first, and paused films leave decoders to others.
// Also films with many pictures. The WebM files are made here, of VP8 pictures.
// KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const { chromium } = createRequire(resolve(process.env.KITESURF_TEST_DEPS || join(root, 'examples'), 'package.json'))('playwright-core');

const number = (n, size) => { const b = Buffer.alloc(size); b.writeUIntBE(n, 0, size); return b; };
const part = (id, ...body) => {
  const b = Buffer.concat(body.map(x => typeof x === 'string' ? Buffer.from(x) : x)), size = Buffer.alloc(8);
  size.writeBigUInt64BE(1n << 56n | BigInt(b.length));
  return Buffer.concat([Buffer.from(id.toString(16).padStart(id.toString(16).length + 1 & ~1, '0'), 'hex'), size, b]);
};
// packets: [bytes, whether it is a key picture]; `ms` apart, `many` in a cluster
const webm = (packets, w, h, ms, many = 25) => {
  const clusters = [];
  for (let i = 0; i < packets.length; i += many)
    clusters.push(part(0x1f43b675, part(0xe7, number(i * ms, 4)), ...packets.slice(i, i + many).map(([bytes, key], j) => part(0xa3, Buffer.from([0x81]), number(j * ms, 2), Buffer.from([key ? 128 : 0]), bytes))));
  const length = Buffer.alloc(8); length.writeDoubleBE(packets.length * ms);
  return Buffer.concat([part(0x1a45dfa3, part(0x4282, 'webm')), part(0x18538067, part(0x1549a966, part(0x2ad7b1, number(1000000, 3)), part(0x4489, length)),
    part(0x1654ae6b, part(0xae, part(0xd7, number(1, 1)), part(0x83, number(1, 1)), part(0x86, 'V_VP8'), part(0xe0, part(0xb0, number(w, 2)), part(0xba, number(h, 2))))), ...clusters)]);
};

const files = {}, server = createServer((request, reply) => {
  const file = files[request.url];
  reply.writeHead(200, { 'content-type': file ? 'video/webm' : 'text/html' }).end(file || '<!doctype html><body>');
}).listen(0, '127.0.0.1');
await once(server, 'listening');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'], { cwd: root, stdio: ['ignore', 'pipe', 'inherit'] });
try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  page.setDefaultTimeout(20000);
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  // 90 pictures, a key one every 30, of ffmpeg's moving test picture.
  const ivf = readFileSync(new URL('fixtures/film-vp8.ivf', import.meta.url)), film = [];
  for (let at = 32; at < ivf.length;) { const size = ivf.readUInt32LE(at), bytes = ivf.subarray(at + 12, at += 12 + size); film.push([bytes, !(bytes[0] & 1)]); }
  assert.deepEqual(film.flatMap(([, key], i) => key ? [i] : []), [0, 30, 60]);
  files['/film.webm'] = webm(film, 64, 48, 40);
  await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 48;
    const c = canvas.getContext('2d', { willReadFrequently: true });
    globalThis.open = async (src = '/film.webm') => { const v = document.createElement('video'); v.muted = true; document.body.append(v); await new Promise((yes, no) => { v.onloadeddata = yes; v.onerror = () => no(Error(v.error.message)); v.src = src; }); return v; };
    globalThis.look = v => { c.drawImage(v, 0, 0); let h = 7; for (const x of c.getImageData(0, 0, 64, 48).data) h = Math.imul(h ^ x, 16777619) ^ h >>> 11; return h; };
    globalThis.seek = (v, i) => new Promise(y => { v.onseeked = () => y(look(v)); v.currentTime = i * .04 + .02; });
  });
  // What each picture looks like in a film that goes straight to it.
  const right = await page.evaluate(async () => { const l = []; for (let i = 0; i < 90; i++) { const v = await open(); l.push(await seek(v, i)); v.remove(); } return l; });
  assert.equal(new Set(right).size, 90);
  const check = async (name, body) => assert.deepEqual(await page.evaluate(`(async right=>{const wrong=[];${body};return wrong})(${JSON.stringify(right)})`), [], name);
  const order = 'const near=(s=>()=>s=s*48271%2147483647)(11);';
  await check('forwards', 'const v=await open();for(let i=0;i<90;i++)if(await seek(v,i)!==right[i])wrong.push(i);v.remove()');
  await check('backwards', 'const v=await open();for(let i=89;i>=0;i--)if(await seek(v,i)!==right[i])wrong.push(i);v.remove()');
  await check('anywhere', order + 'const v=await open();for(let k=0;k<150;k++){const i=near()%90;if(await seek(v,i)!==right[i])wrong.push(i)}v.remove()');
  await check('two films by turns', order + 'const a=await open(),b=await open();for(let k=0;k<60;k++)for(const v of [a,b]){const i=near()%90;if(await seek(v,i)!==right[i])wrong.push(i)}a.remove();b.remove()');
  await check('seeks that overtake each other', 'const v=await open();for(let i=0;i<80;i+=9){v.currentTime=i*.04;v.currentTime=(i+30)%90*.04;if(await seek(v,i+5)!==right[i+5])wrong.push(i)}v.remove()');
  await check('after another file', "const v=await open();await seek(v,40);await new Promise(y=>{v.onloadeddata=y;v.src='/film.webm'});for(const i of [41,42,10,70])if(await seek(v,i)!==right[i])wrong.push(i);v.remove()");
  await check('played in between', "const v=await open(),w=await open();await seek(v,20);await v.play();await seek(w,50);await new Promise(y=>setTimeout(y,200));v.pause();for(const i of [31,32,5,80])if(await seek(v,i)!==right[i]||await seek(w,i)!==right[i])wrong.push(i);v.remove();w.remove()");
  // A decoder of the page's own goes on where it was, however many films are sought meanwhile.
  assert.equal(await page.evaluate(async packets => {
    let seen = 0, wrong = '';
    const decoder = new VideoDecoder({ output(f) { seen++; f.close(); }, error(e) { wrong = String(e); } });
    decoder.configure({ codec: 'vp8', codedWidth: 64, codedHeight: 48 });
    const feed = (from, to) => { for (let i = from; i < to; i++) decoder.decode(new EncodedVideoChunk({ type: packets[i][1] ? 'key' : 'delta', timestamp: i * 40000, data: Uint8Array.from(packets[i][0]) })); };
    feed(0, 10);
    await new Promise(y => setTimeout(y, 100));
    const films = [];
    for (let i = 0; i < 12; i++) { const v = await open(); films.push(v); await seek(v, 10 + i); }
    feed(10, 25);
    await decoder.flush().catch(e => { wrong ||= String(e); });
    for (const v of films) v.remove();
    return wrong || seen;
  }, film.map(([bytes, key]) => [[...bytes], key])), 25, 'a decoder beside twelve paused films');
  console.log('ok video seeking', native ? 'native' : 'node');
} finally { host.kill(); server.close(); }
process.exit();
