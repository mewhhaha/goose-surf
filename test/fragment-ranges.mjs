// Ranges and iterators keep their places when a fragment is emptied into the page,
// and ranges elsewhere don't make that slower. KS_HOST names a native host; without
// it the Node host runs.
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
  await page.setContent('<!doctype html><div id=to><b>one</b><b>two</b></div>');

  const places = await page.evaluate(() => {
    const to = document.getElementById('to');
    const filled = () => { const f = document.createDocumentFragment(); f.append(...'abc'.split('').map(c => { const i = document.createElement('i'); i.append(c); return i; })); return f; };
    const range = (a, ao, b, bo) => { const r = new Range(); r.setStart(a, ao); r.setEnd(b, bo); return r; };
    const name = n => n.nodeName === '#text' ? n.data : n.id || n.nodeName;
    const told = r => `${name(r.startContainer)} ${r.startOffset} ${name(r.endContainer)} ${r.endOffset}`;
    const out = {};
    // One that ends in the fragment itself, one in a child's text, one from one to the other.
    let f = filled();
    const inside = [range(f, 1, f, 3), range(f.childNodes[1].firstChild, 0, f.childNodes[1].firstChild, 1), range(f.firstChild.firstChild, 0, f, 2)];
    const page = [range(to, 1, to, 2), range(to, 0, to.lastChild.firstChild, 2)];
    to.insertBefore(f, to.lastChild);
    out.inside = inside.map(told);
    out.page = page.map(told);
    // None in the fragment: those of the page move all the same.
    to.insertBefore(filled(), to.firstChild);
    out.after = page.map(told);
    // One in a shadow tree below the fragment stays in there.
    f = filled();
    const shadow = f.appendChild(document.createElement('span')).attachShadow({mode: 'open'});
    shadow.innerHTML = '<u>deep</u>';
    const deep = range(shadow.firstChild.firstChild, 1, shadow.firstChild.firstChild, 3);
    to.append(f);
    out.deep = told(deep);
    // An iterator over the fragment goes back to the fragment.
    f = filled();
    const walk = document.createNodeIterator(f);
    walk.nextNode(); walk.nextNode(); walk.nextNode();
    to.append(f);
    out.walk = name(walk.referenceNode) + ' ' + walk.pointerBeforeReferenceNode;
    return out;
  });
  assert.deepEqual(places, {
    inside: ['#document-fragment 0 #document-fragment 0', '#document-fragment 0 #document-fragment 0', '#document-fragment 0 #document-fragment 0'],
    page: ['to 1 to 5', 'to 0 two 2'],
    after: ['to 4 to 8', 'to 0 two 2'],
    deep: 'deep 1 deep 3',
    walk: '#document-fragment false',
  });

  const [none, many] = await page.evaluate(() => {
    const to = document.getElementById('to');
    const time = () => {
      let best = Infinity;
      for (let round = 0; round < 5; round++) {
        const f = document.createDocumentFragment();
        for (let i = 0; i < 2000; i++) f.append(document.createElement('i'));
        const from = performance.now();
        to.append(f);
        best = Math.min(best, performance.now() - from);
        to.replaceChildren();
      }
      return best;
    };
    const none = time();
    window.held = Array.from({length: 200}, () => { const r = new Range(); r.selectNode(document.body); return r; });
    return [none, time()];
  });
  console.log(`2000 children: ${none.toFixed(1)} ms without ranges, ${many.toFixed(1)} ms with 200`);
  assert.ok(many < none * 5 + 5, `${none} ms, ${many} ms`);
  await browser.close();
  console.log('ok');
} finally {
  host.kill();
  await exited;
}
