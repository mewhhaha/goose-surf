// A transparent picture of a page that has an opaque background is the page as
// it always looks, painted once. Everything else keeps what shows through.
// KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {inflateSync} from 'node:zlib';

const {chromium} = createRequire(process.env.KITESURF_TEST_DEPS ? process.env.KITESURF_TEST_DEPS + '/' : new URL('../examples/', import.meta.url))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : [fileURLToPath(new URL('../host/ks-serve.mjs', import.meta.url))]), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});

const content = '<p style="opacity:.5">faded</p><p style="background:rgb(0 90 200/.4);border-radius:9px">half</p><p style="mix-blend-mode:multiply;color:teal">mixed</p>';
// name: [the style, the least alpha in the picture]
const pages = {
  'a root with a colour': ['html{background:#fed}', 255],
  'a body with a colour': ['body{background:#8cf}', 255],
  'a colour under a picture': ['html{background:linear-gradient(red,transparent) #fed}', 255],
  'no background': ['', 0],
  'a translucent root': ['html{background:rgb(9 90 200/.5)}', 128],
  'a root under a body with a colour': ['html{background:rgb(9 90 200/.5)}body{background:#8cf}', 128],
  'a faded root': ['html{background:#fed;opacity:.6}', 153],
  'a clipped root': ['html{background:#fed;clip-path:inset(20px)}', 0],
  'a body that is not shown': ['body{background:#8cf;display:none}', 0],
};
let browser;
try {
  const [line] = await once(host.stdout, 'data');
  browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await (await browser.newContext({viewport: {width: 400, height: 300}})).newPage();
  const cdp = await page.context().newCDPSession(page);
  const shot = async () => (await cdp.send('Page.captureScreenshot')).data;
  const see = transparent => cdp.send('Emulation.setDefaultBackgroundColorOverride', transparent ? {color: {r: 0, g: 0, b: 0, a: 0}} : {});
  for (const [name, [style, least]] of Object.entries(pages)) {
    await see(false);
    await page.setContent(`<!doctype html><style>${style}</style>${content}`);
    const opaque = pixels(await shot(), 3);
    await see(true);
    // The second one comes after a change, with a picture to go on from.
    for (const time of ['first', 'second']) {
      const seen = pixels(await shot(), 4);
      let alpha = 255, off = 0;
      for (let i = 0, k = 0; i < seen.length; i += 4, k += 3) {
        const a = seen[i + 3];
        alpha = Math.min(alpha, a);
        for (let c = 0; c < 3; c++) off = Math.max(off, Math.abs(seen[i + c] * a / 255 + 255 - a - opaque[k + c]));
      }
      assert.ok(Math.abs(alpha - least) <= 1, `${name}, ${time}: alpha ${alpha}`);
      // Text that is mixed with nothing below it has no one colour.
      if (least === 255) assert.equal(off, 0, `${name}, ${time}: other colours`);
      await page.evaluate(() => { document.body.append('.'); document.body.lastChild.remove(); });
    }
  }

  // Large blurs take nearly all the time here, and each picture needs new ones.
  await page.setContent(`<!doctype html><style>html{background:#fed}i{position:absolute;width:300px;height:200px;background:teal;filter:blur(30px)}</style>${'<i></i>'.repeat(12)}`);
  const best = {};
  for (let turn = 0; turn < 7; turn++) for (const transparent of [false, true]) {
    await see(transparent);
    await page.evaluate(n => { document.querySelectorAll('i').forEach((i, k) => { i.style.width = 250 + k + n + 'px'; }); document.body.offsetHeight; }, turn * 20 + transparent * 7);
    const from = performance.now();
    await shot();
    best[transparent] = Math.min(best[transparent] ?? Infinity, performance.now() - from);
  }
  console.log(`opaque ${best.false.toFixed(1)} ms, transparent ${best.true.toFixed(1)} ms`);
  assert.ok(best.true < best.false * 1.6, 'an opaque page is painted once');
  console.log(`ok   ${Object.keys(pages).length} backgrounds in transparent pictures`);
} finally {
  await browser?.close().catch(() => {});
  host.kill();
}
function pixels(data, channels) {
  const png = Buffer.from(data, 'base64'), parts = [], width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  assert.equal(png[25] === 6 ? 4 : 3, channels);
  for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) if (png.toString('latin1', at + 4, at + 8) === 'IDAT') parts.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
  const rows = inflateSync(Buffer.concat(parts)), row = width * channels, out = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) { assert.equal(rows[y * (row + 1)], 0); rows.copy(out, y * row, y * (row + 1) + 1, (y + 1) * (row + 1)); }
  return out;
}
