// Many elements that start the same transitions at once, as when a page changes
// its theme: what they show, what they tell, how they turn back, and their cost.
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
    document.head.innerHTML = `<style>
      p { color: rgb(0, 0, 0); background-color: rgb(200, 200, 200); transition: color 1000s linear, background-color 500s linear 100s }
      .dark p { color: rgb(200, 100, 0); background-color: rgb(0, 0, 0) }
      .dark #other { color: rgb(100, 100, 100) }
      #slow { transition-duration: 2000s }
      #early { transition-delay: -500s }
      #half { transition-timing-function: steps(1) }
      #size { transition: width 1000s linear; width: 100px }
      .dark #size { width: calc(50% + 100px) }
    </style>`;
    document.body.innerHTML = '<p id=one></p><p id=two></p><p id=other></p><p id=slow></p><p id=early></p><p id=half></p><section style="width: 400px"><p id=size></p></section>';
    const log = [], all = [...document.querySelectorAll('p')];
    const see = what => log.push(what, ...all.map(e => {
      const style = getComputedStyle(e);
      return `  ${e.id}: ${e.id === 'size' ? style.width : style.color + ' ' + style.backgroundColor}`;
    }));
    const running = e => e.getAnimations().map(a => `${a.transitionProperty} ${a.effect.getTiming().duration / 1000} ${a.effect.getTiming().delay / 1000} ${a.effect.getTiming().easing}`).join(', ');
    // All stand still at a given time, so that nothing depends on the clock.
    const at = time => { for (const a of document.getAnimations()) { a.pause(); a.currentTime = time * 1000; } };
    const events = [];
    for (const type of ['transitionrun', 'transitionstart', 'transitioncancel', 'transitionend'])
      document.addEventListener(type, e => events.push(`${type} ${e.target.id} ${e.propertyName} ${Math.round(e.elapsedTime)}`));
    const told = async what => {
      await new Promise(requestAnimationFrame);
      await new Promise(done => setTimeout(done, 50));
      // Those of one moment have no order that matters here.
      log.push(what, ...events.splice(0).sort().map(e => '  ' + e));
    };
    see('before');
    document.body.className = 'dark';
    document.body.offsetTop;
    for (const e of all) log.push(`${e.id} runs ${running(e)}`);
    await told('events of the start');
    at(250); see('after 250 s');
    await told('events after 250 s');
    // One of the equal ones changes. The others stay what they are.
    const find = e => e.getAnimations().find(a => a.transitionProperty === 'color'), mine = find(two);
    mine.effect.updateTiming({duration: 2000000});
    see('two has another duration');
    mine.effect.setKeyframes({color: ['rgb(0, 0, 0)', 'rgb(0, 0, 80)']});
    see('two has other frames');
    log.push('frames of one: ' + find(one).effect.getKeyframes().map(f => f.color).join(' to '));
    mine.effect.updateTiming({duration: 1000000});
    mine.finish();
    see('two has ended');
    await told('events of its end');
    for (const a of document.getAnimations()) a.play();
    document.body.className = '';
    document.body.offsetTop;
    // On its way back each takes as long as it took to come here.
    for (const e of all) log.push(`${e.id} goes back in ${e.getAnimations().map(a => `${a.transitionProperty} ${(a.effect.getTiming().duration / 1000).toFixed(0)}`).join(', ')}`);
    await told('events of the way back');
    for (const a of document.getAnimations()) a.finish();
    see('at the end');
    await told('events of the end');
    log.push(`${document.getAnimations().length} left`);
    return log;
  });
  assert.deepEqual(log, [
    "before",
    "  one: rgb(0, 0, 0) rgb(200, 200, 200)",
    "  two: rgb(0, 0, 0) rgb(200, 200, 200)",
    "  other: rgb(0, 0, 0) rgb(200, 200, 200)",
    "  slow: rgb(0, 0, 0) rgb(200, 200, 200)",
    "  early: rgb(0, 0, 0) rgb(200, 200, 200)",
    "  half: rgb(0, 0, 0) rgb(200, 200, 200)",
    "  size: 100px",
    "one runs background-color 500 100 linear, color 1000 0 linear",
    "two runs background-color 500 100 linear, color 1000 0 linear",
    "other runs background-color 500 100 linear, color 1000 0 linear",
    "slow runs background-color 2000 100 linear, color 2000 0 linear",
    "early runs color 1000 -500 linear",
    "half runs background-color 500 100 steps(1), color 1000 0 steps(1)",
    "size runs width 1000 0 linear",
    "events of the start",
    "  transitionrun early color 500",
    "  transitionrun half background-color 0",
    "  transitionrun half color 0",
    "  transitionrun one background-color 0",
    "  transitionrun one color 0",
    "  transitionrun other background-color 0",
    "  transitionrun other color 0",
    "  transitionrun size width 0",
    "  transitionrun slow background-color 0",
    "  transitionrun slow color 0",
    "  transitionrun two background-color 0",
    "  transitionrun two color 0",
    "  transitionstart early color 500",
    "  transitionstart half color 0",
    "  transitionstart one color 0",
    "  transitionstart other color 0",
    "  transitionstart size width 0",
    "  transitionstart slow color 0",
    "  transitionstart two color 0",
    "after 250 s",
    "  one: rgb(50, 25, 0) rgb(140, 140, 140)",
    "  two: rgb(50, 25, 0) rgb(140, 140, 140)",
    "  other: rgb(25, 25, 25) rgb(140, 140, 140)",
    "  slow: rgb(25, 13, 0) rgb(185, 185, 185)",
    "  early: rgb(150, 75, 0) rgb(0, 0, 0)",
    "  half: rgb(0, 0, 0) rgb(200, 200, 200)",
    "  size: 150px",
    "events after 250 s",
    "  transitionstart half background-color 0",
    "  transitionstart one background-color 0",
    "  transitionstart other background-color 0",
    "  transitionstart slow background-color 0",
    "  transitionstart two background-color 0",
    "two has another duration",
    "  one: rgb(50, 25, 0) rgb(140, 140, 140)",
    "  two: rgb(25, 13, 0) rgb(140, 140, 140)",
    "  other: rgb(25, 25, 25) rgb(140, 140, 140)",
    "  slow: rgb(25, 13, 0) rgb(185, 185, 185)",
    "  early: rgb(150, 75, 0) rgb(0, 0, 0)",
    "  half: rgb(0, 0, 0) rgb(200, 200, 200)",
    "  size: 150px",
    "two has other frames",
    "  one: rgb(50, 25, 0) rgb(140, 140, 140)",
    "  two: rgb(0, 0, 10) rgb(140, 140, 140)",
    "  other: rgb(25, 25, 25) rgb(140, 140, 140)",
    "  slow: rgb(25, 13, 0) rgb(185, 185, 185)",
    "  early: rgb(150, 75, 0) rgb(0, 0, 0)",
    "  half: rgb(0, 0, 0) rgb(200, 200, 200)",
    "  size: 150px",
    "frames of one: rgb(0, 0, 0) to rgb(200, 100, 0)",
    "two has ended",
    "  one: rgb(50, 25, 0) rgb(140, 140, 140)",
    "  two: rgb(200, 100, 0) rgb(140, 140, 140)",
    "  other: rgb(25, 25, 25) rgb(140, 140, 140)",
    "  slow: rgb(25, 13, 0) rgb(185, 185, 185)",
    "  early: rgb(150, 75, 0) rgb(0, 0, 0)",
    "  half: rgb(0, 0, 0) rgb(200, 200, 200)",
    "  size: 150px",
    "events of its end",
    "  transitionend two color 1000",
    "one goes back in background-color 150, color 250",
    "two goes back in background-color 150, color 1000",
    "other goes back in background-color 150, color 250",
    "slow goes back in background-color 150, color 250",
    "early goes back in color 750",
    "half goes back in ",
    "size goes back in width 250",
    "events of the way back",
    "  transitioncancel early color 750",
    "  transitioncancel half background-color 150",
    "  transitioncancel half color 250",
    "  transitioncancel one background-color 150",
    "  transitioncancel one color 250",
    "  transitioncancel other background-color 150",
    "  transitioncancel other color 250",
    "  transitioncancel size width 250",
    "  transitioncancel slow background-color 150",
    "  transitioncancel slow color 250",
    "  transitioncancel two background-color 150",
    "  transitionrun early color 375",
    "  transitionrun one background-color 0",
    "  transitionrun one color 0",
    "  transitionrun other background-color 0",
    "  transitionrun other color 0",
    "  transitionrun size width 0",
    "  transitionrun slow background-color 0",
    "  transitionrun slow color 0",
    "  transitionrun two background-color 0",
    "  transitionrun two color 0",
    "  transitionstart early color 375",
    "  transitionstart one color 0",
    "  transitionstart other color 0",
    "  transitionstart size width 0",
    "  transitionstart slow color 0",
    "  transitionstart two color 0",
    "at the end",
    "  one: rgb(0, 0, 0) rgb(200, 200, 200)",
    "  two: rgb(0, 0, 0) rgb(200, 200, 200)",
    "  other: rgb(0, 0, 0) rgb(200, 200, 200)",
    "  slow: rgb(0, 0, 0) rgb(200, 200, 200)",
    "  early: rgb(0, 0, 0) rgb(200, 200, 200)",
    "  half: rgb(0, 0, 0) rgb(200, 200, 200)",
    "  size: 100px",
    "events of the end",
    "  transitionend early color 750",
    "  transitionend one background-color 150",
    "  transitionend one color 250",
    "  transitionend other background-color 150",
    "  transitionend other color 250",
    "  transitionend size width 250",
    "  transitionend slow background-color 150",
    "  transitionend slow color 250",
    "  transitionend two background-color 150",
    "  transitionend two color 1000",
    "  transitionstart one background-color 0",
    "  transitionstart other background-color 0",
    "  transitionstart slow background-color 0",
    "  transitionstart two background-color 0",
    "0 left",
  ]);

  // Animations elsewhere on the page don't make it slower. The best of three, so
  // that a pause elsewhere doesn't count.
  const times = await page.evaluate(async () => {
    document.head.innerHTML = `<style>
      b { color: rgb(20, 20, 20); background-color: rgb(250, 250, 250); transition: color 100s, background-color 100s }
      .dark b { color: rgb(240, 240, 240); background-color: rgb(30, 30, 30) }
    </style>`;
    const pause = async () => { await new Promise(requestAnimationFrame); await new Promise(done => setTimeout(done, 0)); };
    const time = async others => {
      let there = Infinity, back = Infinity;
      for (let i = 0; i < 3; i++) {
        document.body.className = '';
        document.body.innerHTML = '<b>go</b>'.repeat(300) + '<i>go</i>'.repeat(others);
        const moving = [...document.querySelectorAll('i')].map(e => e.animate({opacity: [0, 1]}, 100000));
        document.body.offsetTop;
        await pause();
        let start = performance.now();
        document.body.className = 'dark';
        document.body.offsetTop;
        there = Math.min(there, performance.now() - start);
        await pause();
        start = performance.now();
        document.body.className = '';
        document.body.offsetTop;
        back = Math.min(back, performance.now() - start);
        for (const animation of moving) animation.cancel();
      }
      return [there, back];
    };
    return [await time(0), await time(1500)];
  });
  const [alone, among] = times.map(([there, back]) => there + back);
  console.log(`${alone.toFixed(0)} ms for a theme and back, ${among.toFixed(0)} ms among 1500 animations`);
  assert.ok(among < 4 * Math.max(alone, 20), `a theme takes ${among} ms among 1500 animations, ${alone} ms alone`);
  console.log('ok theme transitions');
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
