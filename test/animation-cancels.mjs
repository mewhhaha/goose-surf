// Animations cancelled or finished one after another take effect at once and
// tell of it in order, and the last doesn't cost more than the first.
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
    document.head.innerHTML = '<style>@keyframes wide { from { width: 70px } to { width: 90px } } div { width: 10px } .on { animation: wide 1000s steps(2) }</style>';
    document.body.innerHTML = '<div id=a></div><div id=b class=on></div><div id=c></div>';
    const log = [], wait = () => new Promise(done => setTimeout(done, 20));
    const long = (e, width, options) => e.animate({width: [width, width]}, {duration: 1e6, ...options});
    const see = what => log.push(`${what}: ${[a, b, c].map(e => getComputedStyle(e).width).join(' ')}, ${document.getAnimations().length} left`);
    const under = long(a, '20px'), over = long(a, '25px'), own = b.getAnimations()[0], held = long(c, '40px', {fill: 'forwards'}), last = long(c, '50px');
    document.addEventListener('animationcancel', e => log.push(`${e.type} ${e.target.id}`));
    for (const [name, animation] of Object.entries({under, over, own, held, last})) {
      for (const type of ['cancel', 'finish']) animation.addEventListener(type, () => log.push(`${type} ${name}`));
      animation.finished.then(() => log.push(`${name} is finished`), () => log.push(`${name} is rejected`));
    }
    see('at first');
    await wait();
    over.cancel(); see('without the upper one');
    own.cancel(); see('without the one of the style');
    last.finish(); see('the last one finished');
    held.finish(); see('the one that holds finished');
    under.cancel(); see('without the lower one');
    setTimeout(() => log.push('a timer after them'), 0);
    log.push('the script ends');
    await wait();
    held.cancel(); see('nothing is left');
    under.play(); see('one plays again');
    under.cancel(); see('and is cancelled');
    await wait();
    return log;
  });
  assert.deepEqual(log, [
    'at first: 25px 70px 50px, 5 left',
    'without the upper one: 20px 70px 50px, 4 left',
    'without the one of the style: 20px 10px 50px, 3 left',
    'the last one finished: 20px 10px 40px, 2 left',
    'the one that holds finished: 20px 10px 40px, 2 left',
    'without the lower one: 10px 10px 40px, 1 left',
    'the script ends',
    'over is rejected', 'own is rejected', 'last is finished', 'held is finished', 'under is rejected',
    'cancel over', 'cancel own', 'animationcancel b', 'finish last', 'finish held', 'cancel under', 'a timer after them',
    'nothing is left: 10px 10px 10px, 0 left',
    'one plays again: 20px 10px 10px, 1 left',
    'and is cancelled: 10px 10px 10px, 0 left',
    'cancel held', 'cancel under',
  ]);

  // Four times as many take about four times as long, not sixteen. The best
  // of three, so that a pause elsewhere doesn't count.
  const time = async (method, count) => {
    let best = Infinity;
    for (let i = 0; i < 3; i++) best = Math.min(best, await page.evaluate(async ([method, count]) => {
      document.body.innerHTML = '<p>row</p>'.repeat(count);
      const all = [...document.body.children].map(e => e.animate({opacity: [0, 1]}, 60000));
      document.body.offsetTop;
      await new Promise(requestAnimationFrame);
      await new Promise(done => setTimeout(done, 0));
      const start = performance.now();
      for (const animation of all) animation[method]();
      return performance.now() - start;
    }, [method, count]));
    return best;
  };
  for (const method of ['cancel', 'finish']) {
    const few = await time(method, 200), many = await time(method, 800);
    console.log(`${method}: ${few.toFixed(1)} ms for 200, ${many.toFixed(1)} ms for 800`);
    assert.ok(many < 10 * Math.max(few, 3), `to ${method} 800 animations takes ${many} ms, 200 take ${few} ms`);
  }
  console.log('ok animation cancels');
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
