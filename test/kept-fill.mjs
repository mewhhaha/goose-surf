// A height that fills its container leaves room for the margins that don't meet
// those of the container. A padding, a border or another overflow decides that,
// also when the container is as high as before and its contents are kept.
// KS_HOST names a native host; without it the Node host runs. --chromium checks
// the expected sizes.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const reference = process.argv.includes('--chromium');
const native = process.env.KS_HOST;
const host = reference ? null : spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = host && once(host, 'exit');
try {
  const browser = reference ? await chromium.launch({executablePath: process.env.CHROMIUM})
    : await chromium.connectOverCDP(/ws:\S+/.exec(String((await once(host.stdout, 'data'))[0]))[0]);
  const page = await browser.newPage({viewport: {width: 600, height: 500}});
  // The height of the paragraph, and what the box scrolls, before and after.
  const wanted = [
    ['', 'padding-bottom:4px', [200, 200], [184, 204]],
    ['', 'padding-top:4px', [200, 200], [184, 204]],
    ['padding-bottom:4px', '', [184, 204], [200, 200]],
    ['', 'border-bottom:4px solid', [200, 200], [184, 200]],
    ['border-top:4px solid', '', [184, 200], [200, 200]],
  ];
  for (const fills of ['height:-webkit-fill-available', 'min-height:stretch']) {
    for (const [was, will, ...sizes] of wanted) {
      await page.setContent(`<!doctype html><style>p{margin:16px 0}</style><i style="display:flex">a</i><div id=t style="height:200px;${was}"><p style="${fills}">a</p></div><section style="display:flex">b</section>`);
      const [before, after, all] = await page.evaluate(will => {
        const t = document.getElementById('t'), size = () => [t.firstChild.getBoundingClientRect().height, t.scrollHeight];
        const before = size();
        t.style.cssText = `height:200px;${will}`;
        const after = size();
        document.body.style.display = 'none';
        size();
        document.body.style.display = '';
        return [before, after, size()];
      }, will);
      const name = `${fills}, from "${was}" to "${will}"`;
      assert.deepEqual([before, all], sizes, `${name}, laid out from nothing`);
      assert.deepEqual(after, sizes[1], name);
    }
  }
  console.log('ok heights that fill a changed box');
  await browser.close();
} finally {
  if (host) { host.kill(); await exited; }
}
