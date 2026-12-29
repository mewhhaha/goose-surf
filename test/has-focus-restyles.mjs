// While something has the focus or the pointer, an element that comes or goes
// restyles the whole page only where a :has() that asks for such a state can say
// something else. Each step has to give the styles that a full pass gives.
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
  // What a sheet asks for counts until the page goes, so each gets a new one.
  let page;
  const show = async html => {
    await page?.close();
    page = await browser.newPage();
    await page.setContent('<!doctype html><style>*{margin:0}</style>' + html);
  };
  // Does `work`, and tells which of the elements with an id are red after it.
  // Then a change of the root styles all of them again.
  const red = async (what, work, wanted) => {
    const [now, full] = await page.evaluate(work => {
      const $ = id => document.getElementById(id);
      const make = html => Object.assign(document.createElement('template'), {innerHTML: html}).content.firstChild;
      new Function('$', 'make', work)($, make);
      const read = () => [...document.querySelectorAll('[id]')].filter(e => getComputedStyle(e).color === 'rgb(255, 0, 0)').map(e => e.id).join();
      const now = read();
      document.documentElement.toggleAttribute('data-again');
      return [now, read()];
    }, work);
    assert.equal(now, full, `${what}: like a full pass`);
    assert.equal(now, wanted, what);
  };

  await show(`<style>#a:has(input:focus){color:red}</style><div id=a><span id=s></span><input id=i></div><div id=b></div>`);
  await red('nothing has the focus', '', '');
  await red('the focus comes', '$("i").focus()', 'a,s');
  await red('an element comes beside it', '$("s").append(make("<b id=n>x</b>"))', 'a,s,n');
  await red('an element comes elsewhere', '$("b").append(make("<b><input></b>"))', 'a,s,n');
  await red('an element goes', '$("n").remove()', 'a,s');
  await red('the one with the focus goes', '$("i").remove()', '');
  await red('an insertion that takes the focus', '$("a").append(make("<p><input id=i></p>")); $("i").focus()', 'a,s');
  await red('what holds the focus goes', '$("i").parentNode.remove()', '');
  await red('one that focuses itself', '$("a").append(make("<input id=i autofocus>")); $("i").focus()', 'a,s');
  await red('the focus moves out', '$("b").querySelector("input").focus()', '');
  await red('a move that keeps the focus', '$("a").moveBefore($("b").firstChild, null)', 'a,s');
  await red('and out again', '$("b").moveBefore($("a").lastChild, null)', '');

  const x = '<div id=a><p class=x tabindex=0 id=x></p></div>';
  await show('<style>#a:has(.x:focus .y){color:red}</style>' + x);
  await red('.x:focus .y without .y', '$("x").focus()', '');
  await red('.y comes into it', '$("x").append(make("<b><i class=y></i></b>"))', 'a,x');
  await red('.y goes', '$("x").firstChild.remove()', '');
  await show('<style>#a:has(.x:focus + .y){color:red}</style>' + x);
  await red('.x:focus + .y', '$("x").focus(); $("x").after(make("<i class=y></i>"))', 'a,x');
  await red('something comes between', '$("x").after(make("<u></u>"))', '');
  await red('and goes', '$("x").nextSibling.remove()', 'a,x');
  await show('<style>#a:has(.x:focus:empty){color:red}</style>' + x);
  await red('.x:focus:empty', '$("x").focus()', 'a,x');
  await red('is not empty any more', '$("x").append(make("<u></u>"))', '');
  await show('<style>#a:has(.x:focus-within > .y){color:red}</style>' + x);
  await red(':focus-within > .y', '$("x").append(make("<input>")); $("x").firstChild.focus()', '');
  await red('.y comes beside the focus', '$("x").append(make("<u class=y></u>"))', 'a,x');
  await show('<style>#a:has(.x:is(.z :focus)){color:red}</style><div class=z>' + x + '</div>');
  await red('.z :focus', '$("x").focus()', 'a,x');

  await show(`<style>#a:has(i:hover){color:red} #a i{display:block;width:90px;height:40px}</style><div id=a><div id=in><i>x</i></div></div><div id=b></div>`);
  await page.mouse.move(20, 20);
  await red('the pointer is there', '', 'a,in');
  await red('an element comes elsewhere', '$("b").append(make("<i>x</i>"))', 'a,in');
  await red('what is around the hovered one goes', '$("in").remove()', '');

  // The focus is in a frame, and in a shadow tree.
  await show(`<style>#a:has(iframe:focus-within), #a:has(x-y:focus){color:red}</style><div id=a><p><iframe srcdoc="<input>"></iframe></p></div><div id=b></div>`);
  await red('in a frame', 'document.querySelector("iframe").contentDocument.querySelector("input")?.focus(); $("b").append(make("<u></u>"))',
    await page.evaluate(() => document.querySelector('iframe').matches(':focus-within')) ? 'a' : '');
  await red('the frame goes', '$("a").firstChild.remove()', '');
  await red('in a shadow tree', `$("a").append(make("<p><x-y></x-y></p>"));
    const s = document.querySelector("x-y").attachShadow({mode: "closed"}); s.innerHTML = "<input>"; s.firstChild.focus()`, 'a');
  await red('another element comes', '$("b").append(make("<x-y></x-y>"))', 'a');
  await red('the host goes', '$("a").firstChild.remove()', '');

  // Eight times as many rows elsewhere don't matter to an insertion.
  await show('<style>.field:has(input:focus-visible){outline:1px solid blue}</style>');
  const time = count => page.evaluate(count => {
    document.body.innerHTML = '<div class=field><input></div><p></p>' + '<div>row <b>text</b></div>'.repeat(count);
    const p = document.querySelector('p');
    document.querySelector('input').focus();
    getComputedStyle(p).color;
    let best = Infinity;
    for (let k = 0; k < 5; k++) {
      const start = performance.now();
      for (let i = 0; i < 20; i++) { p.append(document.createElement('i')); getComputedStyle(p).color; }
      best = Math.min(best, performance.now() - start);
    }
    return best;
  }, count);
  const few = await time(1000), many = await time(8000);
  console.log(`20 insertions: ${few.toFixed(1)} ms with 1000 rows, ${many.toFixed(1)} ms with 8000`);
  assert.ok(many < 4 * Math.max(few, 1), `insertions beside 8000 rows take ${many} ms, beside 1000 ${few} ms`);
  console.log('ok :has() of the focus');
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
