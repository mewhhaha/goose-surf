// PNG data is unpacked with tables, several bits at a time, and near its end or
// where it is damaged bit by bit. Both have to give what zlib gives.
// KS_HOST names a native host; without it the Node host runs. HASH=1 only prints
// what damaged files look like, to compare two builds.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {constants, crc32, createDeflate, deflateSync} from 'node:zlib';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const chunk = (type, data) => {
  const out = Buffer.alloc(data.length + 12);
  out.writeUInt32BE(data.length); out.write(type, 4, 'latin1'); data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, data.length + 8)), data.length + 8);
  return out;
};
// A grey picture whose data comes in chunks of `size` bytes.
const png = (width, height, packed, size) => {
  const head = Buffer.alloc(13), parts = [];
  head.writeUInt32BE(width); head.writeUInt32BE(height, 4); head[8] = 8;
  for (let at = 0; at < packed.length; at += size) parts.push(chunk('IDAT', packed.subarray(at, at + size)));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), ...parts, chunk('IEND', Buffer.alloc(0))]);
};
let seed = 11;
const any = (from, to) => { seed = Math.imul(seed, 1103515245) + 12345 & 0x7fffffff; return from + Math.floor((seed >>> 8) / 0x800000 * (to - from + 1)); };
const pick = list => list[any(0, list.length - 1)];
const width = 255;
// Rows without a filter, of noise, few values, long repeats, and rare values that
// get long codes.
const picture = height => {
  const raw = Buffer.alloc((width + 1) * height), kind = any(0, 4);
  let at = 0;
  while (at < raw.length) {
    const n = any(1, 700), what = kind === 4 ? any(0, 3) : kind, back = any(1, 3) === 1 ? any(1, 9) : any(1, 33000), value = any(0, 255);
    for (let i = 0; i < n && at < raw.length; i++, at++) raw[at] = what === 0 ? any(0, 255) : what === 1 ? value : what === 2 ? (at >= back ? raw[at - back] : value) : Math.min(255, -20 * Math.log2((any(1, 8000000)) / 8000001) | 0);
  }
  for (let y = 0; y < height; y++) raw[y * (width + 1)] = 0;
  return raw;
};
const {Z_DEFAULT_STRATEGY, Z_FILTERED, Z_HUFFMAN_ONLY, Z_RLE, Z_FIXED} = constants;
const pack = raw => deflateSync(raw, {level: pick([0, 1, 6, 9]), memLevel: any(1, 9), strategy: pick([Z_DEFAULT_STRATEGY, Z_FILTERED, Z_HUFFMAN_ONLY, Z_RLE, Z_FIXED])});
// Blocks of every kind in one stream, with flushes between them.
async function mixed(raw) {
  const z = createDeflate({memLevel: any(1, 9)}), parts = [];
  z.on('data', part => parts.push(part));
  for (let at = 0; at < raw.length;) {
    const n = any(1, 9000);
    z.write(raw.subarray(at, at + n)); at += n;
    await new Promise(done => z.flush(pick([constants.Z_SYNC_FLUSH, constants.Z_FULL_FLUSH, constants.Z_PARTIAL_FLUSH]), done));
    await new Promise(done => z.params(pick([0, 1, 9]), pick([Z_DEFAULT_STRATEGY, Z_HUFFMAN_ONLY, Z_FIXED]), done));
  }
  z.end(); await once(z, 'end');
  return Buffer.concat(parts);
}

const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');
let failed = 0;
try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  // The red of each pixel, or none for a file that is no picture.
  const show = async files => (await page.evaluate(async files => {
    const out = [];
    for (const file of files) {
      const image = new Image();
      image.src = 'data:image/png;base64,' + file;
      if (!await image.decode().then(() => true, () => false)) { out.push(null); continue; }
      const c = document.createElement('canvas'), x = c.getContext('2d');
      c.width = image.width; c.height = image.height; x.drawImage(image, 0, 0);
      const data = x.getImageData(0, 0, c.width, c.height).data;
      let text = '';
      for (let i = 0; i < data.length; i += 4) text += String.fromCharCode(data[i + 3] ? data[i] : 0);
      out.push(btoa(text));
    }
    return out;
  }, files.map(file => file.toString('base64')))).map(text => text === null ? null : Buffer.from(text, 'base64'));
  const wanted = raw => { const out = []; for (let at = 0; at < raw.length; at += width + 1) out.push(raw.subarray(at + 1, at + width + 1)); return Buffer.concat(out); };
  const check = async (name, work) => { try { await work(); console.log('ok png', name); } catch (e) { failed++; console.log('not ok png', name, e.message.slice(0, 300)); } };
  const heights = () => pick([1, 3, 20, 150, 400]);

  if (process.env.HASH) {
    for (let round = 0; round < 400; round++) {
      const height = heights(), packed = Buffer.from(pack(picture(height)));
      for (let n = any(1, 3); n--;) packed[any(2, packed.length - 1)] ^= 1 << any(0, 7);
      const [got] = await show([png(width, height, packed, 1e9)]);
      console.log(round, got && crc32(got));
    }
  } else {
    await check('whole', async () => {
      for (let round = 0; round < 60; round++) {
        const height = heights(), raw = picture(height), packed = round % 3 ? pack(raw) : await mixed(raw);
        const [got] = await show([png(width, height, packed, pick([1e9, 8192, 100]))]);
        assert.ok(got?.equals(wanted(raw)), `round ${round}, ${height} rows`);
      }
    });
    // A file that ends too early shows the rows that it has.
    await check('cut off', async () => {
      for (let round = 0; round < 40; round++) {
        const height = pick([150, 400]), raw = picture(height), file = png(width, height, pack(raw), 1e9);
        const [got] = await show([file.subarray(0, any(file.length >> 1, file.length - 17))]);
        const all = wanted(raw);
        let same = 0;
        while (same < all.length && got[same] === all[same]) same++;
        assert.ok(got.subarray(Math.ceil(same / width) * width).every(v => v === 0), `round ${round}: right up to row ${same / width | 0}, then something else`);
      }
    });
  }
} finally {
  host.kill();
  await Promise.race([exited, new Promise(done => setTimeout(done, 2000))]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit(failed ? 1 : 0);
