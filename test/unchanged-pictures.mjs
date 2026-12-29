// A picture of a page that didn't change is sent again as it was. Whatever
// shows on the page has to count as a change, however it came about: each one
// here is compared with a picture for which nothing is used again.
// KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {inflateSync} from 'node:zlib';

const {chromium} = createRequire(process.env.KITESURF_TEST_DEPS ? process.env.KITESURF_TEST_DEPS + '/' : new URL('../examples/', import.meta.url))('playwright-core');
const native = process.env.KS_HOST;
const read = path => readFileSync(new URL(path, import.meta.url));
const frame = colour => `21f904040a000000 2c00000000010001 0000 0202${colour ? '4c' : '44'}0100`;
const gif = Buffer.from(`474946383961 0100 0100 800000 000000 ff0000 21ff0b4e45545343415045322e300301000000 ${frame(0)} ${frame(1)} 3b`.replaceAll(' ', ''), 'hex');
// A second of red and one of blue, in VP8.
const film = 'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAI7EU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHGTbuMU6uEElTDZ1OsggEMTbuMU6uEHFO7a1OsggIT7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmoCrXsYMPQkBNgIRMYXZmV0GETGF2ZkSJiECfQAAAAAAAFlSua8GuAQAAAAAAADjXgQFzxYgAAAAAAAAAAZyBACK1nIN1bmSIgQCGhVZfVlA4g4EBI+ODhB3NZQDgibCBILqBIJqBAhJUw2fQc3PNY8CLY8WIAAAAAAAAAAFnyJhFo4dFTkNPREVSRIeLTGF2YyBsaWJ2cHhnyKFFo4hEVVJBVElPTkSHkzAwOjAwOjAyLjAwMDAwMDAwMAAfQ7Z1QKzngQCjvoEAAIAQAwCdASogACAAAEcIhYWIhYSIAgICdaoD+AP6AghZDL0A/v1u8//jmTcwxP+Obf/xYTwOKMj/8VEAo5WBAfQAsQEABRCsABgAGFgv9AAIcACjt4ED6IAwAgCdASogACAABAcIhYWIhYSIFYIACpK5p0D+8mav//rgP/+cB//zgP5lv/VVPX4pMYCjl4EF3ADRAQAQEKwAGAAeQC/0AAL2AORAHFO7a6O7j7OBALeK94EB8YIBYfCBA7uQs4ID6LeK94EB8YIBYfCBWg==';
const drawing = body => 'data:image/svg+xml;base64,' + Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="120" height="90">${body}</svg>`).toString('base64');
const files = {
  '/film.webm': ['video/webm', Buffer.from(film, 'base64')],
  '/font.ttf': ['font/ttf', read('../fonts/LiberationMono-Bold.ttf')],
  '/moving.gif': ['image/gif', gif],
  '/late.svg': ['image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><circle cx="20" cy="20" r="20" fill="teal"/></svg>'],
  '/inner': ['text/html', '<!doctype html><body style="height:900px;background:#eef"><p>inside</p><canvas id=c width=30 height=30></canvas>'],
};
const server = createServer((req, res) => {
  const [type, body] = files[req.url.split('?')[0]] ?? ['text/html', '<title>pictures</title>'];
  res.setHeader('Content-Type', type);
  setTimeout(() => res.end(body), req.url.startsWith('/late.svg') ? 150 : 0);
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const host = spawn(native || process.execPath, [...(native ? [] : [fileURLToPath(new URL('../host/ks-serve.mjs', import.meta.url))]), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});

// name: [the page, the change, what the picture is asked for afterwards]
const canvas = '<canvas id=c width=60 height=60></canvas>';
const changes = {
  'an attribute': ['<p id=a>a</p>', () => { a.style.color = 'red'; }],
  'text': ['<p id=a>a</p>', () => { a.firstChild.data = 'b'; }],
  'a rule': ['<style>p{color:red}</style><p>a</p>', () => { document.styleSheets[1].cssRules[0].style.color = 'blue'; }],
  'an adopted sheet': ['<p>a</p>', () => { const s = new CSSStyleSheet; document.adoptedStyleSheets = [s]; s.replaceSync('p{color:red}'); }],
  'a shadow tree': ['<p id=a></p>', () => { a.attachShadow({mode: 'open'}).innerHTML = 'shadow'; }],
  'a canvas': [canvas, () => { c.getContext('2d').fillRect(9, 9, 20, 20); }],
  'a canvas drawn twice': [canvas + '<script>c.getContext("2d").fillRect(9,9,20,20)</script>', () => { const x = c.getContext('2d'); x.fillStyle = 'red'; x.fillRect(12, 12, 9, 9); }],
  'the pixels of a canvas': [canvas, () => { const x = c.getContext('2d'), d = x.createImageData(9, 9); d.data.fill(200); x.putImageData(d, 3, 3); }],
  'the size of a canvas': [canvas + '<script>c.getContext("2d").fillRect(9,9,20,20)</script>', () => { c.width = 60; }],
  'a canvas under a transform': [`<div style="transform:rotate(9deg);transform-origin:0 0">${canvas}</div>`, () => { c.getContext('2d').fillRect(9, 9, 20, 20); }],
  'WebGL': [canvas, () => { const g = c.getContext('webgl'); g.clearColor(1, 0, 0, 1); g.clear(g.COLOR_BUFFER_BIT); }],
  'WebGL again': [canvas + '<script>const g=c.getContext("webgl",{preserveDrawingBuffer:true});g.clearColor(1,0,0,1);g.clear(g.COLOR_BUFFER_BIT)</script>', () => { g.clearColor(0, 0, 1, 1); g.clear(g.COLOR_BUFFER_BIT); }],
  'a canvas of a worker': [canvas, () => new Promise(done => { const o = c.transferControlToOffscreen(), w = new Worker(URL.createObjectURL(new Blob(['onmessage=e=>{const x=e.data.getContext("2d");x.fillRect(9,9,30,30);requestAnimationFrame(()=>postMessage(1))}']))); w.onmessage = () => setTimeout(done, 60); w.postMessage(o, [o]); })],
  'a bitmap renderer': [canvas, async () => { const o = new OffscreenCanvas(60, 60); o.getContext('2d').fillRect(0, 0, 30, 30); c.getContext('bitmaprenderer').transferFromImageBitmap(o.transferToImageBitmap()); }],
  'an animated picture': ['<img src=/moving.gif width=60 height=60>', () => new Promise(done => setTimeout(done, 130))],
  'an animated background': ['<style>div{height:60px;background:url(/moving.gif) 0 0/60px}</style><div></div>', () => new Promise(done => setTimeout(done, 130))],
  'a video': ['<video id=v src=/film.webm muted width=200></video>', () => new Promise(done => { v.onseeked = () => setTimeout(done, 30); v.currentTime = v.duration * 0.7; })],
  'a picture that arrives': ['<img id=i width=60 height=60>', () => new Promise(done => { i.onload = done; i.src = '/late.svg'; })],
  'a background that arrives': ['<div id=a style="height:60px"></div>', () => { a.style.background = 'url(/late.svg?)'; return new Promise(done => setTimeout(done, 300)); }],
  'a font that arrives': ['<p style="font-family:Late,serif">font</p>', async () => { const f = new FontFace('Late', 'url(/font.ttf)'); document.fonts.add(await f.load()); }],
  'an animation': ['<p id=a>a</p><script>const m=a.animate({transform:["none","translateX(90px)"]},1000);m.pause()</script>', () => { m.currentTime = 500; }],
  'an animation of opacity': ['<p id=a>a</p><script>const m=a.animate({opacity:[1,0]},1000);m.pause()</script>', () => { m.currentTime = 500; }],
  'an animation of a pseudo-element': ['<style>p::before{content:"b"}</style><p id=a>a</p><script>const m=a.animate({color:["red","blue"]},{duration:1000,pseudoElement:"::before"});m.pause()</script>', () => { m.currentTime = 900; }],
  'a running animation': ['<style>@keyframes k{to{margin-left:300px}}p{animation:k 9s linear infinite}</style><p>a</p>', () => new Promise(done => setTimeout(done, 200))],
  'a transition': ['<style>p{transition:margin-left 60ms}</style><p id=a>a</p>', () => { a.style.marginLeft = '90px'; return new Promise(done => setTimeout(done, 150)); }],
  'an animation of a drawing': ['<svg width=90 height=60><rect id=r width=20 height=20><animate attributeName=x values="0;60" dur=1s fill=freeze /></rect></svg><script>document.querySelector("svg").pauseAnimations()</script>', () => { document.querySelector('svg').setCurrentTime(0.8); }],
  'an animation in a file': [`<img src="${drawing('<polygon points="0,0 9,0 9,90"><animate attributeName="points" from="0,0 9,0 9,90" to="0,0 99,0 9,90" dur="2s" repeatCount="indefinite"/></polygon>')}">`, () => new Promise(done => setTimeout(done, 200))],
  'a drawing': ['<svg width=90 height=60><rect id=r width=20 height=20 /></svg>', () => { r.setAttribute('x', 40); }],
  'a drawing that is used': ['<svg width=90 height=60><defs><rect id=r width=20 height=20 /></defs><use href="#r"/></svg>', () => { r.setAttribute('fill', 'red'); }],
  'scrolling': ['<p>a</p><div style="height:3000px;background:linear-gradient(red,blue)"></div>', () => { scrollTo(0, 500); }],
  'scrolling of a box': ['<div id=a style="height:90px;overflow:auto"><p>a<p>b<p>c<p>d<p>e</div>', () => { a.scrollTop = 60; }],
  'scrolling of a field': ['<textarea id=a rows=2>a\nb\nc\nd\ne</textarea>', () => { a.scrollTop = 60; }],
  'a frame': ['<iframe src=/inner width=200 height=150></iframe>', () => { frames[0].document.querySelector('p').textContent = 'other'; }],
  'a canvas in a frame': ['<iframe src=/inner width=200 height=150></iframe>', () => { frames[0].document.querySelector('canvas').getContext('2d').fillRect(0, 0, 20, 20); }],
  'scrolling of a frame': ['<iframe src=/inner width=200 height=150></iframe>', () => { frames[0].scrollTo(0, 40); }],
  'a value': ['<input id=a value=a>', () => { a.value = 'b'; }],
  'a checked box': ['<input id=a type=checkbox>', () => { a.checked = true; }],
  'an option': ['<select id=a><option>One<option>Two</select>', () => { a.selectedIndex = 1; }],
  'progress': ['<progress id=a value=.1></progress>', () => { a.value = 0.8; }],
  'a range': ['<input id=a type=range value=10>', () => { a.value = 90; }],
  'an invalid field': ['<style>:invalid{background:red}</style><input id=a>', () => { a.setCustomValidity('no'); }],
  'details': ['<details id=a><summary>s</summary>more</details>', () => { a.open = true; }],
  'a dialog': ['<dialog id=a>dialog</dialog>', () => { a.showModal(); }],
  'a popover': ['<div id=a popover>popover</div>', () => { a.showPopover(); }],
  'focus': ['<button id=a>a</button>', () => { a.focus({focusVisible: true}); }],
  'a caret': ['<input id=a value=word>', () => { a.focus(); a.setSelectionRange(2, 2); }],
  'a selection': ['<p id=a>some words</p>', () => { getSelection().selectAllChildren(a); }],
  'less of a selection': ['<p id=a>some words</p><script>getSelection().selectAllChildren(a)</script>', () => { getSelection().setBaseAndExtent(a.firstChild, 2, a.firstChild, 5); }],
  'no selection': ['<p id=a>some words</p><script>getSelection().selectAllChildren(a)</script>', () => { getSelection().removeAllRanges(); }],
  'a selection in a field': ['<input id=a value=word><script>a.focus();a.setSelectionRange(1,1)</script>', () => { a.setSelectionRange(1, 3); }],
  'a highlight': ['<style>::highlight(h){background:yellow}</style><p id=a>some words</p>', () => { const r = new Range; r.selectNodeContents(a); CSS.highlights.set('h', new Highlight(r)); }],
  'no highlight': ['<style>::highlight(h){background:yellow}</style><p id=a>some words</p><script>{const r=new Range;r.selectNodeContents(a);CSS.highlights.set("h",new Highlight(r))}</script>', () => { CSS.highlights.clear(); }],
  'a state of an element': ['<style>x-a:state(on){background:red}</style><x-a>a</x-a><script>customElements.define("x-a",class extends HTMLElement{constructor(){super();this.i=this.attachInternals()}})</script>', () => { document.querySelector('x-a').i.states.add('on'); }],
  'a registered property': ['<style>p{color:var(--k)}</style><p>a</p>', () => { CSS.registerProperty({name: '--k', syntax: '<color>', inherits: true, initialValue: 'red'}); }],
  'a view transition': ['<p id=a>a</p>', async () => { const t = document.startViewTransition(() => { a.textContent = 'after'; }); await t.finished; }],
  'the target': ['<style>:target{color:red}</style><p id=a>a</p>', () => { location.hash = 'a'; }],
  'a pointer over it': ['<style>p:hover{background:red}</style><p>a</p>', page => page.mouse.move(20, 30), 'outside'],
  'a pressed button': ['<style>button:active{background:red}</style><button style="width:200px;height:90px">a</button>', async page => { await page.mouse.move(20, 30); await page.mouse.down(); }, 'outside'],
  'typing': ['<input autofocus id=a><script>a.focus()</script>', page => page.keyboard.type('w'), 'outside'],
  'a dark scheme': ['<style>@media(prefers-color-scheme:dark){p{background:black}}</style><p>a</p>', page => page.emulateMedia({colorScheme: 'dark'}), 'outside'],
  'a dark page': ['<meta name=color-scheme content="light dark"><p>a</p>', page => page.emulateMedia({colorScheme: 'dark'}), 'outside'],
  'print': ['<style>@media print{p{background:black}}</style><p>a</p>', page => page.emulateMedia({media: 'print'}), 'outside'],
  'forced colours': ['<style>@media(forced-colors:active){p{background:black}}</style><p>a</p>', page => page.emulateMedia({forcedColors: 'active'}), 'outside'],
  'the size of the window': ['<p style="text-align:right">a</p>', page => page.setViewportSize({width: 500, height: 300}), 'outside'],
  'another document': ['<p>a</p>', page => page.setContent('<p>other</p>'), 'outside'],
};
const views = {
  'a clip': {clip: {x: 9, y: 9, width: 300, height: 200, scale: 1}},
  'another place of the clip': {clip: {x: 12, y: 9, width: 300, height: 200, scale: 1}},
  'a scale': {clip: {x: 12, y: 9, width: 300, height: 200, scale: 2}},
  'JPEG': {format: 'jpeg', quality: 80},
  'another quality': {format: 'jpeg', quality: 20},
  'WebP': {format: 'webp', quality: 80},
  'PNG': {format: 'png'},
};
let browser;
try {
  const [line] = await once(host.stdout, 'data');
  browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const problems = [];
  const names = Object.keys(changes).filter(name => name.includes(process.argv[2] ?? ''));
  const context = await browser.newContext();
  const same = (a, b) => a === b || [a, b].map(pixels).reduce((x, y) => x.equals(y));
  for (const name of names) {
    const [html, change, where] = changes[name];
    const page = await context.newPage();
    await page.setViewportSize({width: 600, height: 400});
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.setContent('<!doctype html><style>body{margin:9px;font:20px Arial}</style>' + html);
    await page.evaluate(() => document.querySelector('video') && document.querySelector('video').readyState < 2 ? new Promise(done => { document.querySelector('video').onloadeddata = done; }) : 0);
    const cdp = await context.newCDPSession(page);
    const shot = async () => (await cdp.send('Page.captureScreenshot')).data;
    await shot();
    const before = await shot();
    await (where ? change(page) : page.evaluate(change));
    const after = await shot();
    // Without anything of the last pictures, for the frame it shows now.
    await cdp.send('Kitesurf.setPartialRaster', {enabled: false});
    const right = await shot();
    await cdp.send('Kitesurf.setPartialRaster', {enabled: true});
    if (after === before) problems.push(`${name}: ${same(right, before) ? 'no change' : 'the old picture'}`);
    else if (!/animated|running|in a file/.test(name) && !same(after, right)) problems.push(`${name}: another picture`);
    await page.close();
  }
  assert.deepEqual(problems, []);

  const page = await (await browser.newContext({viewport: {width: 600, height: 400}})).newPage();
  await page.setContent('<!doctype html><style>p{color:teal}</style><p>text</p>'.repeat(3));
  const cdp = await page.context().newCDPSession(page);
  const count = async () => (await cdp.send('Kitesurf.getRendererInfo')).partialFramesRendered;
  for (const [name, options] of Object.entries(views)) {
    const once = (await cdp.send('Page.captureScreenshot', options)).data, from = await count();
    const again = (await cdp.send('Page.captureScreenshot', options)).data;
    assert.equal(await count(), from + 1, `${name} is used again`);
    await cdp.send('Kitesurf.setPartialRaster', {enabled: false});
    const right = (await cdp.send('Page.captureScreenshot', options)).data;
    await cdp.send('Kitesurf.setPartialRaster', {enabled: true});
    assert.ok(once === again && (options.format === 'jpeg' || options.format === 'webp' ? once === right : same(once, right)), name);
  }
  // Noise doesn't pack: 17 MB of pixels are more than what is kept.
  await page.setContent('<!doctype html><canvas id=c width=2400 height=2400></canvas>');
  await page.evaluate(() => {
    const x = c.getContext('2d'), d = x.createImageData(2400, 2400), words = new Uint32Array(d.data.buffer);
    for (let i = 0, n = 1; i < words.length; i++) { n ^= n << 13; n ^= n >>> 17; n ^= n << 5; words[i] = n | 0xff000000; }
    x.putImageData(d, 0, 0);
  });
  const large = {captureBeyondViewport: true, clip: {x: 0, y: 0, width: 2400, height: 2400, scale: 1}}, from = await count();
  await cdp.send('Page.captureScreenshot', large);
  await cdp.send('Page.captureScreenshot', large);
  assert.equal(await count(), from, 'a picture that is too large is not kept');
  console.log(`ok   ${Object.keys(changes).length} changes give a new picture, and none gives the last one`);
} finally {
  await browser?.close().catch(() => {});
  host.kill();
  server.closeAllConnections();
  server.close();
}
function pixels(data) {
  const png = Buffer.from(data, 'base64'), parts = [];
  for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) if (png.toString('latin1', at + 4, at + 8) === 'IDAT') parts.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
  return inflateSync(Buffer.concat(parts));
}
