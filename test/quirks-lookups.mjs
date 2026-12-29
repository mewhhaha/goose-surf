// Without a doctype getElementsByClassName() takes class names in any letter case,
// and does so in the time it takes with one. So do names in the window, which are
// in their own letter case. KS_HOST names a native host; without it the Node host
// runs. --chromium checks what is expected here.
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
  const cases = [
    ['a class', 'Red', '<b id=a class=red></b><b id=b class="x RED"></b><b id=c class=Red></b><b id=d class=redd></b>', 'a b c', 'c'],
    ['two classes', ' Red  bIg ', '<b id=a class="red big"></b><b id=b class="BIG x RED"></b><b id=c class="Red bIg"></b><b id=d class=red></b>', 'a b c', 'c'],
    ['a class with signs', '1:A.b', '<b id=a class="1:a.B"></b><b id=b class="1:A.b"></b>', 'a b', 'b'],
    ['only ASCII letters', '\u00c9k', '<b id=a class=\u00e9k></b><b id=b class=\u00c9K></b><b id=c class=\u00c9\u212a></b>', 'b', ''],
    ['none', ' ', '<b id=a class=red></b>', '', ''],
  ];
  for (const [doctype, at] of [['', 3], ['<!doctype html>', 4]]) {
    // (A live list that Chromium has made keeps to the mode it was made in.)
    const page = await browser.newPage();
    for (const [name, names, html, ...wanted] of cases) {
      await page.setContent(`${doctype}<meta charset=utf-8>${html}`);
      const other = `${doctype ? '' : '<!doctype html>'}${html}`;
      const [here, moved, there] = await page.evaluate(([names, other]) => {
        const ids = list => [...list].map(e => e.id).join(' ');
        const live = document.getElementsByClassName(names), here = ids(live);
        // The same in a document of the other mode, and what is live here afterwards.
        const doc = new DOMParser().parseFromString(other, 'text/html');
        const there = ids(doc.getElementsByClassName(names));
        const e = document.createElement('div');
        e.append(...document.body.children);
        const within = ids(e.getElementsByClassName(names));
        document.body.append(...e.children);
        return [here, within === here && ids(live) === here, there];
      }, [names, other]);
      const same = wanted[at - 3];
      assert.equal(here, same, `${name} ${doctype ? 'with' : 'without'} a doctype`);
      assert.equal(there, wanted[4 - at], `${name} in a document of the other mode`);
      assert(moved, `${name} below an element, and after a change`);
    }
    // Ids and names of elements are names in the window, in their own letter case.
    await page.setContent(`${doctype}<i id=one></i><form name=Two></form><i id=Three></i>`);
    assert.deepEqual(await page.evaluate(() => [window.one, window.ONE, window.Two, window.two, window.Three, window.three].map(e => !!e)), [true, false, true, false, true, false], 'names in the window');
    assert.deepEqual(await page.evaluate(() => {
      const out = [typeof later, 'later' in window];
      const e = document.createElement('i'); e.id = 'later'; document.body.append(e);
      out.push(typeof later, 'later' in window);
      e.id = 'Later';
      out.push(typeof later, 'later' in window);
      return out;
    }), ['undefined', false, 'object', true, 'undefined', false], 'a name that comes and goes');
    await page.close();
  }

  const time = async doctype => {
    const page = await browser.newPage();
    await page.setContent(`${doctype}<div>${'<p class=row><b class=n>a</b></p>'.repeat(2000)}</div><i class=last></i>`);
    const times = await page.evaluate(() => {
      const last = document.querySelector('.last'), time = f => {
        let best = Infinity;
        for (let k = 0; k < 5; k++) { const start = performance.now(); for (let j = 0; j < 20; j++) { last.title = j; f(); } best = Math.min(best, performance.now() - start); }
        return best;
      };
      return [time(() => document.getElementsByClassName('last').length), time(() => typeof nothing)];
    });
    await page.close();
    return times;
  };
  if (!reference) {
    const strict = await time('<!doctype html>'), quirks = await time('');
    for (const [k, name] of ['20 getElementsByClassName()', '20 unknown names'].entries()) {
      assert(quirks[k] < strict[k] * 4 + 1, `${name} take ${quirks[k].toFixed(2)} ms without and ${strict[k].toFixed(2)} ms with a doctype`);
      console.log(`${name}: ${quirks[k].toFixed(2)} ms without a doctype, ${strict[k].toFixed(2)} ms with one`);
    }
  }
  console.log(`ok names in scripts without a doctype (${cases.length} cases)`);
  await browser.close();
} finally {
  if (host) { host.kill(); await exited; }
}
