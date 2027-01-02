// Count exits from compiled code. An exit can get costlier at the same count
// (see tools/count-script-work.py). The engine answers some calls itself. That
// stops without a visible change when a getter or method it knows gets wrapped,
// as `document` once was, and then each call runs functions of the prelude.
// KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const {chromium} = createRequire(process.env.KITESURF_TEST_DEPS ? process.env.KITESURF_TEST_DEPS + '/' : new URL('../examples/', import.meta.url))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : [fileURLToPath(new URL('../host/ks-serve.mjs', import.meta.url))]), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});

// How many steps outside of the engine's fast loop one call takes. Each is some
// hundred to a few thousand instructions. A change that needs fewer should lower
// the number here. 0 is what the engine reads without leaving the loop.
const LIMITS = {
  'x = i': 0,
  'x = document': 0,
  'x = window': 3,
  'x = location': 3,
  'x = navigator': 3,
  'x = history': 3,
  'x = customElements': 3,
  'x = location.href': 5,
  'x = navigator.userAgent': 3,
  'x = history.state': 3,
  'x = self': 3,
  'x = d.body': 1,
  'x = d.documentElement': 1,
  'x = d.readyState': 3,
  'x = d.activeElement': 5,
  'x = d.defaultView': 3,
  'x = d.hasFocus()': 3,
  'focus()': 0,
  'w.focus()': 0,
  "x = d.getElementById('p')": 1,
  "x = d.createElement('p')": 1,
  "x = d.createTextNode('t')": 5,
  "x = d.createComment('t')": 5,
  'x = d.createDocumentFragment()': 5,
  "x = d.createElementNS('http://www.w3.org/2000/svg', 'g')": 14,
  'x = d.createRange()': 17,
  'x = p.ownerDocument': 0,
  'x = p.parentNode': 0,
  'x = p.firstChild': 0,
  'x = p.nodeType': 0,
  'x = p.tagName': 1,
  "p.className = 'c' + (i & 1)": 3,
  "p.textContent = 't' + (i & 1)": 3,
  "x = p.getAttribute('title')": 1,
  "p.setAttribute('title', 't' + (i & 1))": 3,
  "x = p.matches('p')": 1,
  'x = p.cloneNode(false)': 4,
  'main.appendChild(p)': 14,
  'x = p.style': 2,
  'x = main.classList': 2,
  'x = input.value': 6,
  'x = input.checked': 2,
  'x = getComputedStyle(p)': 2,
};
const TIMES = 1000;
const BODY = '<!doctype html><body><main><p id=p title=t>text</p><input id=i value=v></main>';

try {
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String((await once(host.stdout, 'data'))[0]))[0]);
  const page = await browser.newPage();
  await page.setContent(BODY);
  const cdp = await page.context().newCDPSession(page);
  const {targetInfo: {targetId}} = await cdp.send('Target.getTargetInfo');
  const steps = async () => {
    const {scriptSteps} = await cdp.send('Kitesurf.getMemoryStats', {targetId});
    assert.ok(Number.isSafeInteger(scriptSteps) && scriptSteps >= 0, 'missing or invalid scriptSteps');
    return scriptSteps;
  };
  const over = [];
  let sawExits = false;
  const check = async (frame, call, limit) => {
    await frame.evaluate(call => {
      const names = `const d = document, w = window, main = d.querySelector('main'), p = d.getElementById('p'), input = d.getElementById('i'); let x;`;
      globalThis.run = new Function(`${names} return n => { for (let i = 0; i < n; i++) { ${call}; } };`)();
      for (let i = 0; i < 30; i++) run(30);
    }, call);
    // What the protocol does around the loop takes steps too.
    const counts = [];
    for (const times of [TIMES, 2 * TIMES]) {
      const before = await steps();
      await frame.evaluate(times => run(times), times);
      const after = await steps();
      assert.ok(after >= before, 'scriptSteps moved backwards');
      counts.push(after - before);
    }
    const each = (counts[1] - counts[0]) / TIMES, where = frame.parentFrame() ? ' in a frame' : '';
    if (process.env.VERBOSE) console.log((call + where).padEnd(60), each);
    // Half a step is for what comes only now and then, such as a collection.
    if (each > 0.5) sawExits = true;
    if (each < -0.5 || each > limit + 0.5) over.push(`${call}${where} takes ${each} steps, not ${limit}`);
  };
  for (const [call, limit] of Object.entries(LIMITS)) await check(page.mainFrame(), call, limit);
  await page.setContent(`${BODY}<iframe srcdoc="${BODY}"></iframe>`);
  const inner = page.frames()[1];
  await inner.waitForSelector('#i');
  for (const call of ['x = document', 'x = window', "x = d.createElement('p')"]) await check(inner, call, LIMITS[call]);
  assert.ok(sawExits, 'no DOM probe recorded fast-loop exits');
  assert.deepEqual(over, []);
  await browser.close();
  console.log(`DOM call steps: ok (${native ? 'native' : 'node'})`);
} finally {
  host.kill();
}
