// Without a doctype class and id selectors match in any letter case. Rules are
// sorted by these names all the same: which rule is for what, and that a page
// with many rules isn't much slower than with a doctype. KS_HOST names a native
// host; without it the Node host runs. --chromium checks what is expected here.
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
  const page = await browser.newPage();
  // Which of the elements with data-n are red, as they are and with ::before?
  const red = doc => doc.evaluate(() => {
    const out = [], is = (e, part) => getComputedStyle(e, part).color === 'rgb(255, 0, 0)';
    const into = root => {
      for (const e of root.querySelectorAll('*')) {
        const before = getComputedStyle(e, '::before');
        if (e.dataset.n && is(e)) out.push(e.dataset.n);
        if (e.dataset.n && before.content === '"x"') out.push(e.dataset.n + ':before');
        if (e.shadowRoot) into(e.shadowRoot);
      }
    };
    into(document);
    return out.join(' ');
  });
  const r = '{color:red}';
  // Name, sheet, page, and what is red without and with a doctype.
  const cases = [
    ['a class', `.Red${r}`, '<b data-n=1 class=Red></b><b data-n=2 class=red></b><b data-n=3 class="x RED"></b><b data-n=4 class=redd></b>', '1 2 3', '1'],
    ['an id', `#One${r}`, '<b data-n=1 id=one></b><b data-n=2 id=One></b><b data-n=3 id=ONE class=x></b><b data-n=4 id=on></b>', '1 2 3', '2'],
    ['a small name', `.a,#b${r}`, '<b data-n=1 class=A></b><b data-n=2 class=a></b><b data-n=3 id=B></b><b data-n=4 id=b></b>', '1 2 3 4', '2 4'],
    ['one above', `.Up .x${r}`, '<div class=UP><p><b data-n=1 class=X></b><b data-n=2 class=x></b></p></div><div class=Up><b data-n=3 class=x></b></div><b data-n=4 class=x></b>', '1 2 3', '3'],
    ['an id above', `#Up>.x${r}`, '<div id=up><b data-n=1 class=x></b><p><b data-n=2 class=x></b></p></div>', '1', ''],
    ['the parent of siblings', `.Up>*~*${r}`, '<div class=up><b data-n=1></b><b data-n=2></b></div><div class=Up><b data-n=3></b><b data-n=4></b></div>', '2 4', '4'],
    ['one before', `.Up+.x,#Up~.y${r}`, '<b class=up></b><b data-n=1 class=x></b><b id=up></b><i></i><b data-n=2 class=Y></b>', '1 2', ''],
    ['two of its names', `.A.b#C${r}`, '<b data-n=1 class="a B" id=c></b><b data-n=2 class="A b" id=C></b><b data-n=3 class=a id=c></b>', '1 2', '2'],
    ['two spellings on one element', '.a{color:blue}.A{color:red}.b{color:red}.B{color:blue}', '<b data-n=1 class="a A"></b><b data-n=2 class="A a"></b><b data-n=3 class=a></b><b data-n=4 class="b B"></b>', '1 2 3', '1 2'],
    ['lists', `b:is(.Q,#R):not(.No)${r}`, '<b data-n=1 class=q></b><b data-n=2 id=r></b><b data-n=3 class="Q NO"></b><b data-n=4 class="Q No"></b>', '1 2', '3'],
    ['::before', '.P::before,#Q::before,.Up ::before{content:"x"}', '<b data-n=1 class=p></b><b data-n=2 id=q></b><b data-n=3 class=P></b><p class=up><b data-n=4></b></p>', '1:before 2:before 3:before 4:before', '3:before'],
    ['attribute selectors', `[class~=Red],[id=One]${r}`, '<b data-n=1 class=red></b><b data-n=2 id=one></b><b data-n=3 class=Red></b><b data-n=4 id=One></b>', '3 4', '3 4'],
    ['only ASCII letters', `.\u00c9,.K${r}`, '<b data-n=1 class=\u00e9></b><b data-n=2 class=\u00c9></b><b data-n=3 class=\u212a></b><b data-n=4 class=k></b>', '2 4', '2'],
    ['a shadow tree', '', `<div class=h><template shadowrootmode=open><style>:host(.H) .s,.Up>.t,#U${r}</style><b data-n=1 class=S></b><p class=up><b data-n=2 class=T></b></p><b data-n=3 id=u></b><b data-n=4 class=v></b></template></div>`, '1 2 3', ''],
    ['many of the same kind', `.Red${r}`, '<p class=row><b data-n=1 class=red></b></p>'.repeat(3) + '<p class=row><b data-n=2 class=Red></b><b data-n=3 class=rex></b></p>'.repeat(3), '1 1 1 2 2 2', '2 2 2'],
  ];
  for (const [name, css, html, quirks, strict] of cases) {
    for (const [doctype, wanted] of [['', quirks], ['<!doctype html>', strict]]) {
      await page.setContent(`${doctype}<meta charset=utf-8><style>${css}</style>${html}`);
      assert.equal(await red(page), wanted, `${name} ${doctype ? 'with' : 'without'} a doctype`);
    }
  }

  // A page and a frame of the other mode have the same sheet, and are asked by turns.
  const both = `<style>.Red${r}#Up .x${r}</style><b data-n=1 class=red></b><b data-n=2 class=Red></b><div id=up><b data-n=3 class=x></b></div>`;
  for (const [outer, inner] of [['', '<!doctype html>'], ['<!doctype html>', '']]) {
    await page.setContent(`${outer}${both}<iframe></iframe>`);
    await page.evaluate(html => { const d = document.querySelector('iframe').contentDocument; d.open(); d.write(html); d.close(); }, inner + both);
    const frame = page.frames()[1];
    for (let k = 0; k < 3; k++) {
      assert.equal(await red(page), outer ? '2' : '1 2 3', `the page around a frame of the other mode, ${k}`);
      assert.equal(await red(frame), inner ? '2' : '1 2 3', `a frame of the other mode, ${k}`);
      const change = k => { const b = document.querySelector('b'); b.className = k ? 'red' : 'x'; b.getBoundingClientRect(); b.className = 'red'; };
      await page.evaluate(change, k);
      await frame.evaluate(change, k);
    }
    // and moves from one to the other
    assert.equal(await page.evaluate(() => {
      const f = document.querySelector('iframe'), b = document.querySelector('b'), to = f.contentDocument;
      const color = () => b.ownerDocument.defaultView.getComputedStyle(b).color;
      const out = [color()];
      to.body.append(b); out.push(color());
      document.body.append(b); out.push(color());
      return out.join();
    }), (outer ? ['0, 0, 0', '255, 0, 0', '0, 0, 0'] : ['255, 0, 0', '0, 0, 0', '255, 0, 0']).map(c => `rgb(${c})`).join(), 'adopted by the other');
  }
  // One document that is written in one mode and then in the other.
  await page.setContent('<iframe></iframe>');
  for (const mode of ['', '<!doctype html>', '', '<!doctype html>']) {
    await page.evaluate(html => { const d = document.querySelector('iframe').contentDocument; d.open(); d.write(html); d.close(); }, mode + both);
    assert.equal(await red(page.frames()[1]), mode ? '2' : '1 2 3', `written again ${mode}`);
  }

  // Many rules: each element only looks at those of its names.
  const time = async doctype => {
    await page.setContent(`${doctype}<style>${Array.from({length: 1500}, (_, i) => `.m-${i}{margin:${i % 9}px}`).join('')}</style>` +
      Array.from({length: 600}, (_, i) => `<p class="row Card m-${i}"><b class=n>a</b></p>`).join(''));
    return page.evaluate(() => {
      const of = document.body.lastElementChild;
      let best = Infinity;
      for (let k = 0; k < 6; k++) {
        const start = performance.now();
        document.documentElement.style.fontSize = `${10 + k}px`;
        getComputedStyle(of).fontSize;
        best = Math.min(best, performance.now() - start);
      }
      return best;
    });
  };
  if (!reference) {
    const strict = await time('<!doctype html>'), quirks = await time('');
    assert(quirks < strict * 3 + 5, `1500 rules take ${quirks} ms without and ${strict} ms with a doctype`);
    console.log(`1500 rules: ${quirks.toFixed(1)} ms without a doctype, ${strict.toFixed(1)} ms with one`);
  }
  await browser.close();
  console.log(`ok class and id names without a doctype (${cases.length} cases)`);
} finally {
  if (host) { host.kill(); await exited; }
}
