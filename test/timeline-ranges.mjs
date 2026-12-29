// A scroll-driven timeline goes by where things are at that moment, and to ask
// again while nothing has moved doesn't measure the page again.
// KS_HOST names a native host; without it the Node host runs.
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

  // What moves a timeline between two reads of it shows in the second.
  const log = await page.evaluate(async () => {
    const picture = height => `url("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='10' height='${height}'/>")`;
    document.head.innerHTML = '<style>body { margin: 0 } #s { height: 100px; width: 100px; overflow: auto } #above, #end { height: 300px } #v { height: 50px } #p::before { content: var(--picture) }</style>';
    document.body.innerHTML = '<div id=s><div id=above></div><div id=p></div><div id=v></div><div id=end></div></div>';
    const subject = v, view = new ViewTimeline({subject}), scroll = new ScrollTimeline({source: s});
    const animation = v.animate({opacity: [0, 1]}, {timeline: view, fill: 'both'});
    const log = [], round = n => n && Math.round(n.value * 100) / 100;
    const see = what => log.push(`${what}: ${[view.startOffset, view.endOffset, view.currentTime, scroll.currentTime, animation.currentTime].map(round).join(' ')} ${getComputedStyle(subject).opacity}`);
    const frame = () => new Promise(done => requestAnimationFrame(() => done()));
    await animation.ready;
    see('at first'); see('again');
    s.scrollTop = 230; see('scrolled');
    above.style.height = '270px'; see('less above');
    s.style.height = '130px'; see('a taller scroller');
    v.style.height = '80px'; see('a taller subject');
    p.before(end); see('moved'); p.after(v); s.append(end); see('and back');
    s.style.overflow = 'visible'; see('no scroller'); s.style.overflow = ''; see('one again');
    p.style.setProperty('--picture', picture(40));
    // Nothing but the picture that arrives changes the page now.
    for (let i = 0; i < 100 && view.startOffset.value < 170; i++) await new Promise(done => setTimeout(done, 10));
    see('a picture above');
    await frame();
    see('in the next frame');
    v.remove(); see('without the subject');
    return log;
  });
  assert.deepEqual(log, [
    'at first: 200 350 -133.33 0 -133.33 0',
    'again: 200 350 -133.33 0 -133.33 0',
    'scrolled: 200 350 20 41.82 20 0',
    'less above: 170 320 40 44.23 40 0.4',
    'a taller scroller: 140 320 50 46.94 50 0.5',
    'a taller subject: 140 350 42.86 44.23 42.86 0.428571',
    'moved: 440 650 -100 44.23 -100 0',
    'and back: 140 350 42.86 44.23 42.86 0.428571',
    'no scroller: -450 350 56.25  56.25 0.5625',
    'one again: 140 350 42.86 44.23 42.86 0.428571',
    'a picture above: 180 390 23.81 41.07 23.81 0.238095',
    'in the next frame: 180 390 23.81 41.07 23.81 0.238095',
    'without the subject: 180 390 23.81 41.07 23.81 ',
  ]);

  // An unchanged timeline costs the same to read however far its subject is
  // from the scroller. The best of five, so that a pause elsewhere doesn't
  // count.
  const time = depth => page.evaluate(async depth => {
    document.body.innerHTML = '<div id=s style="height:100px;overflow:auto">' + '<div>'.repeat(depth) + '<p id=v>text</p>';
    const view = new ViewTimeline({subject: v});
    await new Promise(requestAnimationFrame);
    await new Promise(done => setTimeout(done, 0));
    let best = Infinity;
    for (let i = 0; i < 5; i++) {
      const start = performance.now();
      for (let k = 0; k < 500; k++) view.currentTime;
      best = Math.min(best, performance.now() - start);
    }
    return best;
  }, depth);
  const near = await time(5), far = await time(200);
  console.log(`500 reads: ${near.toFixed(1)} ms with the scroller near, ${far.toFixed(1)} ms with it far`);
  assert.ok(far < 4 * Math.max(near, 2), `to read a timeline takes ${far} ms with its scroller far away, ${near} ms with it near`);
  console.log('ok timeline ranges');
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
