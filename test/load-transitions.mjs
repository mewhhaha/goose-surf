// The style sheets that drawing waits for start no transitions as they arrive,
// and what changes once they are there still does.
// KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;

const moves = 'transition: color 9s, opacity 9s;';
// How long each sheet takes, and what it says. One that takes forever has no answer.
const sheets = {
  red: [40, `p { ${moves} color: red }`],
  faint: [120, 'p { opacity: .5 }'],
  green: [40, 'p { color: green }'],
  imports: [0, '@import "red.css"; p { opacity: .4 }'],
  start: [40, `p { ${moves} color: red } @starting-style { p { color: blue } }`],
  before: [40, `p::before { content: "x"; ${moves} color: red }`],
  typed: [40, '@property --size { syntax: "<length>"; inherits: true; initial-value: 0px } p { --size: 9px; transition: all 9s }'],
  never: [Infinity],
};
const link = (name, more = '') => `<link rel=stylesheet href="${name}.css" ${more}>`;
const inline = css => `<style>${css}</style>`;
const add = name => `const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = '${name}.css'; document.head.append(l);`;
const later = code => `<script>onload = async () => { await frames(3); ${code} }</script>`;
// After a while, takes a style, changes it and notes what it says at once.
const change = first => `<script>wait(60).then(async () => { ${first}; await wait(60);
  getComputedStyle(p).color; p.className = 'on'; told.push(getComputedStyle(p).color); })</script>`;
const on = inline(`p { ${moves} } .on { color: rgb(0, 128, 0) !important }`);
const p = '<p id=p>text';
// The page, and the transitions that ran in it. All as in Chromium.
const pages = {
  'one sheet': [link('red') + p, ''],
  'sheets one after another': [link('red') + link('faint') + p, ''],
  'the slow sheet first': [link('faint') + link('red') + p, ''],
  'a sheet that imports': [link('imports') + p, ''],
  'an import in a style element': [inline('@import "red.css";') + p, ''],
  'a style element before the sheet': [inline(`p { ${moves} color: blue }`) + link('red') + p, ''],
  'a sheet that is missing': [link('missing') + inline(`p { ${moves} color: red }`) + p, ''],
  'generated content': [inline(`p::before { content: "x"; ${moves} }`) + link('before') + p, ''],
  'a custom property': [link('typed') + p, ''],
  'a script that reads styles meanwhile': [link('faint') + link('red') +
    '<script async src=read.js></script>' + p, ''],
  'an element added later': [link('red') + p + later('document.body.append(document.createElement("p"))'), ''],
  'a sheet in a frame': [link('red') + p + '<iframe srcdoc="' + (link('red') + p).replaceAll('"', '&quot;') + '"></iframe>', ''],
  'a sheet in a shadow tree': [link('red') + `<div><template shadowrootmode=open>${link('red')}<p>x</p></template></div>`, ''],
  'a starting style': [inline(`p { ${moves} color: red } @starting-style { p { color: blue } }`) + link('faint') + p, 'color'],
  'a sheet a script adds': [link('red') + p + later(add('green')), 'color'],
  'a sheet a script adds to a page without any': [p + later(add('red')), 'color'],
  'a class after the style was read': [link('red') + on + p + '<script>p.offsetWidth; p.className = "on"</script>', 'color'],
  'a class before any style was read': [link('red') + on + p + '<script>p.className = "on"</script>', ''],
  'no sheet': [`<p id=p style="${moves} color: red">x` + later('p.style.color = "green"'), 'color'],
  // Nothing moves while the page waits, and it doesn't wait for what it dropped.
  'a change while a sheet is missing': [on + change('') + link('never') + p, '', 'rgb(0, 128, 0)'],
  'a sheet that is taken away': [on + change('l.remove()') + link('never', 'id=l') + p, 'color', 'rgb(0, 0, 0)'],
  'a sheet that is turned off': [on + change('l.disabled = true') + link('never', 'id=l') + p, 'color', 'rgb(0, 0, 0)'],
};
const names = Object.keys(pages);
const server = createServer((request, reply) => {
  const name = request.url.slice(1), sheet = sheets[name.slice(0, -4)];
  const send = (status, type, text) => { reply.writeHead(status, {'content-type': type}); reply.end(text); };
  if (sheet) { if (sheet[0] < Infinity) setTimeout(send, sheet[0], 200, 'text/css', sheet[1]); return; }
  if (name === 'read.js') return setTimeout(send, 60, 200, 'text/javascript', 'window.p && getComputedStyle(p).color');
  if (!pages[names[name]]) return send(404, 'text/css', '');
  send(200, 'text/html', `<!doctype html><script>
    var told = [], ran = [];
    addEventListener('transitionrun', e => ran.push(e.propertyName), true);
    const wait = ms => new Promise(done => setTimeout(done, ms));
    const frames = async n => { while (n--) await new Promise(requestAnimationFrame); };
  </script>` + pages[names[name]][0]);
});
await new Promise(done => server.listen(0, '127.0.0.1', done));

const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');
try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  await Promise.all(names.map(async (name, i) => {
    const [, wanted, told] = pages[name];
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/${i}`, {waitUntil: 'commit'});
    await page.waitForTimeout(700);
    // Those in a shadow tree or a frame are not heard, but they run.
    const all = await Promise.all(page.frames().map(frame => frame.evaluate(() =>
      [...ran, ...document.getAnimations().map(a => a.transitionProperty)])).map(x => x.catch(() => [])));
    assert.equal([...new Set(all.flat())].sort().join(), wanted, name);
    if (told) assert.equal(await page.evaluate(() => told.join()), told, name);
    await page.close();
  }));
  await browser.close();
} finally {
  server.closeAllConnections();
  server.close();
  host.kill();
  await exited;
}
