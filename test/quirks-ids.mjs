// `#a` goes to the one element with that id without a doctype too, where ids match
// in any letter case. KS_HOST names a native host; without it the Node host runs.
// --chromium checks what is expected here.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const reference = process.argv.includes('--chromium');
const native = process.env.KS_HOST;
const host = reference ? null : spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = host && once(host, 'exit');
try {
  const browser = reference ? await chromium.launch({executablePath: process.env.CHROMIUM})
    : await chromium.connectOverCDP(/ws:\S+/.exec(String((await once(host.stdout, 'data'))[0]))[0]);
  const html = '<div id=up><b class=a></b><p id=two></p></div><div id=other><i class=b></i><p id=two></p></div><u id=last></u>';
  // Selectors, and how many elements they find without and with a doctype.
  const cases = [['#last', 1, 1], ['#LAST', 1, 0], ['u#Last', 1, 0], ['b#last', 0, 0], ['#none', 0, 0], ['#two', 2, 2], ['#Two', 2, 0], ['#up .a', 1, 1], ['#UP .A', 1, 0], ['#uP > #TWO', 1, 0], ['#OTHER b', 0, 0], ['#other #two', 1, 1], ['#LAST, #uP', 2, 0]];
  // A capital letter in an id that comes later counts as well.
  const more = [['#last', 2, 1], ['#LAST', 2, 1], ['#Last', 2, 0], ['#up .a', 1, 1], ['#UP .a', 1, 0], ['u#last', 1, 1]];
  const count = list => list.map(([selector]) => {
    const all = document.querySelectorAll(selector), one = document.querySelector(selector);
    if (one !== (all[0] || null)) return `${selector} finds another one`;
    return all.length;
  });
  for (const [doctype, at] of [['', 1], ['<!doctype html>', 2]]) {
    const page = await browser.newPage();
    await page.setContent(doctype + html);
    assert.deepEqual(await page.evaluate(count, cases), cases.map(c => c[at]), `${doctype ? 'with' : 'without'} a doctype`);
    // One in a document of the other mode, which moves to this one.
    assert.deepEqual(await page.evaluate(other => {
      const doc = new DOMParser().parseFromString(other, 'text/html'), out = [];
      const count = () => out.push(...[doc, document].map(d => d.querySelectorAll('#LONE').length));
      count(); document.body.append(doc.querySelector('i')); count();
      document.querySelector('#lone').remove(); count();
      return out;
    }, `${doctype ? '' : '<!doctype html>'}<i id=lone>`), doctype ? [1, 0, 0, 0, 0, 0] : [0, 0, 0, 1, 0, 0], 'moved between modes');
    await page.evaluate(() => { const e = document.createElement('i'); document.body.append(e); e.id = 'LAST'; });
    assert.deepEqual(await page.evaluate(count, more), more.map(c => c[at]), `an id in capitals, ${doctype ? 'with' : 'without'} a doctype`);
    await page.close();
  }

  const time = async doctype => {
    const page = await browser.newPage();
    await page.setContent(`${doctype}<div>${'<p><b>a</b></p>'.repeat(3000)}</div><div id=last><i class=in></i></div>`);
    const times = await page.evaluate(() => {
      const time = f => {
        let best = Infinity;
        for (let k = 0; k < 5; k++) { const start = performance.now(); for (let j = 0; j < 50; j++) f(); best = Math.min(best, performance.now() - start); }
        return best;
      };
      return [time(() => document.querySelector('#last')), time(() => document.querySelector('#last .in')), time(() => document.querySelector('#none'))];
    });
    await page.close();
    return times;
  };
  if (!reference) {
    const strict = await time('<!doctype html>'), quirks = await time('');
    for (const [k, name] of ['#last', '#last .in', '#none'].entries()) {
      assert(quirks[k] < strict[k] * 4 + 1, `50 lookups of ${name} take ${quirks[k].toFixed(2)} ms without and ${strict[k].toFixed(2)} ms with a doctype`);
    }
    console.log(`50 lookups: ${quirks.map(t => t.toFixed(2)).join(' ')} ms without a doctype, ${strict.map(t => t.toFixed(2)).join(' ')} ms with one`);
  }
  console.log(`ok ids without a doctype (${cases.length} cases)`);
  await browser.close();
} finally {
  if (host) { host.kill(); await exited; }
}
