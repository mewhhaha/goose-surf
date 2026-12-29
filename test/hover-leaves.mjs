// When what the pointer is on goes, what was around it is :hover until the pointer moves
// again, and is styled that way. KS_HOST names a native host; without it the Node host runs.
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
// What is :hover right after each change and after a small move, as in Chromium.
const cases = {
  'inner.remove()': ['outer around', 'other'],
  'inner.replaceWith(inner.cloneNode(true))': ['outer around', 'outer around inner'],
  'around.innerHTML = "<b id=inner>new</b>"': ['outer around', 'outer around inner'],
  'around.textContent = "text"': ['outer around', 'outer around'],
  'around.replaceChildren()': ['outer around', 'other'],
  'around.remove()': ['outer', 'other'],
  'other.append(inner)': ['outer around', 'other'],
  'around.append(inner)': ['outer around', 'outer around inner'],
  'const it = inner; it.remove(); around.append(it)': ['outer around', 'outer around inner'],
  'inner.remove(); around.remove()': ['outer', 'other'],
  'around.moveBefore(inner, null)': ['outer around inner', 'outer around inner'],
};
try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  const hovered = change => page.evaluate(change => {
    if (change) (0, eval)(change); // the next frame looks what is under the pointer
    const list = [...document.querySelectorAll('[id]')], names = l => l.map(e => e.id).join(' ');
    return [names(list.filter(e => e.matches(':hover'))), names(list.filter(e => getComputedStyle(e).outlineWidth === '7px'))];
  }, change);
  for (const [change, [then, moved]] of Object.entries(cases)) {
    await page.mouse.move(700, 500);
    await page.setContent(`<!doctype html><style>
        div, b { display: block; padding: 5px } :hover { outline: 7px solid }
      </style><div id=outer><div id=around><b id=inner>text</b></div></div><div id=other>other</div>`);
    await page.mouse.move(30, 30);
    assert.deepEqual(await hovered(), Array(2).fill('outer around inner'), change);
    assert.deepEqual(await hovered(change), Array(2).fill(then), change);
    await page.mouse.move(31, 30);
    assert.deepEqual(await hovered(), Array(2).fill(moved), `${change}, moved`);
    await page.mouse.move(700, 500);
    assert.deepEqual(await hovered(), ['', ''], `${change}, away`);
  }
  await browser.close();
  console.log('ok');
} finally {
  host.kill();
  await exited;
}
