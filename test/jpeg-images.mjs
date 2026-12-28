// JPEG decoding must give the pixels that Chromium gives, whatever the kind of
// file, and must come through damaged files.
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
