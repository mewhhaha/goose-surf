// A smooth scroll that gets a new destination before it is over goes on from
// where it is, so a page that asks for one in every frame still moves.
// KS_HOST names a native host; without it the Node host runs.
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
const html = `<!doctype html><style>
  html, #box { scroll-behavior: smooth }
  body { margin: 0; height: 20000px; position: relative }
  #box { width: 200px; height: 200px; overflow: auto } #box div { height: 9000px; width: 3000px }
  #aim { position: absolute; margin: 0; width: 10px; height: 10px }
  .snap { scroll-snap-type: y mandatory } .snap section { height: 300px; scroll-snap-align: start }
</style><div id=box><div></div></div><p id=aim></p><script>
  const frame = () => new Promise(requestAnimationFrame), wait = ms => new Promise(done => setTimeout(done, ms));
  const root = document.scrollingElement;
  let ends = 0;
  addEventListener('scrollend', () => { ends++; }, true);
  // Where it is after 60 frames with a step in each, and in the end.
  const steps = async (el, step, by) => {
    ends = 0;
    let last;
    for (let i = 1; i <= 60; i++) { last = step(i * by); await frame(); }
    const during = el.scrollTop, early = ends;
    await last; await wait(60);
    return [during, el.scrollTop, early, ends];
  };
</script>`;
try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const open = async options => {
    const page = await (await browser.newContext(options)).newPage();
    await page.setContent(html);
    return page;
  };
  // Chromium is at about 130 of 1200 by then, and nearly there with small steps.
  const ways = {
    'the page': ['root', 'y => scrollTo(0, y)'],
    'an element': ['box', 'y => box.scrollTo(0, y)'],
    'scrollTop': ['box', 'y => { box.scrollTop = y; return wait(700); }'],
    'scrollIntoView': ['root', 'y => { aim.style.top = y + "px"; aim.scrollIntoView(); return wait(700); }'],
  };
  const page = await open();
  for (const [name, [el, step]] of Object.entries(ways)) for (const by of [20, 5]) {
    const [during, after, early, ends] = await page.evaluate(`steps(${el}, ${step}, ${by}).then(async r => {
      ${el}.scrollTo({top: 0, behavior: 'instant'}); await wait(60); return r; })`);
    assert.ok(by === 20 ? during > 40 && during < 1000 : during > 150, `${name}, ${by} px a frame: at ${during}`);
    assert.deepEqual([after, early, ends], [by * 60, 0, 1], `${name}, ${by} px a frame, in the end`);
  }
  // Less motion is up to the page.
  const calm = await open({reducedMotion: 'reduce'});
  const [during] = await calm.evaluate('steps(root, y => scrollTo(0, y), 20)');
  assert.ok(during > 40, `with prefers-reduced-motion: at ${during}`);

  // The time a script took is not made up for in one leap.
  const leap = await page.evaluate(async () => {
    scrollTo(0, 1000);
    for (let i = 0; i < 6; i++) await frame();
    const until = performance.now() + 400;
    while (performance.now() < until);
    const before = scrollY;
    scrollTo(0, 9000);
    await frame();
    const moved = scrollY - before;
    await scrollTo({top: 0, behavior: 'instant'});
    return moved;
  });
  assert.ok(leap < 200, `moved ${leap} px in the first frame`);

  // Smooth and instant ones in any order end where the last one says.
  const wrong = await page.evaluate(async () => {
    let seed = 7;
    const random = n => (seed = seed * 48271 % 2147483647) % n, wrong = [];
    for (let round = 0; round < 12; round++) {
      const el = random(2) ? box : root, asked = [];
      for (let i = random(12); i >= 0; i--) {
        const left = random(300), top = random(3000), how = random(5);
        if (how === 0) asked.push(el.scrollTo({left, top, behavior: 'instant'}));
        else if (how === 1) el.scrollTop = top;
        else asked.push(el.scrollTo(left, top));
        if (random(2)) await frame(); else if (random(2)) await wait(random(60));
      }
      ends = 0;
      const top = 3100 + round;
      asked.push(el.scrollTo(0, top));
      const told = await Promise.race([Promise.all(asked), wait(3000)]);
      await wait(60);
      if (!told || el.scrollLeft || el.scrollTop !== top || ends !== 1) wrong.push([round, !!told, el.scrollLeft, el.scrollTop, top, ends]);
    }
    return wrong;
  });
  assert.deepEqual(wrong, []);

  const last = await open();
  const rest = await last.evaluate(async () => {
    root.className = 'snap';
    document.body.innerHTML = '<section></section>'.repeat(60);
    for (let i = 1; i <= 40; i++) { scrollTo(0, i * 30); await frame(); }
    await wait(1200);
    return scrollY;
  });
  assert.equal(rest, 1200, 'comes to rest where it snaps');
  await last.mouse.move(100, 100);
  await last.evaluate(() => { root.className = ''; ends = 0; window.done = steps(root, y => scrollTo(0, 1200 + y), 5); });
  await last.mouse.wheel(0, 300);
  assert.equal((await last.evaluate(() => done))[1], 1500, 'a turn of the wheel in the middle');
  await browser.close();
} finally {
  host.kill();
  await exited;
}
