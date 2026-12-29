// Elements of a document without a window have no styles, and those without a
// slot have none either. A script that scrolls one must leave the page's own
// styles and boxes as they are. KS_HOST names a native host; without it the
// Node host runs.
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
  let output = '';
  const url = await new Promise((done, fail) => {
    host.stdout.setEncoding('utf8').on('data', s => { output += s; const m = /ws:\/\/\S+(?=\s)/.exec(output); if (m) done(m[0]); });
    host.once('exit', code => fail(new Error('the host left with ' + code)));
  });
  const browser = await chromium.connectOverCDP(url);
  for (const place of ['another document', 'no slot']) {
    const page = await browser.newPage();
    await page.setContent('<!doctype html><style>b{display:block;width:50px;height:20px}</style><main></main>');
    const [before, after] = await page.evaluate(place => {
      const main = document.querySelector('main'), host = document.body.appendChild(document.createElement('div'));
      main.innerHTML = '<b>x</b>'.repeat(18);
      host.attachShadow({mode: 'open'});
      const lone = place === 'no slot' ? host.appendChild(document.createElement('p')) : document.implementation.createHTMLDocument('').body;
      // Each change of one style adds to the styles there are.
      for (const b of main.children) { b.style.color = 'red'; b.getBoundingClientRect(); }
      const look = () => [...main.children].map(b => [b.getBoundingClientRect().y, getComputedStyle(b).color, document.elementFromPoint(9, b.getBoundingClientRect().y + 5) === b].join());
      const before = look();
      lone.scrollTop = 1;
      return [before, look()];
    }, place);
    assert.deepEqual(after, before, place);
    assert.equal(before[1], '28,rgb(255, 0, 0),true');
    await page.close();
  }
  await browser.close();
} finally {
  if (host.exitCode === null) { host.kill(); await exited; }
}
