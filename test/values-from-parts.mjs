// Values that the engine puts together only when it needs them: the text of a
// textarea with several text nodes, a family name with an escape, a hyphen.
// Making one while looking it up used to end the page's process.
// KS_HOST names a native host; COMPARE_CHROMIUM a browser to compare with; without
// either the Node host runs.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const {chromium} = createRequire(process.env.KITESURF_TEST_DEPS ? process.env.KITESURF_TEST_DEPS + '/' : new URL('../examples/', import.meta.url))('playwright-core');
let host, browser, passed = 0, failed = 0;
const check = (name, got, want) => {
  if (JSON.stringify(got) === JSON.stringify(want)) { passed++; return; }
  failed++; console.log(`${name}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
};
const picture = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const box = 'width:20px;height:20px;background:red;';
try {
  if (process.env.COMPARE_CHROMIUM) browser = await chromium.launch({executablePath: process.env.COMPARE_CHROMIUM, args: ['--no-sandbox']});
  else {
    const native = process.env.KS_HOST;
    host = spawn(native || process.execPath, [...(native ? [] : [fileURLToPath(new URL('../host/ks-serve.mjs', import.meta.url))]), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
    const [line] = await once(host.stdout, 'data');
    browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  }
  // Each case has a page of its own, so that nothing is known from the one before.
  const run = async (name, html, look, want) => {
    const page = await browser.newPage({viewport: {width: 300, height: 200}});
    page.setDefaultTimeout(10000);
    try {
      await page.setContent('<!doctype html><body>' + html);
      const got = await page.evaluate(`const PICTURE = "url(${picture})"; (${look})()`);
      await page.screenshot();
      check(name, got, want);
    } catch (e) { check(name, String(e.message).split('\n')[0], want); }
    await page.close().catch(() => {});
  };
  const parts = (set, ...texts) => `<script>const t = document.createElement('textarea'); ${set}; t.append(${texts.map(s => JSON.stringify(s))}); document.body.append(t);</script>`;

  await run('direction of two text nodes', parts("t.dir = 'auto'", 'a', 'b'), () => [t.matches(':dir(rtl)'), getComputedStyle(t).direction], [false, 'ltr']);
  await run('direction said by the second text node', parts("t.dir = 'auto'", '1 ', '\u05d0'), () => [t.matches(':dir(rtl)'), getComputedStyle(t).direction], [true, 'rtl']);
  await run('placeholder with two text nodes', '<style>:placeholder-shown { color: red }</style>' + parts("t.placeholder = 'p'", 'a', 'b'),
    () => { const out = [t.matches(':placeholder-shown')]; t.textContent = ''; t.append('', ''); out.push(t.matches(':placeholder-shown')); return out; }, [false, true]);
  await run('required with two text nodes', '<style>:invalid { color: red }</style><textarea id=t required>ab</textarea><script>t.append("c")</script>',
    () => { const out = [t.matches(':invalid'), t.value]; t.textContent = ''; t.append('', ''); out.push(t.matches(':invalid')); return out; }, [false, 'abc', true]);
  await run('many textareas at once', '<style>:placeholder-shown { color: red } :invalid { color: blue }</style><div id=d></div>',
    () => {
      for (let i = 0; i < 200; i++) { const t = document.createElement('textarea'); t.dir = 'auto'; t.placeholder = 'p'; t.append(i % 2 ? '\u05d0' : 'a', `${i}`, '\n'); t.required = true; d.append(t); }
      return ['rtl', 'ltr'].map(v => d.querySelectorAll(`:dir(${v})`).length).concat(d.querySelectorAll(':placeholder-shown, :invalid').length);
    }, [100, 100, 0]);
  await run('a family name with an escape', '<style>@font-feature-values Zz\\1F603 q { @styleset { a: 1 } }</style><p id=p style="font-variant-alternates: styleset(a)">x', () => p.textContent, 'x');
  await run('a hyphen of its own', '<div id=p style="width:60px;font:20px serif;hyphens:manual;hyphenate-character:\'\\1F600 =q\'">extra&shy;ordinary</div>', () => p.getClientRects().length, 1);
  await run('orientation of a container', '<style>#c { container-type: size; width: 90px; height: 20px } @container (orientation: landscape) { p { color: rgb(1, 2, 3) } }</style><div id=c><p id=p>x</div>', () => getComputedStyle(p).color, 'rgb(1, 2, 3)');
  await run('a mask that comes later', `<div id=m style="${box}"></div>`, async () => { m.style.maskImage = PICTURE; await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); return getComputedStyle(m).maskImage.startsWith('url('); }, true);
  await run('a range with a step', '<input id=r type=range value=12.5 min=1 max=77>', () => r.value, '13');
} finally {
  await browser?.close().catch(() => {});
  host?.kill();
}
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
