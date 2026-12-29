// Asking for the style of an element in a document that isn't shown must not
// throw away the styles that the boxes of the page refer to. KS_HOST names a
// native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');
try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  await page.setContent('<!doctype html><img style="width: 40px; height: 9px"><p>a</p>');
  const seen = await page.evaluate(() => {
    const [img, p] = document.body.children;
    const others = {
      xml: new DOMParser().parseFromString('<r/>', 'text/xml').documentElement,
      parsed: new DOMParser().parseFromString('<b>a</b>', 'text/html').body.firstChild,
      created: document.implementation.createHTMLDocument('').body,
    };
    const out = {};
    for (const [name, other] of Object.entries(others)) {
      // Every change adds to the table of styles, which a full pass empties.
      for (let i = 0; i < 40; i++) {
        img.style.color = p.style.color = `rgb(${i}, 0, 0)`;
        img.width;
      }
      out[name] = [getComputedStyle(other).color, img.width, img.getClientRects().length, getComputedStyle(p).color];
    }
    return out;
  });
  const same = ['', 40, 1, 'rgb(39, 0, 0)'];
  assert.deepEqual(seen, {xml: same, parsed: same, created: same});
  await browser.close();
  console.log('ok');
} finally {
  host.kill();
  await exited;
}
