// JPEG decoding must give the pixels that Chromium gives, whatever the kind of
// file, and must come through damaged files. JPEG encoding must keep to the size
// and the error that a plain transform gives, at every quality.
// The pictures in fixtures/jpeg-images.json are generated. Each comes with the
// size and an FNV-1a hash of the RGBA pixels that Chromium draws.
// KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const pictures = JSON.parse(readFileSync(new URL('fixtures/jpeg-images.json', import.meta.url)));
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');

// These run in the page.
const helpers = () => {
  globalThis.pixels = async source => {
    const image = new Image();
    image.src = source;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    return context.getImageData(0, 0, canvas.width, canvas.height);
  };
  // Waves, noise, a flat part, a grey part and hard edges.
  globalThis.drawing = (width, height) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d'), image = context.createImageData(width, height);
    for (let y = 0, seed = 1; y < height; y++) for (let x = 0; x < width; x++) {
      seed = Math.imul(seed, 1103515245) + 12345 >>> 0;
      const noise = seed >>> 24, wave = (x * 5 + y * 3) & 255, part = (x >> 5) + (y >> 5) * 3;
      const colour = part === 0 ? [wave, 255 - wave, (x * y) & 255] : part === 1 ? [noise, seed >>> 16 & 255, wave]
        : part === 2 ? [40, 90, 200] : part === 3 ? [noise, noise, noise] : (x + y) & 4 ? [255, 0, 0] : [255, 255, 255];
      image.data.set([...colour, 255], (y * width + x) * 4);
    }
    context.putImageData(image, 0, 0);
    return canvas;
  };
  // The squared error of a file, summed over the pixels.
  globalThis.error = async (canvas, source) => {
    const a = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data, b = (await pixels(source)).data;
    if (a.length !== b.length) throw Error('another size');
    let sum = 0;
    for (let i = 0; i < a.length; i++) sum += (a[i] - b[i]) ** 2;
    return sum;
  };
};
const checks = {
  async 'the pixels of Chromium'(page) {
    const found = await page.evaluate(async files => {
      const found = [];
      for (const file of files) {
        const {width, height, data} = await pixels('data:image/jpeg;base64,' + file);
        let hash = 2166136261;
        for (const v of data) hash = Math.imul(hash ^ v, 16777619) >>> 0;
        found.push({size: width + 'x' + height, pixels: hash});
      }
      return found;
    }, pictures.map(p => p.file));
    assert.deepEqual(found.map((f, i) => ({name: pictures[i].name, ...f})),
      pictures.map(({name, size, pixels}) => ({name, size, pixels})));
  },
  // A cut file shows what came before the cut.
  async 'cut files'(page) {
    const names = ['444', '420', 'restart', 'grey'];
    const wrong = await page.evaluate(async files => {
      const wrong = [];
      for (const [name, file] of files) {
        const bytes = atob(file), whole = await pixels('data:image/jpeg;base64,' + file);
        const cut = await pixels('data:image/jpeg;base64,' + btoa(bytes.slice(0, -Math.floor(bytes.length / 8))));
        // Eight rows are certainly before the cut. The last of them may be mixed with the next.
        const end = whole.width * 7 * 4;
        if (cut.width !== whole.width || cut.height !== whole.height) wrong.push(name + ' has another size');
        else if (cut.data.subarray(0, end).some((v, i) => v !== whole.data[i])) wrong.push(name + ' has other pixels');
      }
      return wrong;
    }, pictures.filter(p => names.includes(p.name)).map(p => [p.name, p.file]));
    assert.deepEqual(wrong, []);
  },
  // The restart interval is a two-byte field. Neither partial length
  // should prevent a subsequent complete picture from decoding.
  async 'truncated restart interval'(page) {
    const size = await page.evaluate(async file => {
      const bytes = atob(file), marker = bytes.indexOf('\xff\xdd');
      if (marker < 0) throw Error('missing restart interval');
      for (const n of [0, 1]) {
        const partial = bytes.slice(0, marker + 4 + n);
        await pixels('data:image/jpeg;base64,' + btoa(partial)).catch(() => {});
      }
      const image = await pixels('data:image/jpeg;base64,' + file);
      return [image.width, image.height];
    }, pictures.find(p => p.name === 'restart').file);
    assert.deepEqual(size, [37, 29]);
  },
  // Any answer will do for these, as long as the page survives.
  async 'damaged files'(page) {
    const tried = await page.evaluate(async files => {
      let seed = 1, tried = 0;
      const random = n => (seed = Math.imul(seed, 1103515245) + 12345 >>> 0, (seed >>> 8) % n);
      for (const file of files) for (let round = 0; round < 12; round++) {
        let bytes = atob(file);
        if (round % 3 === 0) bytes = bytes.slice(0, random(bytes.length));
        else for (let i = 0; i <= round; i++) {
          // Every other round damages the tables in the first part. The size stays.
          const at = 2 + random(round % 2 ? Math.min(600, bytes.length - 2) : bytes.length - 2);
          const frame = Math.max(bytes.indexOf('\xff\xc0'), bytes.indexOf('\xff\xc2'));
          if (at >= frame && at < frame + 9) continue;
          bytes = bytes.slice(0, at) + String.fromCharCode([0, 255, random(256)][random(3)]) + bytes.slice(at + 1);
        }
        await pixels('data:image/jpeg;base64,' + btoa(bytes)).catch(() => {});
        tried++;
      }
      return tried;
    }, pictures.map(p => p.file));
    assert.equal(tried, pictures.length * 12);
  },
  // Bytes and squared error of the drawing at quality 0, 10, ... 100.
  async 'size and error of written files'(page) {
    const before = [
      [1062, 34512322], [1348, 22482211], [1786, 17791781], [2152, 12751429], [2524, 8666243], [2792, 6549319],
      [3154, 4451269], [3565, 2738038], [4175, 1357134], [5418, 365241], [11439, 4200],
    ];
    const found = await page.evaluate(async () => {
      const canvas = drawing(75, 53), found = [];
      for (let quality = 0; quality <= 100; quality += 10) {
        const url = canvas.toDataURL('image/jpeg', quality / 100);
        found.push([atob(url.split(',')[1]).length, await error(canvas, url)]);
      }
      return found;
    });
    found.forEach(([size, error], i) => {
      assert.ok(size <= before[i][0] * 1.005, `quality ${i * 10}: ${size} bytes, ${before[i][0]} before`);
      assert.ok(error <= before[i][1] * 1.005, `quality ${i * 10}: error ${error}, ${before[i][1]} before`);
    });
  },
  // The edges of a picture repeat into its last blocks.
  async 'small sizes'(page) {
    const errors = await page.evaluate(async () => {
      const errors = [];
      for (const [width, height] of [[1, 1], [1, 9], [7, 3], [8, 8], [9, 17], [16, 15], [70, 2]]) {
        const canvas = drawing(width, height);
        errors.push(await error(canvas, canvas.toDataURL('image/jpeg', 1)) / (width * height * 3));
      }
      return errors;
    });
    assert.ok(errors.every(e => e < 1.5), 'mean squared errors ' + errors);
  },
  async 'canvas and screenshot at every quality'(page) {
    const urls = await page.evaluate(async () => {
      const canvas = drawing(75, 53), urls = [];
      document.body.style.margin = 0;
      canvas.style.display = 'block';
      document.body.append(canvas);
      for (let quality = 0; quality <= 100; quality++) {
        const url = canvas.toDataURL('image/jpeg', quality / 100);
        const blob = await new Promise(done => canvas.toBlob(done, 'image/jpeg', quality / 100));
        const bytes = new Uint8Array(await blob.arrayBuffer());
        if (btoa(String.fromCharCode(...bytes)) !== url.split(',')[1]) throw Error('toBlob differs at quality ' + quality);
        urls.push(url);
      }
      return urls;
    });
    for (let quality = 0; quality <= 100; quality++) {
      const shot = await page.screenshot({type: 'jpeg', quality, clip: {x: 0, y: 0, width: 75, height: 53}});
      assert.equal(shot.toString('base64'), urls[quality].split(',')[1], 'screenshot at quality ' + quality);
    }
  },
};
try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  await page.setContent('<!doctype html><body>');
  await page.evaluate(helpers);
  for (const [name, check] of Object.entries(checks)) {
    await Promise.race([check(page), delay(20000, null, {ref: false}).then(() => { throw Error(name + ': no answer'); })]);
    console.log('ok ' + name);
  }
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
