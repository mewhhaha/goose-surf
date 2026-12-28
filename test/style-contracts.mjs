// Page checks for the cascade: container queries, scopes, shadow trees,
// registered properties, functions, schemes, and what they come to on screen.
import assert from 'node:assert/strict';
import { colors } from '../tools/reference-png.mjs';

const RESET = '<!doctype html><style>body{margin:0;font:10px/10px monospace}</style>';
const said = (page, selector, name, pseudo = null) => page.evaluate(([s, p, q]) =>
  [...document.querySelectorAll(s)].map(n => getComputedStyle(n, q).getPropertyValue(p)), [selector, name, pseudo]);
const sizes = (page, selector) => page.evaluate(s => [...document.querySelectorAll(s)].map(n => {
  const r = n.getBoundingClientRect();
  return [r.x, r.y, r.width, r.height].map(Math.round).join();
}), selector);
// The colours at some points, as #rrggbb.
const seen = async (page, points, width = 200, height = 200) => {
  const shot = colors(await page.screenshot({ clip: { x: 0, y: 0, width, height } }), width, height);
  return points.map(([x, y]) => '#' + Buffer.from(shot.subarray((y * width + x) * 3, (y * width + x) * 3 + 3)).toString('hex'));
};
const GREEN = 'rgb(0, 128, 0)', RED = 'rgb(255, 0, 0)';

export const containerQueries = async ({ page }) => {
  await page.setContent(`${RESET}<style>.c{container-type:inline-size}#a{width:200px}#b{width:50%}p{margin:0;color:red}
    @container (width >= 150px){p{color:green}}@container not (width > 150px){i{color:green}}
    #n{container-name:n;width:300px}@container n (width = 300px){#d{width:50cqw}}
    #s{container:s / inline-size;--x: 1}@container style(--x: 1){u{color:green}}</style>
    <div id=a class=c><p></p><div id=b class=c><p></p><i></i></div></div>
    <div id=n class=c><div id=d></div></div><div id=s><u></u></div>`);
  assert.deepEqual(await said(page, 'p,i,u', 'color'), [GREEN, RED, GREEN, GREEN]);
  assert.deepEqual(await said(page, '#d', 'width'), ['150px']);
  await page.evaluate(() => { a.style.width = '400px'; s.style.setProperty('--x', 2); });
  assert.deepEqual(await said(page, 'p,i,u', 'color'), [GREEN, GREEN, 'rgb(0, 0, 0)', 'rgb(0, 0, 0)']);
};
export const registeredProperties = async ({ page }) => {
  await page.setContent(`${RESET}<style>@property --l{syntax:"<length>";inherits:false;initial-value:3px}@property --c{syntax:"<color>+";inherits:true;initial-value:red}
    #a{font-size:20px;--l:2em;--c:green blue}#b{--l:wrong}#c{--l:calc(1px + 1em)}</style><div id=a><div id=b></div><div id=c></div></div>`);
  assert.deepEqual(await said(page, 'div', '--l'), ['40px', '3px', '21px']);
  assert.deepEqual(await said(page, '#b', '--c'), ['rgb(0, 128, 0) rgb(0, 0, 255)']);
};
export const scopedRules = async ({ page }) => {
  await page.setContent(`${RESET}<style>@scope (.a) to (.b){p{color:green}:scope{outline-width:3px}}.t{.u &{color:green}&.v{color:green}}</style>
    <div class=a><p></p><div class=b><p></p><div class=a><p></p></div></div></div><p></p><div class=u><b class=t></b></div><b class="t v"></b><b class=t></b>`);
  assert.deepEqual(await said(page, 'p,b', 'color'), [GREEN, 'rgb(0, 0, 0)', GREEN, 'rgb(0, 0, 0)', GREEN, GREEN, 'rgb(0, 0, 0)']);
};
export const partsAndSlots = async ({ page }) => {
  await page.setContent(`${RESET}<style>x-a::part(p){color:green;--o:page}@keyframes k{from{width:10px}}q{quotes:auto;display:block}</style>
    <x-a id=h><template shadowrootmode=open><style>:host::part(p){color:red;font-size:12px}::slotted(b){color:green}@keyframes k{from{width:30px}}.k{animation:k 1s paused}</style>
      <i part=p>x</i><slot></slot><div class=k></div></template><b>x</b><div id=k style="animation:k 1s paused"></div></x-a>
    <q id=f lang=fr>x</q><q id=g lang=de>x</q><q id=j lang=ja>x</q>`);
  assert.deepEqual(await page.evaluate(() => {
    const i = getComputedStyle(h.shadowRoot.querySelector('i')), inner = h.shadowRoot.querySelector('.k');
    return [i.color, i.fontSize, getComputedStyle(h.querySelector('b')).color, getComputedStyle(inner).width, getComputedStyle(k).width];
  }), [GREEN, '12px', GREEN, '30px', '10px']);
};
// Elements made while their parents are, and the order things are told in.
export const nestedCustomElements = async ({ page }) => {
  await page.setContent(`${RESET}<x-out></x-out>`);
  assert.deepEqual(await page.evaluate(() => {
    const said = [];
    customElements.define('x-in', class extends HTMLElement { constructor() { super(); said.push('in'); } connectedCallback() { said.push('in connected'); } });
    customElements.define('x-out', class extends HTMLElement {
      constructor() { super(); said.push('out'); this.attachShadow({ mode: 'open' }).innerHTML = '<x-in></x-in>'; }
      connectedCallback() { said.push('out connected'); }
    });
    return said;
  }), ['out', 'in', 'in connected', 'out connected']);
};
export const styleFunctions = async ({ page }) => {
  await page.setContent(`${RESET}<style>@function --twice(--v <length>) returns <length>{result:calc(2 * var(--v))}@function --pick(--a, --b: 7px){result:var(--b);@media (width > 1px){result:var(--a)}}
    #a{width:--twice(8px);height:--pick(5px)}#b{width:--twice(red);height:3px}@keyframes k{from{height:--twice(4px)}}#c{animation:k 1s paused}</style><div id=a></div><div id=b></div><div id=c></div>`);
  assert.deepEqual(await sizes(page, '#a,#c'), ['0,0,16,5', `0,8,${await page.evaluate(() => innerWidth)},8`]);
};
// Logical names stand for others when the text turns, in transitions and keyframes too.
export const logicalMotion = async ({ page }) => {
  await page.setContent(`${RESET}<style>#a{margin-inline-start:0;transition:margin-inline 100s steps(2,start)}#b{writing-mode:vertical-rl;animation:k 1s paused}@keyframes k{from{inline-size:30px;width:20px}}</style><div id=a></div><div id=b></div>`);
  assert.deepEqual(await page.evaluate(() => {
    getComputedStyle(a).marginLeft; a.style.marginInlineStart = '40px';
    const names = [getComputedStyle(a).marginLeft, ...a.getAnimations().map(x => x.transitionProperty), getComputedStyle(b).width, getComputedStyle(b).height];
    b.style.writingMode = 'horizontal-tb';
    return [...names, getComputedStyle(b).width];
  }), ['20px', 'margin-left', '20px', '30px', '20px']);
};
export const mediaNumbers = async ({ page }) => {
  await page.setContent(RESET);
  assert.deepEqual(await page.evaluate(() => ['(width >= calc(10px * 2))', '(1px < width < 90000px)', '(aspect-ratio > 0/1)', '(min-width: -1px)', '(width: 5)', 'not (foo)', '(prefers-color-scheme: light)'].map(q => matchMedia(q).matches)),
    [true, true, true, true, false, false, true]);
};
export const colourArguments = async ({ page }) => {
  await page.setContent(`${RESET}<style>p{color:green}#a{color:hsl(0,255,128)}#b{color:hsl(0%,100%,50%)}#c{color:hsl(120deg,100%,25.1%,)}#d{color:rgb(1 2% 3 / 1 2)}</style>
    <p id=a></p><p id=b></p><p id=c></p><p id=d></p><p style="color:hsl(133.333333grad,100%,25.1%)"></p><p style="color:hsl(120 100 25.1 / 100%)"></p><p style="color:activecaption"></p>`);
  assert.deepEqual(await said(page, 'p', 'color'), [GREEN, GREEN, GREEN, GREEN, GREEN, GREEN, 'rgb(255, 255, 255)']);
};
// A profile in a picture says what its colours are. This one swaps red and green and is linear.
const SWAPPED = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAlGlDQ1BwAAB42mNgYLRgAAImAQaG3LySoiB3J4WIyCgFBiSQmFxcwIAXfLvGwAiiL+sykA7Yi4AWAukbQCySDmG/AbGTwGywwSLlJQUlQLYIiF0UEuQMZGsA2QLpSOwkJDbCD0nTGBi2tzMwSNxBiOUvYWCw+MbAwNyPEFNZxMDA38zAsO0QQgzhr+TSojKoexlBQgBJEieszqO5xAAAABBJREFUeJxjaGBgACIGCAUAEA4CASNizSIAAAAASUVORK5CYII=';
export const pictureProfiles = async ({ page }) => {
  await page.setContent(`${RESET}<img src="${SWAPPED}" style="width:20px;height:20px;display:block"><div style="height:20px;width:20px;background:url(${SWAPPED})"></div>`);
  await page.waitForFunction(() => document.images[0].complete);
  const [a, b] = await seen(page, [[10, 10], [10, 30]]);
  assert.equal(a, b);
  assert.ok(Math.abs(parseInt(a.slice(3, 5), 16) - 188) < 3 && parseInt(a.slice(1, 3), 16) < 6 && parseInt(a.slice(5), 16) < 6, a);
};
export const lightAndDark = async ({ page }) => {
  await page.setContent(`${RESET}<style>div{height:20px;background-image:light-dark(linear-gradient(red,red),linear-gradient(blue,blue))}#b{color-scheme:dark}#c{background-image:light-dark(none,linear-gradient(red,red)),linear-gradient(lime,lime)}
    #d{background:image-set(light-dark(linear-gradient(red,red),linear-gradient(#010203,#010203)) 1x);color-scheme:dark}</style><div></div><div id=b></div><div id=c></div><div id=d></div>`);
  assert.deepEqual(await seen(page, [[5, 10], [5, 30], [5, 50], [5, 70]]), ['#ff0000', '#0000ff', '#00ff00', '#010203']);
};
// A dark page has a dark canvas, and a frame of another scheme has one of its own.
export const darkPages = async ({ page }) => {
  await page.setContent(`<!doctype html><meta name=color-scheme content=dark><style>body{margin:0}iframe,input{border:0;display:block;width:60px;height:40px;margin:0;padding:0}</style>
    <iframe srcdoc="<meta name=color-scheme content=dark>"></iframe><iframe srcdoc="<meta name=color-scheme content=light>x"></iframe><input><p style="color:initial">x`);
  await page.waitForTimeout(100);
  assert.deepEqual(await seen(page, [[100, 10], [30, 20], [50, 70], [30, 100]]), ['#121212', '#121212', '#ffffff', '#3b3b3b']);
  assert.deepEqual(await said(page, 'p', 'color'), ['rgb(255, 255, 255)']);
};
export const selectedText = async ({ page }) => {
  await page.setContent(`<!doctype html><style>body{margin:0;font:20px/20px Ahem,monospace}p{margin:0;background:#ffff00;width:100px}</style><p id=a style="color:transparent">&nbsp;&nbsp;&nbsp;</p>`);
  await page.evaluate(() => getSelection().selectAllChildren(a));
  assert.deepEqual(await seen(page, [[5, 10], [95, 10]]), ['#33679e', '#ffff00']);
};
// What isn't an element's own size still shows it: gradients as content, and
// controls that are asked to be parts of a table.
export const generatedPictures = async ({ page }) => {
  await page.setContent(`${RESET}<style>#a::before{content:linear-gradient(lime,lime);display:block;width:30px;height:20px}#b{content:linear-gradient(red,red);width:10px;height:10px}</style><div id=a></div><div id=b></div>
    <button id=c style="display:table-row"></button><input id=d style="display:table"><button id=e style="display:flex"></button>`);
  assert.deepEqual(await seen(page, [[10, 10], [5, 25]]), ['#00ff00', '#ff0000']);
  assert.deepEqual(await said(page, '#d,#e', 'display'), ['block', 'flex']);
};
export const pixelatedPictures = async ({ page }) => {
  await page.setContent(`${RESET}<img id=a style="image-rendering:pixelated;width:10px;height:10px;display:block"><img id=b style="width:10px;height:10px;display:block">`);
  await page.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = c.height = 40;
    const g = c.getContext('2d');
    for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) { g.fillStyle = (x + y) & 1 ? '#fff' : '#000'; g.fillRect(x, y, 1, 1); }
    a.src = b.src = c.toDataURL();
    await Promise.all([a.decode(), b.decode()]);
  });
  const [one, two] = await seen(page, [[4, 4], [4, 14]]);
  assert.ok(one === '#000000' || one === '#ffffff', one);
  assert.ok(two !== '#000000' && two !== '#ffffff', two);
};
// The first line of a block shows what moves in it as well.
export const movingFirstLine = async ({ page }) => {
  await page.setContent(`${RESET}<style>p{margin:0}p::first-line{color:orange}span{background:#000;transition:background-color 1000s steps(2,start)}.l{background:#0f0}</style><p><span id=s>&nbsp;&nbsp;<br>&nbsp;&nbsp;</span></p>`);
  await page.evaluate(() => { s.offsetTop; s.className = 'l'; s.offsetTop; for (const a of document.getAnimations()) { a.pause(); a.currentTime = 1000; } });
  const [one, two] = await seen(page, [[4, 5], [4, 15]]);
  assert.equal(one, two);
  assert.match(one, /^#00(7f|80)00$/);
};
// Leaving a page's own dialogs: one request at a time, and no way to hold on for ever.
export const closeWatchers = async ({ page }) => {
  await page.setContent(`${RESET}<button id=b>x</button>`);
  await page.evaluate(() => {
    window.said = [];
    for (const name of ['one', 'two']) { const w = new CloseWatcher(); w.onclose = () => said.push(name); }
  });
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  assert.deepEqual(await page.evaluate(() => said), ['two', 'one']);
  await page.click('#b');
  await page.evaluate(() => { said = []; const w = new CloseWatcher(); w.oncancel = e => { said.push(`cancel ${e.cancelable}`); e.preventDefault(); }; w.onclose = () => said.push('close'); });
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  assert.deepEqual(await page.evaluate(() => said), ['cancel true', 'cancel false', 'close']);
};
export const fullscreenElements = async ({ page }) => {
  await page.setContent(`${RESET}<button id=b>x</button><div id=d inert>y</div>`);
  await page.evaluate(() => { window.said = []; document.onfullscreenchange = e => said.push(`${e.target.id || e.target.nodeName} ${!!document.fullscreenElement}`); b.onclick = () => d.requestFullscreen(); });
  await page.click('#b');
  await page.waitForFunction(() => document.fullscreenElement === d && said.length);
  assert.deepEqual(await page.evaluate(() => [d.matches(':fullscreen'), getComputedStyle(d).position, getComputedStyle(d).left]), [true, 'fixed', '0px']);
  await page.evaluate(() => document.exitFullscreen());
  await page.waitForFunction(() => !document.fullscreenElement && said.length > 1);
  assert.deepEqual(await page.evaluate(() => said), ['d true', 'd false']);
};
export const scrollStates = async ({ page }) => {
  await page.setContent(`${RESET}<style>#s{height:50px;overflow:auto;width:100px}#k{position:sticky;top:0;height:10px;container-type:scroll-state}@container scroll-state(stuck: top){i{color:green}}
    #b{container-type:scroll-state;overflow:auto;height:20px;width:20px}@container scroll-state(scrollable: bottom){u{color:green}}</style>
    <div id=s><div style="height:20px"></div><div id=k><i></i></div><div style="height:500px"></div></div><div id=b><u></u><div style="height:90px"></div></div>`);
  const frames = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  await frames();
  assert.deepEqual(await said(page, 'i,u', 'color'), ['rgb(0, 0, 0)', GREEN]);
  await page.evaluate(() => { s.scrollTop = 60; b.scrollTop = 70; });
  await frames();
  assert.deepEqual(await said(page, 'i,u', 'color'), [GREEN, 'rgb(0, 0, 0)']);
};
export const zoomedLengths = async ({ page }) => {
  await page.setContent(`${RESET}<style>#a{zoom:2;font-size:10px;width:2em;height:1lh;line-height:15px;transform:translateX(5px)}#b{zoom:.5;width:calc(10px + 2rem);height:10%}</style><div id=a></div><div style="height:100px"><div id=b></div></div>`);
  assert.deepEqual(await sizes(page, '#a,#b'), ['10,0,40,30', '0,30,21,10']);
  assert.deepEqual(await said(page, '#a,#b', 'width'), ['20px', '42px']);
};
// Transforms of their own, in three dimensions, and what counts as their box.
export const transformedBoxes = async ({ page }) => {
  await page.setContent(`${RESET}<style>div{width:40px;height:20px}#a{translate:10px 5px;scale:2;transform-origin:0 0}#b{rotate:90deg;transform-box:content-box;transform-origin:0 100%;padding:0 0 10px;height:10px}
    #c{perspective:100px;perspective-origin:0 0}#d{transform:translateZ(50px);transform-origin:0 0;background:lime}</style><div id=a></div><div id=b></div><div id=c><div id=d></div></div>`);
  assert.deepEqual(await sizes(page, '#a,#b,#d'), ['10,5,80,40', '-10,30,20,40', '0,40,80,40']);
  assert.deepEqual(await seen(page, [[75, 75], [85, 75]]), ['#00ff00', '#ffffff']);
};
export const maskedBoxes = async ({ page }) => {
  await page.setContent(`${RESET}<style>div{width:40px;height:40px;background:#0f0}#a{mask:linear-gradient(#000,#000) 0 0/20px 20px no-repeat}#b{mask:linear-gradient(#000,#000),linear-gradient(#000,#000) 0 0/20px 20px no-repeat;mask-composite:exclude}
    #c{clip-path:inset(0 20px 0 0)}#d{clip-path:circle(10px at 10px 10px)}</style><div id=a></div><div id=b></div><div id=c></div><div id=d></div>`);
  assert.deepEqual(await seen(page, [[10, 10], [30, 30], [10, 50], [30, 70], [10, 100], [30, 100], [10, 130], [30, 150]]),
    ['#00ff00', '#ffffff', '#ffffff', '#00ff00', '#00ff00', '#ffffff', '#00ff00', '#ffffff']);
};
export const layeredBackgrounds = async ({ page }) => {
  await page.setContent(`${RESET}<style>div{width:40px;height:20px}#a{border:10px solid transparent;background:linear-gradient(#0f0,#0f0) padding-box,linear-gradient(#00f,#00f) border-box}
    #b{background:linear-gradient(90deg,#f00 50%,#00f 0) right 10px top 0/20px 20px no-repeat}#c{background:linear-gradient(#f0f,#f0f) 0 0/10px 10px space no-repeat}</style><div id=a></div><div id=b></div><div id=c></div>`);
  assert.deepEqual(await seen(page, [[5, 5], [30, 20], [5, 50], [15, 50], [25, 50], [35, 50], [5, 65], [35, 65], [5, 75]]),
    ['#0000ff', '#00ff00', '#ffffff', '#ff0000', '#0000ff', '#ffffff', '#ff00ff', '#ff00ff', '#ffffff']);
};
// What a style will change makes a box others are placed in, and floats keep to their shape.
export const announcedChanges = async ({ page }) => {
  await page.setContent(`${RESET}<style>.w{width:50px;height:20px;margin-left:30px}.w i{position:fixed;left:5px;width:5px;height:5px}</style><div class=w style="will-change:transform"><i></i></div><div class=w style="will-change:opacity"><i></i></div>
    <div style="width:100px;line-height:20px"><p style="float:left;margin:0;width:40px;height:40px;shape-outside:url('data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%2240%22 height=%2240%22><rect width=%2220%22 height=%2240%22/></svg>')"></p><b id=x>x</b></div>`);
  await page.waitForTimeout(100);
  assert.deepEqual((await sizes(page, 'i')).map(x => x.split(',')[0]), ['35', '5']);
  assert.equal(await page.evaluate(() => new Promise(r => requestAnimationFrame(() => r(x.getBoundingClientRect().x)))), 20);
};
export const olderNames = async ({ page }) => {
  await page.setContent(`${RESET}<div id=a style="-webkit-transform:scale(2);-webkit-border-radius:3px;-webkit-box-sizing:border-box;-webkit-flex-grow:2"></div>`);
  assert.deepEqual(await page.evaluate(() => {
    const c = getComputedStyle(a);
    return [a.style.transform, c.borderTopLeftRadius, c.webkitBoxSizing, c.flexGrow, c.getPropertyValue('-webkit-transform')];
  }), ['scale(2)', '3px', 'border-box', '2', 'matrix(2, 0, 0, 2, 0, 0)']);
};
// A sheet that is taken away keeps its rules, and one in a shadow tree has no title.
export const detachedSheets = async ({ page }) => {
  await page.setContent(`${RESET}<style id=t title=x>b{color:red}</style><div id=h></div>`);
  assert.deepEqual(await page.evaluate(() => {
    const own = t, sheet = own.sheet; own.remove();
    h.attachShadow({ mode: 'open' }).innerHTML = '<style title=y>i{color:red}</style>';
    return [sheet.title, sheet.cssRules.length, sheet.ownerNode, own.sheet, h.shadowRoot.styleSheets[0].title];
  }), ['x', 1, null, null, null]);
};
// A letter larger than the page.
export const hugeLetters = async ({ page }) => {
  await page.setContent(`${RESET}<div style="font:3600px/1 monospace;margin:-1500px 0 0 -900px">M</div><p id=a>x</p>`);
  const shot = colors(await page.screenshot({ clip: { x: 0, y: 0, width: 400, height: 400 } }), 400, 400);
  let dark = 0;
  for (let i = 0; i < shot.length; i += 3) if (shot[i] < 40) dark++;
  assert.ok(dark > 20000, String(dark));
  assert.equal(await page.evaluate(() => a.textContent), 'x');
};
// The part of a drawing that an address asks for, and the scheme of what shows it.
export const picturedSchemes = async ({ page }) => {
  await page.setContent(`${RESET}<style>i{display:block;width:40px;height:20px}img{display:block}</style><body>`);
  await page.evaluate(async () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><style>g{display:none}g:target{display:inline}rect{fill:red}@media (prefers-color-scheme:dark){rect{fill:lime}}</style><g id="a"><rect width="20" height="20"/></g><g id="b"><rect x="20" width="20" height="20"/></g></svg>`;
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    for (const [scheme, part] of [['light', 'a'], ['dark', 'b']]) {
      document.body.insertAdjacentHTML('beforeend', `<img style="color-scheme:${scheme}" src="${url}#${part}"><i style="color-scheme:${scheme};background:url(${url}#${part})"></i><i style="background:#00f;mask-image:url(${url}#${part})"></i>`);
    }
    await Promise.all([...document.images].map(x => x.decode()));
  });
  await page.waitForTimeout(100);
  assert.deepEqual(await seen(page, [10, 30, 50, 70, 90, 110].flatMap(y => [[10, y], [30, y]])),
    ['#ff0000', '#ffffff', '#ff0000', '#ffffff', '#0000ff', '#ffffff', '#ffffff', '#00ff00', '#ffffff', '#00ff00', '#ffffff', '#0000ff']);
};
// Attributes with a namespace, and an anchor's name in the tree of the rule that asks for it.
export const treesAndNames = async ({ page }) => {
  await page.setContent(`${RESET}<style>@namespace x url(http://www.w3.org/1999/xlink);b[x|href]{color:green}b[href]{outline-width:3px}
    #a{position:absolute;left:30px;top:10px;width:20px;height:10px;anchor-name:--a}x-p::part(p){position:absolute;left:anchor(--a right)}</style>
    <b></b><b></b><div id=a></div><x-p id=h></x-p>`);
  assert.deepEqual(await page.evaluate(() => {
    const [one, two] = document.querySelectorAll('b');
    one.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', '#'); two.setAttribute('href', '#');
    h.attachShadow({ mode: 'open' }).innerHTML = '<i part=p>x</i>';
    return [one, two].map(x => getComputedStyle(x).color).concat(h.shadowRoot.querySelector('i').getBoundingClientRect().x);
  }), [GREEN, 'rgb(0, 0, 0)', 50]);
};
// Values as they are computed where nothing is laid out, and what ends a sheet.
export const computedForms = async ({ page }) => {
  await page.setContent(`${RESET}<div id=n style="display:none;width:min(2em,50%);margin-left:max(1px,5%);--t:b;--u:a/* x */var(--t);--v:var(--t)'q'"></div>`);
  assert.deepEqual(await page.evaluate(() => {
    const c = getComputedStyle(n), sheet = document.head.appendChild(document.createElement('style'));
    sheet.textContent = '.a{}--x:hover{}.b{--y:foo\\';
    const m = new DOMMatrix([1, -.5, .5, 2, 10, 20]);
    return [c.width, c.marginLeft, c.getPropertyValue('--u'), sheet.sheet.cssRules.length, sheet.sheet.cssRules[1].style.getPropertyValue('--y'),
      m.multiply(m.inverse()).isIdentity, new FontFace('a, b', 'url(x)').family, new FontFace('a b', 'url(x)').family];
  }), ['min(20px, 50%)', 'max(1px, 5%)', 'a/**/b', 2, 'foo\ufffd', true, '"a, b"', '"a b"']);
};
export const namedPaint = async ({ page }) => {
  await page.setContent(`${RESET}<svg><rect id=r fill=red width=10 height=10 /></svg>`);
  assert.equal(await page.evaluate(() => { const a = r.animate({ fill: ['red', 'blue'] }, 100); a.pause(); a.currentTime = 50; return getComputedStyle(r).fill; }), 'rgb(128, 0, 128)');
};
// A page that asks early waits for the fonts that what comes later needs.
export const earlyFontsReady = async ({ page }) => {
  await page.setContent(`${RESET}<script>window.said=[];document.fonts.ready.then(()=>said.push(!!document.getElementById('z')))</script><p>x</p><b id=z>y</b>`);
  assert.deepEqual(await page.evaluate(() => document.fonts.ready.then(() => said)), [true]);
};
// The quick routes for names, rules and elements give what the slow ones do.
export const quickRoutes = async ({ page }) => {
  await page.setContent(`${RESET}<style>@layer a{@view-transition{navigation:auto}}</style><p id=n style="color:red"></p>`);
  assert.deepEqual(await page.evaluate(() => {
    n.setAttribute('at', 'one'); n.setAttributeNS('urn:x', 'at', 'two');
    const [style, plain, named] = [...n.attributes].slice(1);
    const names = [style.value, plain.value, named.value];
    const layer = document.styleSheets[document.styleSheets.length - 1].cssRules[0];
    const wrong = [];
    for (let i = 0; i < 300; i++) {
      const o = [0, 1]; Object.defineProperty(o, '2', { enumerable: true, writable: false, value: 100 });
      const got = [structuredClone(o).join(), o.hasOwnProperty('2'), Object.hasOwn(o, 2), Object.hasOwn(o, 3), [, 1].hasOwnProperty(0)].join(' ');
      if (got !== '0,1,100 true true false false') wrong.push(got);
    }
    return [names, layer.cssRules[0].constructor.name, wrong];
  }), [['color:red', 'one', 'two'], 'CSSViewTransitionRule', []]);
};
