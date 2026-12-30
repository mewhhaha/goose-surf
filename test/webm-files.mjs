// WebM files as `video` opens them: films of many pictures, unusual ones, and
// damaged ones, which it refuses as the script's own reader does. The engine
// reads the plain blocks. KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { block, file, id, part, pictures, time, UNKNOWN, webm } from './make-webm.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const { chromium } = createRequire(resolve(process.env.KITESURF_TEST_DEPS || join(root, 'examples'), 'package.json'))('playwright-core');

const film = pictures();
const again = many => Array.from({ length: many }, (_, i) => film[i % 90]);
const simple = i => part(0xa3, block(i * 40, film[i][1] ? 128 : 0, film[i][0]));
const plain = (from, to) => Array.from({ length: to - from }, (_, i) => simple(from + i));
const cluster = (...body) => part(0x1f43b675, ...body);
const open = (name, ...body) => Buffer.concat([id(name), UNKNOWN, ...body]);
const LENGTH = { length: 3600 }, SOUND = Buffer.alloc(3);
// name: [file, seconds or 0 for one that is refused, picture to look at]
const cases = {
  // Over 20 minutes; and with sound, more elements than pictures.
  'forty thousand pictures': [webm(again(40000), 64, 48, 40), 1600, 39985],
  'a cluster for each picture': [webm(again(30000), 64, 48, 40, 1), 1200, 29975],
  'pictures and sound': [webm(again(38000), 64, 48, 40, 25, ms => [0, 10, 20].map(t => part(0xa3, block(ms + t, 128, SOUND, 2)))), 1520, 37990],
  'plain': [file([cluster(time(0), ...plain(0, 90))], LENGTH), 3.6, 44],
  'no length': [file([cluster(time(0), ...plain(0, 90))]), 3.56, 44],
  'no length, sound last': [file([cluster(time(0), ...plain(0, 90), part(0xa3, block(3900, 128, SOUND, 2)))]), 3.9, 44],
  'open clusters': [file([open(0x1f43b675, time(0), ...plain(0, 90))], LENGTH), 3.6, 44],
  'open clusters, no length': [file([open(0x1f43b675, time(0), ...plain(0, 90))]), 3.56, 44],
  'time after blocks': [file([cluster(...plain(0, 90), time(0))], LENGTH), 3.6, 44],
  'time between blocks': [file([cluster(...plain(0, 30), time(0), ...plain(30, 90))]), 3.56, 44],
  'a second time is ignored': [file([cluster(time(0), ...plain(0, 30), time(9999), ...plain(30, 90))], LENGTH), 3.6, 44],
  'unknown elements between': [file([cluster(time(0), ...plain(0, 90).flatMap(b => [part(0xec, SOUND), b]))], LENGTH), 3.6, 44],
  'groups between': [file([cluster(time(0), ...film.map(([bytes, key], i) => i % 7 ? simple(i) : part(0xa0, ...key ? [] : [part(0xfb, SOUND)], part(0xa1, block(i * 40, 0, bytes)))))], LENGTH), 3.6, 44],
  'groups, no length': [file([cluster(time(0), ...film.map(([bytes, key], i) => part(0xa0, ...key ? [] : [part(0xfb, SOUND)], part(0xa1, block(i * 40, 0, bytes)))))]), 3.56, 44],
  'blocks before their cluster': [file([cluster(time(2000), ...film.map(([bytes, key], i) => part(0xa3, block(i * 40 - 2000, key ? 128 : 0, bytes))))], LENGTH), 3.6, 44],
  'laced': [file([cluster(time(0), ...plain(0, 5), part(0xa3, block(200, 2, film[5][0])))], LENGTH), 0],
  'laced sound': [file([cluster(time(0), ...plain(0, 90), part(0xa3, block(200, 6, SOUND, 2)))], LENGTH), 3.6, 44],
  'first picture needs another': [file([cluster(time(0), ...plain(1, 90))], LENGTH), 0],
  'a picture before the start': [file([cluster(time(0), simple(0), part(0xa3, block(-1, 0, film[1][0])))], LENGTH), 0],
  'a picture after the end': [file([cluster(time(0), simple(0), part(0xa3, block(3601, 0, film[1][0])))], LENGTH), 0],
  'an empty picture': [file([cluster(time(0), simple(0), part(0xa3, block(40, 0, Buffer.alloc(0))))], LENGTH), 0],
  'a block without a time': [file([cluster(...plain(0, 9))], LENGTH), 0],
  'a time too large': [file([cluster(part(0xe7, Buffer.alloc(8, 255)), ...plain(0, 9))], LENGTH), 0],
  'a time too long': [file([cluster(part(0xe7, Buffer.alloc(9)), ...plain(0, 9))], LENGTH), 0],
  'no pictures': [file([cluster(time(0), part(0xa3, block(0, 128, SOUND, 2)))], LENGTH), 0],
  'a block that ends early': [file([cluster(time(0), ...plain(0, 9), part(0xa3, Buffer.from([0x81, 0])))], LENGTH), 0],
  'a block of open length': [file([cluster(time(0), ...plain(0, 9), open(0xa3, film[9][0]))], LENGTH), 0],
};
// Damaged files: some bytes of the clusters are others, outside the first picture.
const source = readFileSync(new URL('../src/web/3-m-video.js', import.meta.url), 'utf8');
const { videoWebM } = new Function('$', 'K', source + '\nreturn { videoWebM };')({ symbol: Symbol, videoCodec: () => 2 }, {});
let seed = 5;
const below = n => (seed = seed * 48271 % 2147483647) % n;
const whole = [undefined, 3600].flatMap(length => [cluster, (...body) => open(0x1f43b675, ...body)].map(wrap =>
  file([0, 1, 2].map(k => wrap(time(k * 1200), ...Array.from({ length: 30 }, (_, i) => part(0xa3, block(i * 40, i ? 0 : 128, i ? Buffer.alloc(3, i) : film[0][0]))))), { length })));
let refused = 0, opened = 0;
for (let k = 0; k < 300; k++) {
  const bytes = Buffer.from(whole[k % 4]), first = bytes.indexOf(film[0][0]);
  for (let i = below(3); i >= 0; i--) {
    // Often one of the bytes that say what a block is.
    let at = first + film[0][0].length + below(bytes.length - first - film[0][0].length);
    if (below(3)) { at = bytes.indexOf(0xa3, at); if (at < 0) continue; at += below(13); }
    if (at < bytes.length) bytes[at] = below(3) ? below(256) : [0, 1, 2, 128, 129, 255][below(6)];
  }
  let seconds = 0;
  try { const movie = videoWebM(new Uint8Array(bytes)); seconds = movie.duration; opened++; } catch (e) { assert(e instanceof TypeError, String(e)); refused++; }
  cases[`damaged ${k}`] = [bytes, seconds];
}
assert(refused > 50 && opened > 50, `${refused} refused, ${opened} opened`);

const names = Object.keys(cases), server = createServer((request, reply) => {
  const film = cases[names[Number(request.url.slice(2))]];
  reply.writeHead(200, { 'content-type': film ? 'video/webm' : 'text/html' }).end(film ? film[0] : '<!doctype html><body>');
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
  await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 64; canvas.height = 48;
    const c = canvas.getContext('2d', { willReadFrequently: true });
    // How long it is, and what one of its pictures looks like.
    globalThis.show = async (k, i) => {
      const v = document.createElement('video'); v.muted = true;
      if (await new Promise(y => { v.onloadeddata = () => y(false); v.onerror = () => y(true); v.src = '/f' + k; })) return [0];
      if (i === undefined) return [v.duration];
      await new Promise(y => { v.onseeked = y; v.currentTime = i * .04 + .02; });
      c.drawImage(v, 0, 0);
      let h = 7; for (const x of c.getImageData(0, 0, 64, 48).data) h = Math.imul(h ^ x, 16777619) ^ h >>> 11;
      return [v.duration, h];
    };
  });
  const looks = {};
  for (const i of [44, 39985 % 90, 29975 % 90, 37990 % 90]) looks[i] = (await page.evaluate(`show(${names.indexOf('plain')}, ${i})`))[1];
  assert.equal(new Set(Object.values(looks)).size, 4);
  for (const [k, name] of names.entries()) {
    const [, seconds, i] = cases[name];
    assert.deepEqual(await page.evaluate(`show(${k}, ${i})`), seconds && i !== undefined ? [seconds, looks[i % 90]] : [seconds], name);
  }
  console.log('ok webm files', native ? 'native' : 'node', `${refused} damaged ones refused, ${opened} opened`);
} finally { host.kill(); server.close(); }
process.exit();
