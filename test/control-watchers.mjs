// React watches a control through an accessor of its own on the element and fires
// onChange if the state is no longer what that accessor last saw. What a user does
// must therefore reach the control without going through it.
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
try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  await page.setContent(`<!doctype html>
    <label id=label><input id=box type=checkbox>Box</label>
    <input id=one type=radio name=g checked><input id=two type=radio name=g>
    <input id=range type=range value=50><input id=number type=number value=5>
    <input id=text><textarea id=area></textarea>`);
  await page.evaluate(() => {
    window.writes = [];
    for (const e of document.querySelectorAll('input, textarea'))
      for (const name of ['checked', 'indeterminate', 'value']) {
        const own = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), name);
        if (own) Object.defineProperty(e, name, {configurable: true, get() { return own.get.call(this); },
          set(v) { writes.push(e.id + '.' + name); own.set.call(this, v); }});
      }
  });
  const cancel = id => page.evaluate(id => {
    const e = document.getElementById(id);
    e.addEventListener('click', event => event.preventDefault(), {once: true});
    e.click();
  }, id);
  const state = () => page.evaluate(() => [box.checked, box.indeterminate, one.checked, two.checked, range.value, number.value, text.value, area.value].join());
  // [what the user does, the state after it]
  for (const [what, act, after] of [
    ['a click', () => page.click('#box'), 'true,false,true,false,50,5,,'],
    ['a click on the label', () => page.click('#label', {position: {x: 30, y: 8}}), 'false,false,true,false,50,5,,'],
    ['the space key', () => page.press('#box', ' '), 'true,false,true,false,50,5,,'],
    ['click()', () => page.evaluate(() => box.click()), 'false,false,true,false,50,5,,'],
    ['a cancelled click', () => cancel('box'), 'false,false,true,false,50,5,,'],
    ['a click on a radio button', () => page.click('#two'), 'false,false,false,true,50,5,,'],
    ['a cancelled click on a radio button', () => cancel('one'), 'false,false,false,true,50,5,,'],
    ['an arrow key on a radio button', () => page.press('#two', 'ArrowUp'), 'false,false,true,false,50,5,,'],
    ['an arrow key on a slider', () => page.press('#range', 'ArrowRight'), 'false,false,true,false,51,5,,'],
    ['the end key on a slider', () => page.press('#range', 'End'), 'false,false,true,false,100,5,,'],
    ['a click on a slider', () => page.click('#range', {position: {x: 1, y: 8}}), 'false,false,true,false,0,5,,'],
    ['an arrow key on a number', () => page.press('#number', 'ArrowUp'), 'false,false,true,false,0,6,,'],
    ['typing', () => page.locator('#text').pressSequentially('ab'), 'false,false,true,false,0,6,ab,'],
    ['typing in a text area', () => page.locator('#area').pressSequentially('c'), 'false,false,true,false,0,6,ab,c'],
  ]) {
    await act();
    assert.equal(await state(), after, `${what}: the state after it`);
    assert.deepEqual(await page.evaluate(() => writes.splice(0)), [], `${what} went through the page's accessor`);
  }
  // A script's own write still does.
  await page.evaluate(() => { box.checked = true; });
  assert.deepEqual(await page.evaluate(() => writes.splice(0)), ['box.checked']);
  await browser.close();
  console.log('control watchers: ok');
} finally {
  host.kill();
  await exited;
}
