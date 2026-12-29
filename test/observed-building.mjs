// Which changes mutation observers are told of, in and out of the page, and that
// building what they can't see is as fast as without them.
// KS_HOST names a native host; without it the Node host runs. --chromium runs
// the same checks in Chromium.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const reference = process.argv.includes('--chromium');
const native = process.env.KS_HOST;
const host = reference ? null : spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = host && once(host, 'exit');
let browser;
try {
  if (reference) browser = await chromium.launch({executablePath: process.env.CHROMIUM});
  else {
    const [line] = await once(host.stdout, 'data');
    browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  }
  const page = await browser.newPage();
  // Every record of `f`, each as: observer type target +added -removed <previous >next name=old.
  const told = async f => {
    await page.setContent('<!doctype html><body><div id=a><div id=b></div></div>');
    return page.evaluate(async f => {
      const log = [], name = n => n.id || n.data || n.nodeName.toLowerCase();
      window.say = text => log.push(text);
      window.tell = (who, rs) => { for (const r of rs) say([who, r.type, name(r.target), ...[...r.addedNodes].map(n => '+' + name(n)), ...[...r.removedNodes].map(n => '-' + name(n)),
        ...r.previousSibling ? ['<' + name(r.previousSibling)] : [], ...r.nextSibling ? ['>' + name(r.nextSibling)] : [], ...r.attributeName ? [r.attributeName + '=' + r.oldValue] : []].join(' ')); };
      window.watch = (who, node, options) => { const o = new MutationObserver(rs => tell(who, rs)); o.observe(node, options); return o; };
      window.make = (id, tag = 'p') => Object.assign(document.createElement(tag), {id});
      window.turn = () => new Promise(done => setTimeout(done));
      await (0, eval)(`(${f})`)();
      await turn();
      return log;
    }, String(f));
  };

  assert.deepEqual(await told(async () => {
    watch('o', document.body, {childList: true, subtree: true});
    const p = make('p'); p.append(make('q')); p.textContent = 'x'; p.append('y');
    await turn(); say('now'); a.append(p); p.append(make('r'));
  }), ['now', 'o childList a +p <b', 'o childList p +r <y'], 'only what is built in the page');
  assert.deepEqual(await told(async () => {
    watch('o', a, {childList: true, subtree: true, attributes: true, attributeOldValue: true, characterData: true});
    const away = b; away.remove(); away.append('t'); away.append(make('q')); away.firstChild.data = 'u'; away.title = 'x';
    make('p').append(make('s'));
    await turn(); say('now'); away.append(make('r')); away.title = 'y';
  }), ['o childList a -b', 'o childList b +u', 'o childList b +q <u', 'o characterData u', 'o attributes b title=null', 'now'], 'a removed tree until the records are told');
  assert.deepEqual(await told(async () => {
    const away = a; watch('o', away, {childList: true, subtree: true});
    away.remove(); await turn();
    const low = make('low'); away.firstChild.append(low); await turn(); low.append(make('q')); await turn();
    const over = make('over'); over.append(away); low.append('z'); await turn();
    document.body.append(over); low.append(make('r'));
  }), ['o childList b +low', 'o childList low +q', 'o childList low +z <q', 'o childList low +r <z'], 'a watched node that leaves the page and comes back');
  assert.deepEqual(await told(() => {
    const f = document.createDocumentFragment(); f.append(make('p'), make('q'));
    watch('o', f, {childList: true});
    make('loose').appendChild(f);
  }), ['o childList #document-fragment -p -q'], 'a fragment that is emptied into something nobody watches');
  assert.deepEqual(await told(async () => {
    const p = make('p'), q = make('q'), text = document.createTextNode('t'); p.append(text);
    watch('id', p, {attributeFilter: ['id', 'class'], attributeOldValue: true});
    const all = watch('all', q, {attributes: true});
    watch('text', p, {characterData: true, subtree: true});
    p.title = 'x'; p.className = 'c'; p.setAttribute('id', 'pp'); q.title = 'x'; text.data = 'tt'; p.append('n');
    await turn(); all.disconnect(); say('now'); q.title = 'y'; p.id = 'p'; p.setAttribute('title', 'z');
  }), ['id attributes pp class=null', 'id attributes pp id=p', 'all attributes q title=null', 'text characterData tt', 'now', 'id attributes p id=pp'], 'several observers of detached nodes');
  assert.deepEqual(await told(async () => {
    const o = watch('o', a, {childList: true}); watch('o2', b, {childList: true});
    o.observe(a, {attributes: true}); a.append(make('p')); a.title = 'x'; b.append(make('q'));
    tell('taken', o.takeRecords()); await turn(); o.disconnect(); a.title = 'y'; b.append(make('r'));
  }), ['taken attributes a title=null', 'o2 childList b +q', 'o2 childList b +r <q'], 'changed options, and one observer that stops');
  assert.deepEqual(await told(async () => {
    const f = document.createElement('iframe'); document.body.append(f);
    const other = f.contentDocument, o = new f.contentWindow.MutationObserver(rs => tell('frame', rs));
    o.observe(a, {childList: true, subtree: true}); watch('page', other.body, {childList: true, subtree: true});
    b.append(make('p')); const p = other.createElement('p'); p.id = 'fp'; p.append('t'); other.body.append(p); p.append('u');
    await turn(); f.remove(); b.append(make('q')); make('loose').append(make('r'));
  }).then(l => l.filter(x => !x.startsWith('frame childList b +q'))), ['frame childList b +p', 'page childList body +fp', 'page childList fp +u <t'], 'observers of nodes from another window');
  assert.deepEqual(await told(async () => {
    // Clearing via textContent attaches transient subtree observers even when childList is false.
    const single = make('single'), multi = make('multi'), textHost = make('th');
    const c1 = make('c1'), c2 = make('c2'), c3 = make('c3'), tn = document.createTextNode('old');
    single.append(c1); multi.append(c2, c3); textHost.append(tn);
    a.append(single, multi, textHost);
    watch('attr1', single, {attributes: true, subtree: true});
    watch('attr2', multi, {attributes: true, subtree: true});
    watch('char', textHost, {characterData: true, subtree: true});
    single.textContent = ''; c1.setAttribute('data-x', '1');
    multi.textContent = ''; c2.setAttribute('data-y', '2'); c3.setAttribute('data-z', '3');
    textHost.textContent = ''; tn.data = 'mutated';
    await turn(); say('now');
    c1.setAttribute('data-x', 'after'); tn.data = 'after';
  }), ['attr1 attributes c1 data-x=null', 'attr2 attributes c2 data-y=null', 'attr2 attributes c3 data-z=null', 'char characterData mutated', 'now'], 'transient observers after textContent clear without childList');

  // A page of its own, because frames slow building down too.
  const plain = await browser.newPage();
  await plain.setContent('<!doctype html><body>');
  // What an observer can't see costs as much as without one, 13 times more once.
  const built = await plain.evaluate(async () => {
    document.body.replaceChildren();
    const build = () => { const b = document.createElement('div'); for (let i = 0; i < 2000; i++) { const p = document.createElement('p'); p.className = 'a'; p.textContent = 't'; b.appendChild(p); } };
    const time = async first => {
      const all = [];
      for (let k = 0; k < 7; k++) { await new Promise(done => setTimeout(done)); first(); const start = performance.now(); build(); all.push(performance.now() - start); }
      return all.sort((x, y) => x - y)[3];
    };
    const alone = await time(() => {});
    new MutationObserver(() => {}).observe(document.body, {childList: true, subtree: true, attributes: true});
    return [alone, await time(() => { const i = document.createElement('i'); document.body.append(i); i.remove(); })];
  });
  console.log(`2000 elements: ${built[0].toFixed(1)} ms alone, ${built[1].toFixed(1)} ms next to an observer`);
  assert.ok(built[1] < 6 * Math.max(built[0], 1), `building takes ${built[1]} ms next to an observer, ${built[0]} ms alone`);
  const many = await plain.evaluate(() => {
    const start = performance.now();
    for (let i = 0; i < 2000; i++) new MutationObserver(() => {}).observe(document.createElement('p'), {attributes: true});
    return performance.now() - start;
  });
  console.log(`2000 observers: ${many.toFixed(1)} ms`);
  assert.ok(many < 1000, `2000 observers took ${many} ms to register`);
  console.log('ok observed building');
} finally {
  if (reference) await browser?.close();
  else {
    host.kill();
    await Promise.race([exited, delay(2000)]);
    if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
  }
}
process.exit();
