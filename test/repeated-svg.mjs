// Repeated SVG backgrounds of fractional sizes and places: a pixel in the middle
// of which one tile ends shows the start of the next. KS_HOST names a native host;
// COMPARE_CHROMIUM a browser to compare with; without either the Node host runs.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const {chromium} = createRequire(process.env.KITESURF_TEST_DEPS ? process.env.KITESURF_TEST_DEPS + '/' : new URL('../examples/', import.meta.url))('playwright-core');
let host, browser, passed = 0, failed = 0;
const start = async () => {
  if (process.env.COMPARE_CHROMIUM) { browser = await chromium.launch({executablePath: process.env.COMPARE_CHROMIUM, args: ['--no-sandbox']}); return; }
  const native = process.env.KS_HOST;
  host = spawn(native || process.execPath, [...(native ? [] : [fileURLToPath(new URL('../host/ks-serve.mjs', import.meta.url))]), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
  const [line] = await once(host.stdout, 'data');
  browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
};
try {
  await start();
  const reader = await browser.newPage();
  // The colours of ten pixels, from x and y on, across or down.
  const pixels = async (style, x, y, down) => {
    const page = await browser.newPage({viewport: {width: 900, height: 100}});
    try {
      await page.setContent(`<!doctype html><body style="margin:0"><div style="${style}">`);
      const picture = (await page.screenshot()).toString('base64');
      return await reader.evaluate(async ([picture, x, y, down]) => {
        const image = new Image(), canvas = document.createElement('canvas');
        image.src = 'data:image/png;base64,' + picture;
        await image.decode();
        canvas.width = image.width; canvas.height = image.height;
        const context = canvas.getContext('2d');
        context.drawImage(image, 0, 0);
        return Array.from({length: 10}, (_, i) => {
          const [r, g, b] = context.getImageData(down ? x : x + i, down ? y + i : y, 1, 1).data;
          return g > 200 ? 'w' : r > 200 ? 'r' : b > 200 ? 'b' : '?';
        }).join('');
      }, [picture, x, y, down]);
    } catch (error) { return String(error.message).split('\n')[0]; }
    finally { await page.close().catch(() => {}); }
  };
  // Red, then blue, across or down.
  const picture = down => `url(&quot;data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='10' height='10'><path fill='red' d='M0 0h10v10H0z'/><path fill='blue' d='${down ? 'M0 5h10v5H0z' : 'M5 0h5v10H5z'}'/></svg>&quot;)`;
  for (const [name, style, x, y, down, want] of [
    ['a tile starts in the middle of column 814', `height:40px;background:${picture()} 0 0/18.1px 18.1px`, 810, 30, false, /^bbbbrrrrrr$/],
    ['the same without the first row of a tile', `height:8px;background:${picture()} 0 -9px/18.1px 18.1px`, 810, 4, false, /^bbbbrrrrrr$/],
    ['a tile starts in the middle of row 58', `height:100px;background:${picture(true)} 0 .4px/8.3px 8.3px`, 5, 55, true, /^bbb[r?]rrr/], // the edges are smooth in Chromium
    ['whole sizes', `height:40px;background:${picture()} 0 0/18px 18px`, 810, 30, false, /^rrrrrrrrrb$/],
  ]) {
    const got = await pixels(style, x, y, down);
    if (want.test(got)) passed++;
    else { failed++; console.log(`${name}: expected ${want}, got ${got}`); }
  }
} catch (error) {
  failed++;
  console.error(error);
}
if (host) host.kill('SIGKILL'); else await browser?.close();
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
