// What an earlier answer or an earlier line is kept for: declarations beside the one
// that is written, the letters of an SVG text, features of fonts, neighbours with the
// same transitions. What pages read after each change, and that a step does not cost
// more with everything around it. Times are only compared within one page.
// KS_HOST names a native host; without it the Node host runs. --chromium checks
// the expected results themselves.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const reference = process.argv.includes('--chromium');
const native = process.env.KS_HOST;
const host = reference ? null : spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = host && once(host, 'exit');

const checks = {
  // Shorthands with a line of their own beside longhands that are written alone.
  declarations: [() => {
    const e = document.body.appendChild(document.createElement('div')), s = e.style, seen = [];
    s.cssText = 'margin: 1px 2px 3px 4px; padding: 1px; color: red; overflow: hidden; opacity: 1; width: 1px; top: 1px';
    const put = (name, value, priority = '') => {
      s.setProperty(name, value, priority);
      if (e.getAttribute('style') !== s.cssText || e.cloneNode().style.cssText !== s.cssText) seen.push('not the same text');
      seen.push(s.cssText.replace('color: red; overflow: hidden; opacity: 1; ', '… '));
    };
    put('width', '2px'); put('margin-left', '2px'); put('margin', '5px'); put('margin-top', 'auto', 'important');
    put('margin-top', '6px'); put('padding-left', ''); put('padding-left', '1px'); put('padding', '2px', 'important');
    put('width', '3px'); put('margin', 'inherit'); put('margin-top', '1px'); put('margin', '7px'); put('height', '4px'); put('width', '5px');
    return seen;
  }, [
    'margin: 1px 2px 3px 4px; padding: 1px; … width: 2px; top: 1px;',
    'margin: 1px 2px 3px; padding: 1px; … width: 2px; top: 1px;',
    'margin: 5px; padding: 1px; … width: 2px; top: 1px;',
    'margin-top: auto !important; margin-right: 5px; margin-bottom: 5px; margin-left: 5px; padding: 1px; … width: 2px; top: 1px;',
    'margin: 6px 5px 5px; padding: 1px; … width: 2px; top: 1px;',
    'margin: 6px 5px 5px; padding-top: 1px; padding-right: 1px; padding-bottom: 1px; … width: 2px; top: 1px;',
    'margin: 6px 5px 5px; padding: 1px; … width: 2px; top: 1px;',
    'margin: 6px 5px 5px; padding: 2px !important; … width: 2px; top: 1px;',
    'margin: 6px 5px 5px; padding: 2px !important; … width: 3px; top: 1px;',
    'margin: inherit; padding: 2px !important; … width: 3px; top: 1px;',
    'margin-top: 1px; margin-right: inherit; margin-bottom: inherit; margin-left: inherit; padding: 2px !important; … width: 3px; top: 1px;',
    'margin: 7px; padding: 2px !important; … width: 3px; top: 1px;',
    'margin: 7px; padding: 2px !important; … width: 3px; top: 1px; height: 4px;',
    'margin: 7px; padding: 2px !important; … width: 5px; top: 1px; height: 4px;',
  ]],
  // After each change the letters are where a text made that way has them.
  letters: [() => {
    const style = document.head.appendChild(document.createElement('style'));
    style.textContent = '.big { font-size: 40px }';
    document.body.innerHTML = '<svg width=600 height=100><text id=t x=0 y=20>abc<tspan>def</tspan></text><text id=u x=9 y=40>xyz</text></svg>';
    const seen = [], span = t.querySelector('tspan');
    const places = e => Array.from({length: e ? e.getNumberOfChars() : 0}, (_, i) => e.getStartPositionOfChar(i).x + ' ' + e.getEndPositionOfChar(i).y).join();
    const step = (what, change) => {
      // The text is the last one asked for before the change and the first after it.
      const was = [places(span), places(t)].reverse().join('');
      change();
      const now = places(t), inner = places(span), fresh = document.querySelector('svg').cloneNode(true);
      document.body.append(fresh);
      const same = places(fresh.querySelector('text')) === now && places(fresh.querySelector('tspan')) === inner;
      fresh.remove();
      seen.push(`${what}: ${was === now + inner ? 'stays' : 'moves'}, ${same ? 'right' : 'wrong'}`);
    };
    step('nothing', () => {});
    step('x', () => t.setAttribute('x', 30));
    step('text', () => { t.firstChild.data = 'mmmm'; });
    step('class', () => t.classList.add('big'));
    step('rule', () => { style.sheet.cssRules[0].style.fontSize = '30px'; });
    step('inline', () => { span.style.letterSpacing = '5px'; });
    step('another text', () => { u.textContent = 'x'; places(u); });
    step('no more', () => { span.remove(); });
    step('hidden', () => { t.style.display = 'none'; });
    return seen;
  }, ['nothing: stays, right', 'x: moves, right', 'text: moves, right', 'class: moves, right', 'rule: moves, right',
    'inline: moves, right', 'another text: stays, right', 'no more: moves, right', 'hidden: moves, right']],
  // A style that asks for a feature of its font may come at any time, and go again.
  fontFeatures: [() => {
    document.head.innerHTML = '';
    document.body.innerHTML = '<p style="float:left"><span>some text</span> and more</p><p style="float:left;--a:1;--b:2">other</p>';
    const [p, q] = document.querySelectorAll('p'), width = () => p.getBoundingClientRect().width, seen = [], plain = width();
    for (let i = 0; i < 3; i++) { q.style.width = 50 + i + 'px'; q.offsetWidth; }
    p.firstChild.style.fontVariantCaps = 'small-caps';
    const caps = width(), fresh = document.body.appendChild(p.cloneNode(true));
    seen.push(caps !== plain, fresh.getBoundingClientRect().width === caps);
    fresh.remove();
    q.style.width = '60px';
    seen.push(width() === caps);
    p.firstChild.style.fontVariantCaps = '';
    seen.push(width() === plain);
    const sheet = document.head.appendChild(document.createElement('style'));
    sheet.textContent = 'span { font: small-caps 1em serif }';
    seen.push(width() === caps);
    sheet.remove();
    seen.push(width() === plain);
    return seen;
  }, [true, true, true, true, true, true]],
  // Neighbours whose transitions only seem to be the same.
  neighbours: [async () => {
    document.head.innerHTML = `<style>i { display: block; transition: margin-inline-start 100s linear; margin: 0 }
      .rtl { direction: rtl } .late { transition-delay: 50s } .long { transition-duration: 200s } .none { transition-property: color }
      .on i { margin-left: 100px; margin-right: 100px } @keyframes turn { to { rotate: 1turn } } #turns { animation: turn 1s infinite }</style>`;
    document.body.innerHTML = '<b id=turns></b>' + ['', '', 'rtl', '', 'late', 'late', 'long', 'none', ''].map(c => `<i class="${c}"></i>`).join('');
    document.body.offsetTop;
    document.body.className = 'on';
    const list = [...document.querySelectorAll('i')];
    const said = e => e.getAnimations().map(a => { const {duration, delay} = a.effect.getTiming(); return `${a.transitionProperty} ${duration / 1000} ${delay / 1000}`; }).join();
    const seen = list.map(said);
    await Promise.all(list.flatMap(e => e.getAnimations()).map(a => a.ready));
    seen.push(list.flatMap(e => e.getAnimations()).every(a => a.playState === 'running' && a.startTime !== null && a.startTime === list[0].getAnimations()[0].startTime));
    for (const e of list) for (const a of e.getAnimations()) { a.pause(); a.currentTime = 100000; }
    seen.push(list.map(e => getComputedStyle(e).marginLeft + ' ' + getComputedStyle(e).marginRight).join());
    return seen;
  }, ['margin-left 100 0', 'margin-left 100 0', 'margin-right 100 0', 'margin-left 100 0', 'margin-left 100 50', 'margin-left 100 50', 'margin-left 200 0', '', 'margin-left 100 0', true,
    '100px 100px,100px 100px,100px 100px,100px 100px,50px 100px,50px 100px,50px 100px,100px 100px,100px 100px']],
};

// [the work with little around it, the same with much, how many times as long it may take].
// They took 27 and 7 times as long when all of it was looked at each time.
const costs = {
  declarations: [`one('')`, `one('margin:1px 2px;padding:1px 2px;border:1px solid red;font:12px serif;background:blue;position:relative;flex:1 2 3px;transform:none')`,
    `for (let i = 0; i < 200; i++) e.style.width = i + 'px'`, 10],
  letters: [`text(100)`, `text(800)`, `for (let i = 0; i < 100; i++) e.getStartPositionOfChar(i).x`, 4],
};
const helpers = `
  const one = css => { document.body.innerHTML = '<div style="' + css + '"></div>'; return document.body.firstChild; };
  const text = n => { document.body.innerHTML = '<svg><text y=20>' + 'ab'.repeat(n / 2) + '</text></svg>'; return document.querySelector('text'); };`;

let failed = 0;
try {
  const browser = reference ? await chromium.launch(process.env.CHROMIUM ? {executablePath: process.env.CHROMIUM} : {})
    : await chromium.connectOverCDP(/ws:\S+/.exec(String((await once(host.stdout, 'data'))[0]))[0]);
  const page = await browser.newPage();
  const report = (name, run) => { try { run(); console.log('ok   ' + name); } catch (error) { failed++; console.log(`FAIL ${name}: ${error.message}`); } };
  for (const [name, [run, expected]] of Object.entries(checks)) {
    await page.setContent('<!doctype html><body></body>');
    const got = await page.evaluate(run);
    report(name, () => assert.deepEqual(got, expected));
  }
  if (!reference) for (const [name, [little, much, work, limit]] of Object.entries(costs)) {
    await page.setContent('<!doctype html><body></body>');
    // The best of many turns, so that other work on the machine does not count.
    const [least, most] = await page.evaluate(`(() => {${helpers}
      const best = [Infinity, Infinity];
      for (let turn = 0; turn < 7; turn++) for (const which of [0, 1]) {
        const e = which ? ${much} : ${little};
        e.getBoundingClientRect();
        const from = performance.now();
        ${work};
        best[which] = Math.min(best[which], performance.now() - from);
      }
      return best;
    })()`);
    report(`cost of ${name}`, () => assert.ok(most < Math.max(least, 0.2) * limit, `${least} ms with little around it, ${most} ms with much`));
  }
  await page.close();
  await browser.close();
} finally {
  if (host) { host.kill(); await Promise.race([exited, delay(3000)]); }
}
process.exit(failed ? 1 : 0);
