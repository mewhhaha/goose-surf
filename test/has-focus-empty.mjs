// :has() that asks for the focus (or the pointer) together with :empty notices
// when text comes into an element or leaves it. Each step has to give the
// styles that a full pass gives.
// KS_HOST names a native host; without it the Node host runs. --chromium compares.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');

let host, exited, browser;
if (process.argv.includes('--chromium')) browser = await chromium.launch({executablePath: process.env.CHROMIUM});
else {
  const native = process.env.KS_HOST;
  host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
    {stdio: ['ignore', 'pipe', 'inherit']});
  exited = once(host, 'exit');
}
try {
  if (host) {
    const [line] = await once(host.stdout, 'data');
    browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  }
  let page;
  const show = async html => {
    await page?.close();
    page = await browser.newPage();
    await page.setContent('<!doctype html><style>*{margin:0}</style>' + html);
  };
  // Does `work`, and tells which of the elements with an id are red after it.
  // Then a change of the root styles all of them again.
  const red = async (what, work, wanted) => {
    const [now, full] = await page.evaluate(work => {
      new Function('$', work)(id => document.getElementById(id));
      const read = () => [...document.querySelectorAll('[id]')].filter(e => getComputedStyle(e).color === 'rgb(255, 0, 0)').map(e => e.id).join();
      const now = read();
      document.documentElement.toggleAttribute('data-again');
      return [now, read()];
    }, work);
    assert.equal(now, full, `${what}: like a full pass`);
    assert.equal(now, wanted, what);
  };

  const box = '<div id=a><p id=x tabindex=0></p></div><div id=b></div>';
  await show('<style>#a:has(:focus:empty){color:red}</style>' + box);
  await red('nothing has the focus', '', '');
  await red('an empty element has the focus', '$("x").focus()', 'a,x');
  await red('text comes', '$("x").textContent = "t"', '');
  await red('text goes', '$("x").textContent = ""', 'a,x');
  await red('a text node comes', '$("x").append("t")', '');
  await red('its data goes', '$("x").firstChild.data = ""', 'a,x');
  await red('its data comes', '$("x").firstChild.data = "t"', '');
  await red('the text node goes', '$("x").firstChild.remove()', 'a,x');
  await red('text comes elsewhere', '$("b").textContent = "t"', 'a,x');
  await red('a comment is no content', '$("x").append(document.createComment("c"))', 'a,x');
  await red('the focus goes', '$("x").blur()', '');

  await show('<style>#a:has(:focus):has(b:empty){color:red}</style><div id=a><input id=i><b id=e></b></div>');
  await red('two :has()', '$("i").focus()', 'a,e');
  await red('two :has(), text comes', '$("e").textContent = "t"', '');
  await red('two :has(), text goes', '$("e").textContent = ""', 'a,e');

  await show('<style>#b:has(:hover:empty){color:red}</style><div id=b><p id=h style="height:50px"></p></div>');
  await page.mouse.move(20, 20);
  await red('the pointer over an empty element', '', 'b,h');
  await red('text comes under the pointer', '$("h").textContent = "t"', '');
  await red('text goes under the pointer', '$("h").textContent = ""', 'b,h');
  console.log('ok :has() with the focus and :empty');
} finally {
  await browser?.close().catch(() => {});
  host?.kill();
  await Promise.race([exited, delay(5000, undefined, {ref: false})]);
}
