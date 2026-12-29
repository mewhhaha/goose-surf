// The focus moves on a page or in a box that is scrolled. The scroll position
// holds on to what is in sight, or to the text that is edited, but the
// page isn't laid out again when the focus moves.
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
  const page = await browser.newPage({viewport: {width: 600, height: 400}});

  // Where the page and the box are scrolled to, after each step. Every step is
  // followed by a frame. Chromium has the same places.
  const rows = '<div style="height:50px">row</div>'.repeat(4);
  const html = `<!doctype html><style>*{margin:0}div{box-sizing:border-box}input,button{height:30px;display:block}</style>
    <div id=top>${rows}${rows}</div><div id=a style="height:100px"><button id=b1>1</button><button id=b2>2</button></div>
    <div id=mid></div><input id=f1><input id=f2 readonly><p id=ed contenteditable style="height:30px">x</p>
    <div id=box style="height:120px;overflow:auto"><div id=in style="height:100px"></div><button id=b3>3</button><div id=gap></div><p id=f3 contenteditable style="height:30px">x</p><div style="height:300px"></div></div>
    <div style="height:2000px"></div>`;
  const focus = id => `document.getElementById("${id}").focus({preventScroll: true})`;
  const grow = (id, by = 40) => `document.getElementById("${id}").insertAdjacentHTML("afterbegin", "<div style='height:${by}px'></div>")`;
  const cases = {
    'above a button': [['scrollTo(0, 420)', focus('b1'), grow('top'), focus('b2'), grow('top'), 'document.activeElement.blur()', grow('top')], [420, 420, 460, 460, 500, 500, 540]],
    'from a button to a field and back': [['scrollTo(0, 420)', focus('b1'), focus('f1'), grow('top'), focus('b1'), grow('top')], [420, 420, 420, 460, 460, 500]],
    'below what is in sight first, before a read-only field': [['scrollTo(0, 420)', focus('f2'), grow('mid')], [420, 420, 420]],
    'the same with rich text, which stays where it is': [['scrollTo(0, 420)', focus('ed'), grow('mid')], [420, 420, 460]],
    'once that has lost the focus': [['scrollTo(0, 420)', focus('ed'), focus('b1'), grow('mid')], [420, 420, 420, 420]],
  };
  for (const [name, [steps, wanted]] of Object.entries(cases)) {
    await page.setContent(html);
    const got = [];
    for (const step of steps) got.push(await page.evaluate(async step => {
      new Function(step)();
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      return Math.round(scrollY);
    }, step));
    assert.deepEqual(got, wanted, name);
  }
  await page.setContent(html);
  const inside = await page.evaluate(({steps}) => {
    const box = document.getElementById('box');
    box.scrollTop = 105;
    return steps.map(step => { new Function(step)(); return box.scrollTop; });
  }, {steps: [focus('b3'), 'document.getElementById("in").style.height = "130px"', focus('f3'), grow('gap')]});
  assert.deepEqual(inside, [105, 135, 135, 175], 'in a box');

  // Sixteen times as many rows don't matter to who has the focus.
  const time = count => page.evaluate(count => {
    document.body.innerHTML = '<style>:focus{outline:2px solid red}</style>' + '<div class=row><span>row</span><b>x</b></div>'.repeat(count) + '<button>1</button><button>2</button><input><input>';
    scrollTo(0, 100);
    const all = document.querySelectorAll('button,input');
    let best = Infinity;
    for (let k = 0; k < 4; k++) {
      const start = performance.now();
      for (let i = 0; i < 20; i++) { all[i % 4].focus({preventScroll: true}); document.body.offsetHeight; }
      best = Math.min(best, performance.now() - start);
    }
    return best;
  }, count);
  const few = await time(250), many = await time(4000);
  console.log(`20 moves: ${few.toFixed(1)} ms with 250 rows, ${many.toFixed(1)} ms with 4000`);
  assert.ok(many < 6 * Math.max(few, 5), `moves beside 4000 rows take ${many} ms, beside 250 ${few} ms`);
  console.log('ok focus scrolled');
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
