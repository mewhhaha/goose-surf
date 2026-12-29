// Animations that get another effect, or whose effect gets another target, show
// at once what is left, and the last doesn't cost more than the first.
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

  const log = await page.evaluate(async () => {
    document.head.innerHTML = '<style>div { margin-left: 10px } div::before { content: ""; margin-left: 5px }</style>';
    document.body.innerHTML = '<div id=a></div><div id=b></div><div id=c></div>';
    const log = [];
    const effect = (e, margin, options) => new KeyframeEffect(e, {marginLeft: [margin, margin]}, {duration: 1e6, fill: 'both', ...options});
    const start = (...of) => { const animation = new Animation(effect(...of)); animation.play(); return animation; };
    const see = what => log.push(`${what}: ${[a, b, c].map(e => getComputedStyle(e).marginLeft).join(' ')} ${getComputedStyle(b, '::before').marginLeft}, ${document.getAnimations().length} left`);
    const under = start(a, '20px'), over = start(a, '30px'), more = start(a, '7px', {composite: 'add'}), held = start(b, '40px');
    held.pause();
    see('at first');
    await new Promise(done => setTimeout(done, 50));
    see('after a frame');
    over.effect = null; see('the middle one has no effect');
    over.effect = effect(a, '50px'); see('it has another one, in its old place');
    under.effect.target = c; see('the lower one moves');
    more.effect.target = c; see('the one that adds moves too');
    held.effect.target = c; see('the paused one moves, over both');
    held.effect.pseudoElement = '::before'; held.effect.target = b; see('and to a pseudo-element');
    held.effect.pseudoElement = null; see('and to its element');
    under.effect = over.effect; see('the lower one takes the effect of the middle one');
    held.effect.target = null; see('the paused one has no target');
    held.effect = under.effect; see('the paused one takes the effect');
    more.effect.target = a; see('the one that adds is on top of it');
    held.cancel(); held.effect = null; see('the paused one is cancelled');
    more.effect = null; more.cancel(); see('nothing is left');
    held.effect = effect(b, '60px'); held.play(); see('one plays again');
    return log;
  });
  assert.deepEqual(log, [
    'at first: 37px 40px 10px 5px, 4 left',
    'after a frame: 37px 40px 10px 5px, 4 left',
    'the middle one has no effect: 27px 40px 10px 5px, 3 left',
    'it has another one, in its old place: 57px 40px 10px 5px, 4 left',
    'the lower one moves: 57px 40px 20px 5px, 4 left',
    'the one that adds moves too: 50px 40px 27px 5px, 4 left',
    'the paused one moves, over both: 50px 10px 40px 5px, 4 left',
    'and to a pseudo-element: 50px 10px 27px 40px, 4 left',
    'and to its element: 50px 40px 27px 5px, 4 left',
    'the lower one takes the effect of the middle one: 50px 40px 17px 5px, 3 left',
    'the paused one has no target: 50px 10px 17px 5px, 2 left',
    'the paused one takes the effect: 50px 10px 17px 5px, 2 left',
    'the one that adds is on top of it: 50px 10px 10px 5px, 2 left',
    'the paused one is cancelled: 17px 10px 10px 5px, 1 left',
    'nothing is left: 10px 10px 10px 5px, 0 left',
    'one plays again: 10px 60px 10px 5px, 1 left',
  ]);

  // Four times as many take about four times as long, not sixteen. The best
  // of three, so that a pause elsewhere doesn't count.
  const changes = {
    'cancel() and no effect': a => { a.cancel(); a.effect = null; },
    'no effect and a style read': a => { a.effect = null; document.body.offsetTop; },
    'another target': a => { a.effect.target = document.body; },
  };
  for (const [name, change] of Object.entries(changes)) {
    const time = async count => {
      let best = Infinity;
      for (let i = 0; i < 3; i++) best = Math.min(best, await page.evaluate(async ([change, count]) => {
        document.body.innerHTML = '<p>row</p>'.repeat(count);
        const all = [...document.body.children].map(e => e.animate({opacity: [0, 1]}, 60000));
        document.body.offsetTop;
        await new Promise(requestAnimationFrame);
        await new Promise(done => setTimeout(done, 0));
        const each = eval(change), start = performance.now();
        for (const animation of all) each(animation);
        return performance.now() - start;
      }, [String(change), count]));
      return best;
    };
    const few = await time(200), many = await time(800);
    console.log(`${name}: ${few.toFixed(1)} ms for 200, ${many.toFixed(1)} ms for 800`);
    assert.ok(many < 10 * Math.max(few, 3), `${name}, for 800 animations, takes ${many} ms, 200 take ${few} ms`);
  }
  console.log('ok animation effect changes');
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
