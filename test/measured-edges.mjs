// A grid measures its items again once it knows how high its rows are. What is
// in them keeps the percentages of its margins and padding. KS_HOST names a native
// host; without it the Node host runs. KS_REAL names a Chromium to ask.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = process.env.KS_REAL ? null : spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = host && once(host, 'exit');
try {
  const browser = host ? await chromium.connectOverCDP(/ws:\S+/.exec(String((await once(host.stdout, 'data'))[0]))[0]) : await chromium.launch({executablePath: process.env.KS_REAL});
  const page = await browser.newPage({viewport: {width: 640, height: 480}});
  // The last item is what makes the grid measure again.
  const around = items => `<div style="display: grid; width: 600px">${items}<div style="min-height: 40%">last</div></div>`;
  const cases = {
    'padding in a grid': [around('<div style="display: grid"><p id=t style="margin: 0; padding: 5%">text</p></div>'), {width: '540px', paddingLeft: '30px', paddingTop: '30px'}],
    'padding in a block': [around('<div><p id=t style="margin: 0; padding: 5%">text</p></div>'), {width: '540px', paddingLeft: '30px', paddingTop: '30px'}],
    'padding in a flexbox': [around('<div style="display: flex"><p id=t style="flex: 1; margin: 0; padding: 5%">text</p></div>'), {width: '540px', paddingLeft: '30px', paddingTop: '30px'}],
    'a margin': [around('<div><p id=t style="margin: 0 10%">text</p></div>'), {width: '480px', marginLeft: '60px', marginRight: '60px'}],
    'padding two levels down': [around('<div style="display: grid"><div style="padding: 0 5%"><p id=t style="margin: 0; padding: 10%">text</p></div></div>'), {width: '432px', paddingLeft: '54px'}],
    'both of an item itself': [around('<p id=t style="margin: 0 5%; padding: 5%">text</p>'), {width: '480px', paddingLeft: '30px', marginLeft: '30px'}],
  };
  const wrong = [];
  for (const [name, [html, want]] of Object.entries(cases)) {
    await page.setContent(`<!doctype html><body>${html}`);
    const got = await page.evaluate(names => Object.fromEntries(names.map(p => [p, getComputedStyle(document.getElementById('t'))[p]])), Object.keys(want));
    try { assert.deepEqual(got, want); } catch { wrong.push(`${name}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`); }
  }
  await page.setContent(`<!doctype html><style>#t::before { content: "text"; display: block; padding: 5% }</style><body>${around('<div id=t style="display: grid"></div>')}`);
  const before = await page.evaluate(() => getComputedStyle(document.getElementById('t'), '::before').width);
  if (before !== '540px') wrong.push(`padding of a pseudo-element: ${before}, not 540px`);
  assert.deepEqual(wrong, [], wrong.join('\n'));
  await browser.close();
  console.log('ok');
} finally {
  host?.kill();
  await exited;
}
