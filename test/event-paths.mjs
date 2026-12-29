// Who hears an event, in which order and with what in its path: for plain trees,
// where ancestors that can't hear it are passed by, and for shadow trees.
// KS_HOST names a native host; without it the Node host runs. --chromium runs
// the same checks in Chromium.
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
let browser;
try {
  if (reference) browser = await chromium.launch({executablePath: process.env.CHROMIUM});
  else {
    const [line] = await once(host.stdout, 'data');
    browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  }
  const page = await browser.newPage();
  // a > b > c > d, and a log of who heard what.
  const heard = async (f, html = '<div id=a><div id=b><div id=c><div id=d></div></div></div></div>') => {
    await page.setContent(`<!doctype html><body>${html}`);
    return page.evaluate(f => {
      window.log = [];
      window.name_ = t => t === window ? 'window' : t === document ? 'document' : t === null ? 'null' : t.id || t.localName || t.nodeName;
      window.hear = (t, more = () => {}, type = 'q', options = undefined) => t.addEventListener(type, e => {
        log.push(`${name_(t)}${e.eventPhase}`);
        more(e);
      }, options);
      window.send = (t, type = 'q', init = {bubbles: true}) => t.dispatchEvent(new Event(type, init));
      window.path = e => log.push(e.composedPath().map(name_).join('>'));
      (0, eval)(`(${f})`)();
      return log.join(' ');
    }, String(f));
  };
  const all = 'd>c>b>a>body>html>document>window';

  assert.equal(await heard(() => {
    for (const t of [window, document, b, d]) { hear(t); hear(t, undefined, 'q', true); }
    send(d);
    log.push('|');
    send(d, 'q', {bubbles: false});
  }), 'window1 document1 b1 d2 d2 b3 document3 window3 | window1 document1 b1 d2 d2', 'capture, target and bubble');
  assert.equal(await heard(() => { hear(b, path); send(d); }), `b3 ${all}`, 'the path has those who listen to nothing');
  assert.equal(await heard(() => { hear(document, path, 'load'); send(d, 'load'); send(document, 'load'); }),
    'document3 d>c>b>a>body>html>document document2 document', 'load stays out of the window');
  assert.equal(await heard(() => {
    hear(d, () => { hear(b); hear(c, undefined, 'q', true); c.setAttribute('onclick', ''); hear(window); });
    send(d);
  }), 'd2 b3 window3', 'listeners that are added on the way');
  assert.equal(await heard(() => {
    hear(d, () => { a.setAttribute('onclick', 'log.push("inline")'); b.onclick = () => log.push('property'); }, 'click');
    send(d, 'click');
  }), 'd2 property inline', 'handlers that are added on the way');
  assert.equal(await heard(() => {
    const stop = new AbortController(), gone = () => log.push('gone');
    b.addEventListener('q', gone); c.addEventListener('q', gone, {signal: stop.signal});
    hear(d, () => { b.removeEventListener('q', gone); stop.abort(); }, 'q', {once: true});
    hear(a);
    send(d); send(d);
  }), 'd2 a3 a3', 'listeners that are removed on the way');
  assert.equal(await heard(() => {
    hear(d, e => { document.body.append(d); a.remove(); path(e); });
    hear(b); hear(document);
    send(d);
  }), `d2 ${all} b3 document3`, 'the path stays when the tree changes');
  assert.equal(await heard(() => {
    hear(a, e => e.stopPropagation(), 'x', true); hear(a, undefined, 'x', true); hear(d, undefined, 'x');
    send(d, 'x');
    log.push('|');
    hear(d, e => e.stopImmediatePropagation()); hear(d); hear(a);
    send(d);
    log.push('|');
    hear(b, e => e.stopPropagation(), 'y'); hear(a, undefined, 'y');
    send(d, 'y');
  }), 'a1 a1 | d2 | b3', 'stopping at each stage');
  assert.equal(await heard(() => {
    const top = document.createElement('i'), low = top.appendChild(document.createElement('u'));
    hear(top, path); hear(window);
    send(low);
  }), 'i3 u>i', 'a detached tree');
  assert.equal(await heard(() => {
    hear(window, () => log.push('target ' + name_(event.target)));
    const e = new Event('q', {bubbles: true});
    d.dispatchEvent(e);
    log.push(name_(e.target), String(e.currentTarget), e.eventPhase, e.composedPath().length);
  }), 'window3 target d d null 0 0', 'what is left after it');
  assert.equal(await heard(() => {
    const root = b.attachShadow({mode: 'closed'}), slot = root.appendChild(document.createElement('slot'));
    slot.id = 's';
    hear(slot, e => log.push(name_(e.target), String(e.composedPath().length))); hear(a, path); hear(d, path);
    send(d);
  }), `d2 ${all} s3 d 10 a3 ${all}`, 'a closed root and its slot');
  // Trees without shadows next to them take the short way too.
  assert.equal(await heard(() => {
    const other = document.body.appendChild(document.createElement('p')), inner = other.attachShadow({mode: 'open'}).appendChild(document.createElement('em'));
    hear(d, e => log.push(e.relatedTarget ? name_(e.relatedTarget) : 'none')); hear(a, path);
    d.dispatchEvent(new MouseEvent('q', {bubbles: true, composed: true, relatedTarget: inner}));
    send(d);
  }), `d2 p a3 ${all} d2 none a3 ${all}`, 'a related target from a shadow tree');
  assert.equal(await heard(() => {
    hear(document, e => log.push(name_(e.target)), 'click');
    const form = document.querySelector('form');
    form.onsubmit = e => { log.push('submit'); e.preventDefault(); };
    document.querySelector('label b').click(); log.push(document.querySelector('input').checked);
    document.querySelector('button').firstChild.click();
  }, '<form><label><b>x</b><input type=checkbox></label><button><i>go</i></button></form>'),
  'document3 b document3 input true document3 i submit', 'activation of what is around the target');
  await page.setContent('<!doctype html><body><p id=p><button id=off disabled><i id=i>no</i></button>');
  await page.evaluate(() => { window.log = []; for (const t of [i, off, p]) t.addEventListener('mousedown', e => log.push(t.id)); });
  const at = await page.evaluate(() => { const r = i.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
  await page.mouse.click(...at);
  const trusted = await page.evaluate(() => log.splice(0).join(' '));
  assert.ok(!/off|p/.test(trusted), `a disabled button heard a press: ${trusted}`);
  assert.equal(await page.evaluate(() => { i.dispatchEvent(new MouseEvent('mousedown', {bubbles: true})); return log.join(' '); }), 'i off p', 'one made by a script');

  // 400 ancestors that hear nothing cost next to nothing. They took seconds.
  const took = await page.evaluate(() => {
    let e = document.body;
    for (let k = 0; k < 400; k++) e = e.appendChild(document.createElement('div'));
    let count = 0;
    document.addEventListener('q', () => count++);
    const start = performance.now();
    for (let k = 0; k < 500; k++) e.dispatchEvent(new Event('q', {bubbles: true}));
    return count === 500 ? performance.now() - start : NaN;
  });
  console.log(`500 events under 400 ancestors: ${took.toFixed(1)} ms`);
  assert.ok(took < 1000, `500 events took ${took} ms`);
  console.log('ok event paths');
} finally {
  if (reference) await browser?.close();
  else {
    host.kill();
    await Promise.race([exited, delay(2000)]);
    if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
  }
}
process.exit();
