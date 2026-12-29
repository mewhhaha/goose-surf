// A page with a ::first-letter rule paints a new colour without a layout, unless
// that is about a block whose first letter has a box or a rule that wants one:
// such a box gets its style in layout. The picture has to be what a full layout
// gives. KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');
try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  const picture = () => page.screenshot({clip: {x: 0, y: 0, width: 300, height: 200}});

  const styles = `<style>body{margin:8px;font:16px serif} p{margin:4px} .l::first-letter{font-size:30px}
    .c::first-letter{color:red;font-size:24px} .d .e::first-letter{font-size:24px;background:yellow} .s + .t::first-letter{font-size:24px}
    .f{color:green} .n::first-letter{color:blue;font-size:24px}</style>`;
  const cases = {
    'a plain block': ['<p id=t>Some text</p><p class=l>Other</p>', '$t.style.color = "red"'],
    'the block itself': ['<p id=t class=l>Some text</p>', '$t.style.color = "red"'],
    'its background': ['<p id=t class=l>Some text</p>', '$t.style.backgroundColor = "pink"'],
    'its opacity': ['<p id=t class=l>Some text</p>', '$t.style.opacity = .5'],
    'what is around it': ['<div id=t><p class=l>Some text</p></div>', '$t.style.color = "red"'],
    'what the letter is in': ['<p class=l><b id=t>Some</b> text</p>', '$t.style.color = "red"'],
    'something after the letter': ['<p class=l>Some <b id=t>text</b></p>', '$t.style.color = "red"'],
    'a rule comes to match': ['<p id=t>Some text</p>', '$t.className = "c"'],
    'with a paint-only change': ['<p id=t>Some text</p>', '$t.className = "f n"'],
    'a rule stops matching': ['<p id=t class=c>Some text</p>', '$t.className = ""'],
    'a rule by what is around': ['<div id=t><p class=e>Some text</p></div>', '$t.className = "d"'],
    'a rule by the element before': ['<p id=t>One</p><p class=t>Some text</p>', '$t.className = "s"'],
    'another rule': ['<p id=t class=l>Some text</p>', '$t.className = "c"'],
    'generated text': ['<style>#t::before{content:"Ab"}</style><p id=t class=l>Some text</p>', '$t.style.color = "red"'],
    'a transform': ['<p id=t class=l style="transform:translate(1px)">Some text</p>', '$t.style.transform = "translate(20px)"'],
    'in a shadow tree': ['<div id=t><template shadowrootmode=open><style>p::first-letter{font-size:30px}</style><p><slot></slot></p></template>Some text</div>', '$t.style.color = "red"'],
    'one after the other': ['<p id=t>Some text</p>', '$t.style.color = "red"; document.body.offsetHeight; $t.className = "c"; document.body.offsetHeight; $t.style.color = "green"'],
    'a font by a variable': ['<style>:root{--f:serif}#t{font-family:var(--f)}</style><p id=t>Some text</p><p class=l>Other</p>', '$t.style.color = "red"'],
    'another font by a variable': ['<style>:root{--f:serif}#t{font-family:var(--f)}</style><p id=t>Some text</p>', '$t.style.setProperty("--f", "monospace")'],
  };
  for (const [name, [html, work]] of Object.entries(cases)) {
    await page.goto('about:blank');
    await page.setContent('<!doctype html>' + styles + html);
    const before = await picture();
    await page.evaluate(work => { new Function('$t', work)(document.getElementById('t')); document.body.offsetHeight; }, work);
    const now = await picture();
    await page.evaluate(() => { document.documentElement.toggleAttribute('data-again'); document.body.offsetHeight; });
    assert.ok(now.equals(await picture()), `${name}: like a full layout`);
    assert.ok(!now.equals(before), `${name}: something changes`);
  }

  // Sixteen times as many rows elsewhere don't matter to a new opacity.
  const time = count => page.evaluate(count => {
    document.body.innerHTML = '<style>.never::first-letter{color:red} .row{display:flex}</style>' + '<div class=row><span>row</span><b>x</b></div>'.repeat(count) + '<p id=p>x</p>';
    const p = document.getElementById('p');
    p.offsetHeight;
    let best = Infinity;
    for (let k = 0; k < 5; k++) {
      const start = performance.now();
      for (let i = 0; i < 4; i++) { p.style.opacity = .5 + (i & 1) / 4; p.offsetHeight; }
      best = Math.min(best, performance.now() - start);
    }
    return best;
  }, count);
  await page.goto('about:blank');
  const few = await time(250), many = await time(4000);
  console.log(`4 changes: ${few.toFixed(1)} ms with 250 rows, ${many.toFixed(1)} ms with 4000`);
  assert.ok(many < 5 * Math.max(few, 1), `changes beside 4000 rows take ${many} ms, beside 250 ${few} ms`);
  console.log('ok first letters');
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
