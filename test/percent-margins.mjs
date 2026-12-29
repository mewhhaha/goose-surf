// A margin in percent that meets the top of its parents goes by the width of the
// box it is in, however many boxes are between that and the outer one. KS_HOST
// names a native host; without it the Node host runs. --chromium checks the
// expected places.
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
  // Name, page, and the top of the paragraph and of what comes after it.
  const cases = [
    ['in a narrow box', '<div style="width:100px"><div><p style="margin:10% 0">a</p></div></div>', 10, 40],
    ['deeper', '<div style="width:100px"><div><div><div><p style="margin:10% 0">a</p></div></div></div></div>', 10, 40],
    ['of a share of the page', '<div style="width:50%"><section style="width:50%"><div><p style="margin:10% 0">a</p></div></section></div>', 15, 50],
    ['between paddings', '<div style="padding:0 200px"><div><p style="margin:10% 0">a</p></div></div>', 20, 60],
    ['of a least width', '<div style="max-width:200px"><div><p style="margin:10% 0">a</p></div></div>', 20, 60],
    ['of what is in it', '<div style="width:min-content"><div><p style="margin:10% 0"><i style="display:inline-block;width:100px"></i>a</p></div></div>', 10, 40],
    ['on both sides of nothing', '<div style="width:100px"><div><div><p style="margin:10% 0"></p></div></div></div>', 10, 10],
    ['without a box between', '<div style="width:100px"><p style="margin:10% 0">a</p></div>', 10, 40],
  ];
  for (const doctype of ['<!doctype html>', '']) {
    for (const [name, html, top, after] of cases) {
      await page.setContent(`${doctype}<style>body{margin:0;font-size:0;line-height:20px;padding-top:1px}</style>${html}<b style="display:block">x</b>`);
      const places = await page.evaluate(() => ['p', 'b'].map(q => document.querySelector(q).getBoundingClientRect().top - 1));
      assert.deepEqual(places, [top, after], `${name} ${doctype ? 'with' : 'without'} a doctype`);
    }
  }
  // Paddings too are read as they are after a change beside them.
  await page.setContent('<!doctype html><style>body{margin:0}</style><div style="width:100px"><div><p id=p style="margin:0;height:20px;padding:10%;box-sizing:border-box;height:60px">a</p></div></div><div id=t>b</div>');
  assert.equal(await page.evaluate(() => {
    document.body.offsetHeight;
    document.getElementById('t').textContent = 'other';
    document.body.offsetHeight;
    return getComputedStyle(document.getElementById('p')).paddingTop;
  }), '10px', 'a padding after a change');
  console.log(`ok margins in percent (${cases.length} cases)`);
  await browser.close();
} finally {
  if (host) { host.kill(); await exited; }
}
