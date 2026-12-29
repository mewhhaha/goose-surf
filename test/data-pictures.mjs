// Pictures in data URLs are decoded once while something shows them, and their
// long addresses read as the URL parser writes them. Quotes ask the page's
// language once. KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {deflateSync, crc32} from 'node:zlib';

const chunk = (type, data) => {
  const b = Buffer.alloc(12 + data.length);
  b.writeUInt32BE(data.length); b.write(type, 4, 'latin1'); data.copy(b, 8);
  b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)), 8 + data.length);
  return b;
};
const png = (w, h, color) => {
  const head = Buffer.alloc(13), row = Buffer.concat([Buffer.alloc(1), Buffer.alloc(w * 3, Buffer.from(color))]);
  head.writeUInt32BE(w); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  return 'data:image/png;base64,' + Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head),
    chunk('IDAT', deflateSync(Buffer.alloc(row.length * h, row))), chunk('IEND', Buffer.alloc(0))]).toString('base64');
};
// More pixels than the page keeps of pictures that nothing shows.
const red = png(700, 600, [255, 0, 0]), blue = png(700, 600, [0, 0, 255]);

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');
try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  const open = async () => {
    await page.goto('about:blank');
    await page.setContent('<!doctype html><body>');
  };

  await open();
  assert.deepEqual(await page.evaluate(async ([red, blue]) => {
    const canvas = document.createElement('canvas'), context = canvas.getContext('2d');
    canvas.width = canvas.height = 1;
    const color = i => { context.drawImage(i, 0, 0, 1, 1); return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)].join(); };
    const events = [], show = (name, src) => {
      const i = new Image();
      i.onload = () => events.push(name);
      i.src = src;
      document.body.append(i);
      return i;
    };
    const first = show('first', red);
    await first.decode();
    // What is here already shows at once, but still tells its event later.
    const second = show('second', red), at = [second.complete, second.naturalWidth, events.includes('second')];
    // The first picture stays known while others come and go.
    const settled = () => new Promise(done => setTimeout(done, 50));
    const third = show('third', blue);
    await third.decode();
    for (let k = 0; k < 20; k++) third.src = k % 2 ? blue : red;
    const last = show('last', red), then = [last.complete, color(last)];
    await Promise.all([second.decode(), third.decode(), last.decode()]);
    await settled();
    const colors = [first, second, third, last].map(color);
    first.src = blue;
    await first.decode();
    await settled();
    return {at, then, colors, changed: [first, second].map(color), events: ['first', 'second', 'last'].map(n => events.filter(e => e === n).length)};
  }, [red, blue]), {
    at: [true, 700, false], then: [true, '255,0,0'], colors: ['255,0,0', '255,0,0', '0,0,255', '255,0,0'],
    changed: ['0,0,255', '255,0,0'], events: [2, 1, 1],
  });
  console.log('ok one picture for equal data URLs');

  await open();
  const long = 'A'.repeat(600);
  // What is written, and what it reads as.
  const addresses = [
    ['data:image/png;base64,' + long, 'data:image/png;base64,' + long],
    [' \ndata:,' + long + '\t ', 'data:,' + long],
    ['data:,a\r\nb\tc' + long, 'data:,abc' + long],
    ['DATA:,' + long, 'data:,' + long],
    ['data:,"<a b>`{|}^\\%zz%41' + long, 'data:,"<a b>`{|}^\\%zz%41' + long],
    ['data:,\u00e9\x7f' + long, 'data:,%C3%A9%7F' + long],
    ['data:,' + long + '?"\'<a b>', 'data:,' + long + '?%22\'%3Ca%20b%3E'],
    ['data:,' + long + '#"<a b>`{', 'data:,' + long + '#%22%3Ca%20b%3E%60{'],
    ['data:,' + long + '#', 'data:,' + long + '#'],
    ['data:/x/../{' + long, 'data:/%7B' + long],
    ['data://h/../{' + long, 'data://h/%7B' + long],
    [long, 'http://b.example/d/' + long],
  ];
  const read = await page.evaluate(list => {
    document.head.innerHTML = '<base href="http://b.example/d/e">';
    return list.map(([raw]) => {
      const i = document.createElement('img');
      i.setAttribute('src', raw);
      return [raw, i.src];
    });
  }, addresses);
  const short = list => list.map(pair => pair.map(s => s.replace(long, 'A..A')));
  assert.deepEqual(short(read), short(addresses));
  // About 30 ms. It took seconds when each read went through every character in JavaScript.
  const reading = await page.evaluate(() => {
    const i = document.createElement('img');
    i.setAttribute('src', 'data:image/png;base64,' + 'A'.repeat(700000));
    const start = performance.now();
    for (let k = 0; k < 20; k++) i.src;
    return performance.now() - start;
  });
  assert(reading < 1000, `20 reads of a long address took ${reading} ms`);
  console.log('ok long data URLs read as parsed');

  await open();
  const languages = await page.evaluate(() => {
    document.head.innerHTML = '<style>p{width:120px;margin:0}</style>';
    for (let i = 0; i < 3; i++) document.body.append(Object.assign(document.createElement('p'), {textContent: '\u201cmore\u201d text\u2019s'}));
    const p = document.querySelectorAll('p'), out = [];
    const say = () => { p[0].offsetHeight; out.push([...p].map(e => ['zh', 'fr', 'en'].find(l => e.matches(`:lang(${l})`)) ?? '').join()); };
    const meta = content => { const m = document.createElement('meta'); m.httpEquiv = 'Content-Language'; m.content = content; return m; };
    say();
    const zh = meta('zh'), fr = meta(' fr ');
    document.head.append(zh); say();
    document.head.prepend(fr); say();
    fr.content = 'fr, en'; say();
    fr.content = 'en'; say();
    fr.httpEquiv = 'refresher'; say();
    p[1].lang = 'fr'; say();
    zh.remove(); say();
    return out;
  });
  assert.deepEqual(languages, [',,', 'zh,zh,zh', 'fr,fr,fr', 'zh,zh,zh', 'en,en,en', 'zh,zh,zh', 'zh,fr,zh', ',fr,']);
  // The same page with a language is the measure: it was 10 times as fast, and is as fast now.
  const [without, given] = await page.evaluate(() => ['', 'en'].map(lang => {
    if (lang) document.documentElement.lang = lang;
    document.body.innerHTML = '<p>some \u201cmore\u201d text\u2019s to break</p>'.repeat(8000);
    document.body.offsetHeight;
    return Math.min(...[1, 2, 3].map(k => {
      const start = performance.now();
      document.body.style.paddingLeft = k + 'px';
      document.body.offsetHeight;
      return performance.now() - start;
    }));
  }));
  assert(without < 4 * given + 20, `layout without a language took ${without} ms, with one ${given} ms`);
  console.log('ok quotes without a language');
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
