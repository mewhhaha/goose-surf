// What comes after a changed block is placed again without a new layout of it.
// Its margin then meets those before it as in a layout of the whole page, also
// negative ones. KS_HOST names a native host; without it the Node host runs.
// --chromium checks the expected places.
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
  const inner = {'its text': 'text', 'a paragraph': '<p>text</p>', 'a paragraph deeper': '<div>text</div><div><p>text</p></div>'};
  const wanted = {
    // The bottom margin of the block, and how far below its text the next one is
    // with a margin of 20px, one of -20px, and none.
    'its text': [['-5px', 15, -20, -5], ['30px', 30, 10, 30], ['0', 20, -20, 0]],
    'a paragraph': [['-5px', 15, -4, 11], ['30px', 30, 10, 30], ['-40px', -20, -24, -24]],
    'a paragraph deeper': [['-5px', 15, -4, 11], ['30px', 30, 10, 30], ['-40px', -20, -24, -24]],
  };
  for (const [name, html] of Object.entries(inner)) {
    for (const [k, next] of ['20px', '-20px', '0'].entries()) {
      await page.setContent(`<!doctype html><style>*{margin:0}p{margin-bottom:16px}div{line-height:20px}</style><div id=t>${html}</div><div id=x style="margin-top:${next}">x</div>`);
      for (const [margin, ...gaps] of wanted[name]) {
        const [now, all] = await page.evaluate(margin => {
          const t = document.getElementById('t'), x = document.getElementById('x');
          const gap = () => x.getBoundingClientRect().top - (t.querySelector('p') || t).getBoundingClientRect().bottom;
          gap();
          t.style.marginBottom = margin;
          const now = gap();
          document.body.style.display = 'none';
          gap();
          document.body.style.display = '';
          return [now, gap()];
        }, margin);
        assert.equal(all, gaps[k], `${name} with ${margin} before ${next}, laid out from nothing`);
        assert.equal(now, gaps[k], `${name} with ${margin} before ${next}`);
      }
    }
  }
  console.log('ok margins after a changed block');
  await browser.close();
} finally {
  if (host) { host.kill(); await exited; }
}
