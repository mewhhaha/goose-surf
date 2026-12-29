// The events of transitions and animations reach everybody who listens,
// wherever that is and since when, and cost little when nobody does.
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
const css = `@keyframes fade { to { opacity: .5 } }
  p { transition: color 40ms, opacity 40ms; color: rgb(0, 0, 0) } p.on { color: rgb(200, 0, 0); opacity: .5 }
  i.on { animation: fade 40ms }`;
try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  const heard = work => page.evaluate(async ([css, work]) => {
    document.head.innerHTML = `<style>${css}</style>`;
    document.body.innerHTML = '<main><p id=p>text</p><i id=i>text</i></main>';
    const log = window.log = [], main = document.querySelector('main');
    const name = t => t === window ? 'window' : t === document ? 'document' : t.id || t.localName || 'root';
    const say = window.say = e => log.push(`${e.type} ${e.propertyName ?? e.animationName} ${name(e.target)} at ${name(e.currentTarget)}`);
    const wait = ms => new Promise(done => setTimeout(done, ms));
    // Starts them all, and the events are not sent yet.
    const start = (...all) => { for (const e of all) e.offsetTop; for (const e of all) e.className = 'on'; for (const e of all) getComputedStyle(e).color; };
    await new Function('p', 'i', 'main', 'log', 'say', 'start', 'wait', 'css', `return (${work})()`)(p, i, main, log, say, start, wait, css);
    await wait(150);
    return log.splice(0);
  }, [css, String(work)]);

  const color = (type, at, target = 'p') => `${type} color ${target} at ${at}`, both = (type, at, target = 'p') => [color(type, at, target), `${type} opacity ${target} at ${at}`];
  const cases = {
    'a listener on the window': [() => { addEventListener('transitionend', say, {once: true}); start(p); }, [color('transitionend', 'window')]],
    'a listener on an ancestor that captures': [() => { main.addEventListener('transitionrun', say, true); start(p); }, both('transitionrun', 'main')],
    'an attribute': [() => { main.setAttribute('ontransitionend', 'say(event)'); start(p); }, both('transitionend', 'main')],
    'an attribute with the old name': [() => { main.setAttribute('onwebkittransitionend', 'say(event)'); start(p); }, both('webkitTransitionEnd', 'main')],
    'a property': [() => { p.ontransitionstart = say; start(p); }, both('transitionstart', 'p')],
    'the old name of an animation event': [() => { main.addEventListener('webkitAnimationEnd', say); start(i); }, ['webkitAnimationEnd fade i at main']],
    'some types only, in the usual order': [() => { for (const type of ['transitionrun', 'transitionstart']) p.addEventListener(type, say); start(p); },
      [color('transitionrun', 'p'), color('transitionstart', 'p'), 'transitionrun opacity p at p', 'transitionstart opacity p at p']],
    'a listener that comes between the start and the events': [() => { start(p); main.addEventListener('transitionrun', say); }, both('transitionrun', 'main')],
    'a listener that another listener adds': [() => {
      const q = p.cloneNode(true);
      q.id = 'q';
      main.append(q);
      p.addEventListener('transitionrun', () => q.addEventListener('transitionrun', say), {once: true});
      start(p, q);
    }, both('transitionrun', 'q', 'q')],
    'a listener that is gone': [() => { p.addEventListener('transitionend', say); start(p); p.removeEventListener('transitionend', say); }, []],
    'a cancelled transition': [async () => { p.addEventListener('transitioncancel', say); start(p); await wait(0); p.style.display = 'none'; p.offsetTop; }, both('transitioncancel', 'p')],
    // The path of an event ends at the root of its own tree, but goes on from
    // a slot to the host.
    'a shadow tree and what is in its slot': [() => {
      const host = document.createElement('section'), root = host.attachShadow({mode: 'closed'});
      root.innerHTML = `<style>${css}</style><p id=inner>text</p><div><slot></slot></div>`;
      main.append(host);
      host.append(p);
      const inner = root.getElementById('inner');
      host.addEventListener('transitionend', say);
      root.addEventListener('transitionrun', say);
      start(inner, p);
    }, [color('transitionrun', 'root', 'inner'), 'transitionrun opacity inner at root', ...both('transitionrun', 'root'), ...both('transitionend', 'section')].sort()],
    'a drawing that waits for one': [async () => {
      main.insertAdjacentHTML('beforeend', '<svg><rect id=r width=1 height=1><set attributeName=width to=9 begin=p.transitionend fill=freeze /></rect></svg>');
      start(p);
      await wait(150);
      log.push(`width ${main.querySelector('rect').width.animVal.value}`);
    }, ['width 9']],
    'an element in a frame': [async () => {
      const frame = document.createElement('iframe');
      main.append(frame);
      frame.contentDocument.body.innerHTML = `<style>${css}</style><p id=framed>text</p>`;
      const framed = frame.contentDocument.getElementById('framed');
      frame.contentDocument.body.addEventListener('transitionend', say);
      start(framed);
    }, both('transitionend', 'body', 'framed')],
  };
  for (const [name, [work, wanted]] of Object.entries(cases)) {
    const got = await heard(work);
    assert.deepEqual(name.startsWith('a shadow') ? got.sort() : got, wanted, name);
  }

  // Starts 1,800 transitions. The best of three, so that a pause elsewhere
  // doesn't count.
  const time = async listen => {
    let best = Infinity;
    for (let i = 0; i < 3; i++) best = Math.min(best, await page.evaluate(async listen => {
      document.head.innerHTML = '<style>b { transition: color 9s, background-color 9s, border-color 9s; color: #222 } .dark b { color: #eee; background-color: #222; border-color: #555 }</style>';
      document.body.className = '';
      document.body.innerHTML = '<b>text</b>'.repeat(300);
      if (listen) for (const type of ['transitionrun', 'transitionstart']) document.body.addEventListener(type, () => {});
      document.body.offsetTop;
      const start = performance.now();
      document.body.className = 'dark';
      document.body.offsetTop;
      await new Promise(done => setTimeout(done, 0));
      return performance.now() - start;
    }, listen));
    return best;
  };
  const silent = await time(false), loud = await time(true);
  console.log(`1,800 transitions start in ${silent.toFixed(1)} ms, with listeners in ${loud.toFixed(1)} ms`);
  assert.ok(silent < .7 * loud, `transitions that nobody listens to take ${silent} ms, with listeners ${loud} ms`);
  console.log('ok transition events');
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
