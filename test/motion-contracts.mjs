// Transitions that turn back, what is at a point, trimmed margins, and
// scrolling something into view.
import assert from 'node:assert/strict';

const RESET = '<!doctype html><style>body{margin:0;font:10px/10px monospace}</style>';

// A transition that turns back halfway takes as long as it had been going.
export const turnedTransition = async ({ page }) => {
  await page.setContent(`${RESET}<style>div{width:100px;transition:width 10s linear}.to{width:300px}</style><div></div>`);
  assert.deepEqual(await page.evaluate(() => {
    const n = document.querySelector('div'), out = [getComputedStyle(n).width];
    const turn = () => { n.classList.toggle('to'); getComputedStyle(n).width; return n.getAnimations()[0]; };
    turn().currentTime = 2500;
    out.push(getComputedStyle(n).width);
    const back = turn();
    out.push(back.effect.getComputedTiming().activeDuration);
    // Turning again counts from where the first one would be by now.
    back.currentTime = 1250;
    out.push(getComputedStyle(n).width, turn().effect.getComputedTiming().activeDuration);
    return out;
  }), ['100px', '150px', 2500, '125px', 8750]);
};
// While it runs, a transition shows over an author's !important, though not
// over the browser's own.
export const importantTransition = async ({ page }) => {
  await page.setContent(`${RESET}<style>div{width:100px !important;transition:width 10s linear}.to{width:300px !important}
    marquee{transition:overflow 10s linear allow-discrete}.seen{overflow:visible}</style><div></div><marquee></marquee>`);
  assert.deepEqual(await page.evaluate(() => {
    const n = document.querySelector('div'), m = document.querySelector('marquee');
    getComputedStyle(n).width; getComputedStyle(m).overflow;
    n.className = 'to'; m.className = 'seen';
    getComputedStyle(n).width;
    n.getAnimations()[0].currentTime = 5000;
    return [getComputedStyle(n).width, getComputedStyle(m).overflowX];
  }), ['200px', 'hidden']);
};
// An animation ends with the box of its element, and the page hears of it.
export const removedAnimations = async ({ page }) => {
  await page.setContent(`${RESET}<style>@keyframes k{to{width:9px}}div{animation:k 100s}</style>`);
  assert.deepEqual(await page.evaluate(async () => {
    const n = document.createElement('div'), out = [];
    document.body.append(n);
    n.addEventListener('animationcancel', e => out.push(e.type + ' ' + e.animationName));
    const [a] = n.getAnimations();
    // It is only cancelled for the page once the page was told of its start.
    await new Promise(done => n.addEventListener('animationstart', done));
    n.remove();
    for (let i = 0; i < 20 && !out.length; i++) await new Promise(requestAnimationFrame);
    return [...out, a.playState, document.getAnimations().length];
  }), ['animationcancel k', 'idle', 0]);
};
// Everything at a point, from the top down: inline elements around a box, what
// is under a negative margin, and a pseudo-element apart from its element.
export const allAtPoint = async ({ page }) => {
  await page.setContent(`${RESET}<style>div{position:relative}#c,#e{position:absolute;top:100px;left:0;width:50px;height:50px}#c::before{content:"";position:absolute;inset:0;z-index:1}</style>
    <div id=a><span id=s><i id=i style="position:relative">text</i></span></div>
    <div id=o style="height:40px;position:static"><p id=p style="margin:0 0 -40px;width:50px;height:40px"></p>text</div>
    <div id=c></div><div id=e></div><svg id=v style="position:absolute;top:200px;left:0" width=50 height=50><rect id=r width=50 height=50 /><rect id=q width=50 height=50 /></svg>`);
  const at = (x, y) => page.evaluate(([x, y]) => document.elementsFromPoint(x, y).map(n => n.id || n.localName).join(), [x, y]);
  assert.equal(await at(5, 5), 'i,s,a,body,html');
  assert.equal(await at(5, 15), 'p,o,body,html');
  assert.equal(await at(5, 105), 'c,e,c,html');
  assert.equal(await at(5, 205), 'q,r,v,html');
  assert.equal(await page.evaluate(() => document.elementFromPoint(5, 15).id), 'o');
  assert.equal(await page.evaluate(() => document.elementsFromPoint(-1, 5).length), 0);
  // A slot has no box, but is hit where it shows its own text. Other elements
  // without a box are not, nor is a slot that shows what the page gave it.
  assert.deepEqual(await page.evaluate(() => {
    document.body.innerHTML = '<p id=h></p><p id=g>text</p><p id=n><b style="display:contents">text</b></p>';
    const from = (root, n) => { const r = n.getBoundingClientRect(); return root.elementsFromPoint(r.x + 5, r.y + 5).map(e => e.id || e.localName).join(); };
    const inside = n => { const s = n.attachShadow({ mode: 'open' }); s.innerHTML = '<div><slot>other</slot></div>'; return from(s, n); };
    return [inside(h), from(document, h), inside(g), from(document, n)];
  }), ['slot,div,h,body,html', 'h,body,html', 'div,g,body,html', 'n,body,html']);
};
// Empty boxes at a trimmed end sit right after the last one with a height, on
// whatever level they are.
export const trimmedEnds = async ({ page }) => {
  await page.setContent(`${RESET}<style>div{margin:0}.trim{margin-trim:block-end}.h{height:50px;margin-bottom:40px}.m{margin:50px 0}</style>
    <div class=trim id=a><div class=h></div><div class=m></div><div class=m></div></div>
    <div class=trim id=b><div><div class=h></div><div class=m></div></div><div class=m></div></div>
    <div class=trim id=c><div class=m></div></div><div id=d></div>`);
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.trim,.m,#d')].map(n => n.getBoundingClientRect().top)),
    [0, 50, 50, 50, 100, 100, 100, 100, 100]);
};
// The margins of what spans all columns are trimmed at the edges of the set.
export const trimmedSpanners = async ({ page }) => {
  await page.setContent(`${RESET}<style>.set{columns:2;width:100px}.all{column-span:all;margin:20px 0;height:20px}</style>
    <div class=set style="margin-trim:block"><div class=all></div><div class=all></div></div>
    <div class=set style="margin-trim:block-start"><div class=all></div></div>
    <div class=set style="margin-trim:block-end"><div class=all></div></div>`);
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.set')].map(n => n.offsetHeight)), [60, 40, 40]);
};
// Only what holds an element scrolls to show it: a box that a positioned one
// escapes stays, and a slot that scrolls counts.
export const revealed = async ({ page }) => {
  await page.setContent(`${RESET}<style>.s{width:100px;height:100px;overflow:scroll;scrollbar-width:none}.t{height:300px}</style>
    <div class=s id=a><div class=t></div><div class=s id=b style="position:absolute;top:150px"><div class=t></div><p id=p style="margin:0;height:100px"></p></div></div>
    <div id=host><div class=t></div><p id=q style="margin:0;height:50px"></p></div>`);
  assert.deepEqual(await page.evaluate(() => {
    const root = document.getElementById('host').attachShadow({ mode: 'open' });
    root.innerHTML = '<slot style="display:block;overflow:hidden;width:100px;height:50px"></slot>';
    const at = id => document.getElementById(id);
    at('p').scrollIntoView();
    at('q').scrollIntoView();
    return [at('a').scrollTop, at('b').scrollTop, root.firstChild.scrollTop];
  }), [0, 300, 300]);
};
// Lists of media tell their listeners in the order that they were made.
export const mediaOrder = async ({ page }) => {
  await page.setContent(`${RESET}<iframe style="width:200px;height:100px"></iframe>`);
  assert.deepEqual(await page.evaluate(async () => {
    const frame = document.querySelector('iframe'), out = [];
    const lists = ['(max-width: 150px)', '(max-width: 160px)'].map(q => frame.contentWindow.matchMedia(q));
    for (const i of [1, 0]) lists[i].addEventListener('change', () => out.push(i));
    frame.style.width = '100px';
    for (let i = 0; i < 20 && out.length < 2; i++) await new Promise(requestAnimationFrame);
    const { screen } = frame.contentWindow;
    frame.remove();
    return [...out, screen.width, screen.availHeight, screen.colorDepth];
  }), [0, 1, 0, 0, 24]);
};
// Offsets are measured from the outside of an inline element, and what sets up
// a 3D scene is an offset parent.
export const offsetParents = async ({ page }) => {
  await page.setContent(`${RESET}<div dir=rtl style="width:300px">a <span style="position:relative;border:10px solid;padding:5px">bb<i style="display:inline-block;width:5px;height:5px"></i></span></div>
    <div id=d style="transform-style:preserve-3d"><b></b></div>`);
  assert.deepEqual(await page.evaluate(() => {
    const i = document.querySelector('i'), s = document.querySelector('span');
    return [i.offsetLeft === Math.round(i.getBoundingClientRect().left - s.getBoundingClientRect().left), document.querySelector('b').offsetParent.id];
  }), [true, 'd']);
};
// Only opacities stop at 1, not the other numbers of a drawing's lines.
export const strokeNumbers = async ({ page }) => {
  await page.setContent('<!doctype html><svg><path id=p style="stroke-miterlimit:8;stroke-dashoffset:calc(3px + 4px);stroke-opacity:3;fill-opacity:-1;stop-opacity:2"/></svg>');
  assert.deepEqual(await page.evaluate(() => { const s = getComputedStyle(p); return [s.strokeMiterlimit, s.strokeDashoffset, s.strokeOpacity, s.fillOpacity, s.stopOpacity]; }), ['8', '7px', '1', '0', '1']);
};
// From one anchor to another, and to a third before it's there.
export const movingAnchors = async ({ page }) => {
  await page.setContent(`<!doctype html><style>body{margin:0}.a{position:absolute;width:10px;height:10px;top:0}#p{position:absolute;left:anchor(left);top:20px;width:10px;height:10px;position-anchor:--a;transition:left 1000s linear}</style>
    <div class=a style="left:0;anchor-name:--a"></div><div class=a style="left:100px;anchor-name:--b"></div><div class=a style="left:300px;anchor-name:--c"></div><div id=p></div>`);
  assert.deepEqual(await page.evaluate(() => {
    const at = () => Math.round(p.getBoundingClientRect().x), half = () => { const [a] = p.getAnimations(); a.pause(); a.currentTime = 5e5; return at(); }, said = [at()];
    p.style.positionAnchor = '--b'; said.push(at(), half());
    p.style.positionAnchor = '--c'; said.push(at(), half());
    return said;
  }), [0, 0, 50, 50, 175]);
};
