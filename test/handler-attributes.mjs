// An on… attribute is a handler only for the events that have one. For others,
// like custom events, it is an attribute like any else.
// KS_HOST names a native host; without it the Node host runs. --chromium compares.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');

let host, exited, browser;
if (process.argv.includes('--chromium')) browser = await chromium.launch({executablePath: process.env.CHROMIUM});
else {
  const native = process.env.KS_HOST;
  host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
    {stdio: ['ignore', 'pipe', 'inherit']});
  exited = once(host, 'exit');
}
try {
  if (host) {
    const [line] = await once(host.stdout, 'data');
    browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  }
  const page = await browser.newPage();
  await page.setContent('<!doctype html><body onfoo="log.push(\'body foo\')"><div id=d></div><svg id=s></svg><math id=m></math>');
  const heard = await page.evaluate(() => {
    window.log = [];
    const out = {}, ask = (el, attribute, type) => {
      log = [];
      el.setAttribute(attribute, `log.push(event.type)`);
      el.dispatchEvent(new Event(type));
      el.removeAttribute(attribute);
      return log.length;
    };
    for (const [attribute, type] of [['onfoo', 'foo'], ['onclick', 'click'], ['onclick', 'Click'], ['onDomContentLoaded', 'DOMContentLoaded'],
      ['onwebkitanimationend', 'webkitAnimationEnd'], ['onwebkitanimationend', 'webkitanimationend'], ['ontouchstart', 'touchstart'],
      ['onfocusin', 'focusin'], ['onbeforecopy', 'beforecopy'], ['onhashchange', 'hashchange'], ['onpagehide', 'pagehide'], ['onscrollend', 'scrollend'],
      ['onload', 'load'], ['onmy-event', 'my-event'], ['onconstructor', 'constructor'], ['on', '']])
      out[`${attribute} ${type}`] = [d, s, m].map(el => ask(el, attribute, type)).join('');
    // Also from markup, on the way up, and beside a listener.
    log = [];
    d.innerHTML = '<p onfoo="log.push(1)" onclick="log.push(2)"><b onfoo="log.push(3)"></b></p>';
    d.addEventListener('foo', () => log.push('listener'));
    d.querySelector('b').dispatchEvent(new Event('foo', {bubbles: true}));
    d.querySelector('b').dispatchEvent(new Event('click', {bubbles: true}));
    out.markup = log.join();
    log = [];
    document.body.setAttribute('onhashchange', 'log.push("window")');
    dispatchEvent(new Event('hashchange'));
    out.body = log.join();
    return out;
  });
  assert.deepEqual(heard, {
    'onfoo foo': '000', 'onclick click': '111', 'onclick Click': '000', 'onDomContentLoaded DOMContentLoaded': '000',
    'onwebkitanimationend webkitAnimationEnd': '111', 'onwebkitanimationend webkitanimationend': '000', 'ontouchstart touchstart': '111',
    'onfocusin focusin': '111', 'onbeforecopy beforecopy': '111', 'onhashchange hashchange': '000', 'onpagehide pagehide': '000', 'onscrollend scrollend': '111',
    'onload load': '111', 'onmy-event my-event': '000', 'onconstructor constructor': '000', 'on ': '000',
    markup: 'listener,2', body: 'window',
  });
  console.log('ok handler attributes');
} finally {
  await browser?.close().catch(() => {});
  host?.kill();
  await Promise.race([exited, delay(5000, undefined, {ref: false})]);
}
