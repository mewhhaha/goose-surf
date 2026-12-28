// Page tests about SVG: what <use> elements show, parts of other files,
// pictures, animations and the interfaces that scripts have.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';

// The colours of places in the page's picture, as hexadecimal numbers.
const colours = async (page, places) => {
  const png = (await page.screenshot()).toString('base64');
  return page.evaluate(async ([png, places]) => {
    const i = new Image();
    i.src = 'data:image/png;base64,' + png;
    await i.decode();
    const c = new OffscreenCanvas(i.width, i.height).getContext('2d');
    c.drawImage(i, 0, 0);
    return places.map(([x, y]) => [...c.getImageData(x, y, 1, 1).data].slice(0, 3).map(v => v.toString(16).padStart(2, '0')).join('')).join(' ');
  }, [png, places]);
};
// A server of files, given as path to [type, body, headers].
const serve = async files => {
  const server = createServer((q, r) => {
    const f = files[q.url.split('?')[0]];
    if (!f) { r.writeHead(404, { 'content-type': 'text/plain' }); r.end(); return; }
    if (f[0] === 'moved') { r.writeHead(302, { location: f[1] }); r.end(); return; }
    r.writeHead(200, { 'content-type': f[0], ...(q.url.includes('open') ? { 'access-control-allow-origin': '*' } : {}) });
    r.end(f[1]);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { at: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); server.close(); } };
};
const HEAD = '<!doctype html><style>body { margin: 0 } svg, img { display: block }</style>';
const SVG = 'xmlns="http://www.w3.org/2000/svg"';

// A <use> shows a copy: it inherits from the <use>, and selectors see the
// copy alone, without what is around the original.
export const useCopies = async ({ page }) => {
  await page.setContent(`${HEAD}<style>
    .a { fill: #00f } g > .b { fill: #0f0 } defs .c, #d .c { fill: #f00 } rect:only-child { stroke: none }
  </style><svg width=300 height=100><defs id=d>
    <g id=g><rect id=one width=10 height=10 /><rect class=a x=10 width=10 height=10 /><rect class=b x=20 width=10 height=10 /><rect class=c x=30 width=10 height=10 /></g>
    <symbol id=s viewBox="0 0 10 10" fill=currentColor><rect width=10 height=10 /></symbol>
  </defs><use id=u href=#g fill="#888" /><use href=#g y=20 /><use id=v href=#s x=100 width=20 height=20 color="#c0c" /><g id=loop><use href=#loop /></g></svg>`);
  const places = [[5, 5], [15, 5], [25, 5], [35, 5], [5, 25], [105, 5], [118, 18], [125, 5]];
  assert.equal(await colours(page, places), '888888 0000ff 00ff00 888888 000000 cc00cc cc00cc ffffff');
  const seen = await page.evaluate(() => [u.childNodes.length, u.shadowRoot, document.querySelectorAll('rect').length, u.getBBox().width, v.getBBox().width, v.getBoundingClientRect().width]);
  assert.deepEqual(seen, [0, null, 5, 40, 20, 20]);
  // Changes to the original, to the <use> and to what the address names.
  await page.evaluate(() => { one.setAttribute('fill', '#fa0'); v.setAttribute('color', '#0cc'); });
  assert.equal(await colours(page, places), 'ffaa00 0000ff 00ff00 888888 ffaa00 00cccc 00cccc ffffff');
  await page.evaluate(() => { one.remove(); v.setAttribute('href', '#none'); });
  assert.equal(await colours(page, places), 'ffffff 0000ff 00ff00 888888 ffffff ffffff ffffff ffffff');
  await page.evaluate(() => { const n = document.createElementNS('http://www.w3.org/2000/svg', 'rect'); n.id = 'none'; n.setAttribute('width', 10); n.setAttribute('height', 10); d.append(n); });
  assert.equal(await colours(page, places), 'ffffff 0000ff 00ff00 888888 ffffff 00' + '0000 ffffff ffffff');
};

// The mouse is over one copy only. Listeners on the original run for it, and
// from outside the <use> is what was hit.
export const useEvents = async ({ page }) => {
  await page.setContent(`${HEAD}<style>#r:hover { fill: #0f0 } #r { fill: #f00 }</style>
    <svg width=200 height=50><defs><g id=g><rect id=r width=40 height=40 /></g></defs><use id=a href=#g /><use id=b href=#g x=50 /></svg>`);
  await page.evaluate(() => {
    globalThis.seen = [];
    r.addEventListener('click', e => seen.push('r ' + e.currentTarget.id));
    g.addEventListener('click', () => seen.push('g'));
    a.addEventListener('click', e => seen.push('a ' + e.target.id));
    document.addEventListener('click', e => seen.push('document ' + e.target.id));
  });
  await page.mouse.move(60, 10);
  assert.equal(await colours(page, [[10, 10], [60, 10]]), 'ff0000 00ff00');
  await page.mouse.move(10, 10);
  assert.equal(await colours(page, [[10, 10], [60, 10]]), '00ff00 ff0000');
  await page.mouse.click(10, 10);
  assert.deepEqual(await page.evaluate(() => [seen, document.elementFromPoint(60, 10).id, a.matches(':hover'), b.matches(':hover')]), [['r r', 'g', 'a a', 'document a'], 'b', true, false]);
};

// Each copy has transitions of its own.
export const useTransitions = async ({ page }) => {
  await page.setContent(`${HEAD}<style>use { fill: #f00 } use.on { fill: #0f0 } #r { transition: fill 100s step-end } </style>
    <svg width=200 height=50><defs><rect id=r width=40 height=40 /></defs><use id=a href=#r /><use id=b href=#r x=50 /></svg>`);
  assert.equal(await colours(page, [[10, 10], [60, 10]]), 'ff0000 ff0000');
  await page.evaluate(() => { a.classList.add('on'); });
  assert.equal(await colours(page, [[10, 10], [60, 10]]), 'ff0000 ff0000');
  await page.evaluate(() => { r.style.transition = 'none'; });
  assert.equal(await colours(page, [[60, 10]]), 'ff0000');
};

// Parts of other files: <use>, gradients, patterns, clips, masks and markers.
// Another site has to allow all of them, and a <use> only shows its own site's.
export const svgOtherFiles = async ({ page }) => {
  const parts = `<svg ${SVG}><style>.k { fill: #0a0 }</style><g id="g"><rect class="k" width="20" height="20"/><use href="#h" x="20"/></g><rect id="h" width="20" height="20" fill="#00a"/>
    <linearGradient id="l"><stop stop-color="#0a0"/></linearGradient><pattern id="p" width="1" height="1"><rect width="99" height="99" fill="#00a"/></pattern>
    <clipPath id="c"><rect width="10" height="99"/></clipPath><mask id="m"><rect width="10" height="99" fill="#fff"/></mask>
    <marker id="k" markerWidth="20" markerHeight="20" markerUnits="userSpaceOnUse"><rect width="20" height="20" fill="#a0a"/></marker></svg>`;
  const own = {}, other = { '/p.svg': ['image/svg+xml', parts] };
  const near = await serve(own), far = await serve(other);
  try {
    own['/p.svg'] = other['/p.svg'];
    const row = (from, y) => `<svg width=200 height=30><use href="${from}#g" onload="told.push('load ${y}')" onerror="told.push('error ${y}')" /><rect x=50 width=20 height=20 fill="url(${from}#l) red" /><rect x=70 width=20 height=20 fill="url(${from}#p) red" />
      <g transform="translate(100)"><rect width=20 height=20 fill="#777" clip-path="url(${from}#c)" /></g><g transform="translate(130)"><rect width=20 height=20 fill="#777" mask="url(${from}#m)" /></g><path d="M160 0h30" marker-start="url(${from}#k)" /></svg>`;
    own['/'] = ['text/html', `${HEAD}<script>told = []</script>${row('/p.svg', 0)}${row(far.at + '/p.svg?open', 1)}${row(far.at + '/p.svg', 2)}<svg width=9 height=9><use href="/none.svg#g" onerror="told.push('error 3')" /></svg>`];
    await page.goto(near.at + '/');
    await page.waitForFunction(() => told.length >= 4);
    const line = y => [10, 30, 60, 80, 105, 115, 135, 145, 170].map(x => [x, y]);
    assert.equal(await colours(page, line(10)), '00aa00 0000aa 00aa00 0000aa 777777 ffffff 777777 ffffff aa00aa');
    assert.equal(await colours(page, line(40)), 'ffffff ffffff 00aa00 0000aa 777777 ffffff 777777 ffffff aa00aa');
    assert.equal(await colours(page, line(70)), 'ffffff ffffff ff0000 ff0000 777777 777777 777777 777777 ffffff');
    assert.deepEqual(await page.evaluate(() => told.sort()), ['error 1', 'error 2', 'error 3', 'load 0']);
  } finally { near.close(); far.close(); }
};

// Elements with the same attributes share their styles, others don't.
export const svgSharedStyles = async ({ page }) => {
  await page.setContent(`${HEAD}<svg width=200 height=50><g id=g></g></svg>`);
  const got = await page.evaluate(() => {
    const kinds = ['fill="red"', 'fill="red" stroke-width="3"', 'stroke-width="3"', 'opacity=".5"', 'paint-order="stroke"', 'vector-effect="non-scaling-stroke"', 'cursor="help"', 'fill="red" style="fill: blue"', 'transform="scale(2)"', 'mask-type="alpha"', ''];
    g.innerHTML = [...kinds, ...kinds].map(k => `<rect width=9 height=9 ${k} />`).join('');
    return [...g.children].map(e => { const s = getComputedStyle(e); return [s.fill, s.strokeWidth, s.opacity, s.paintOrder, s.vectorEffect, s.cursor, s.transform, s.maskType].join('|'); });
  });
  assert.deepEqual(got.slice(0, 11), got.slice(11));
  assert.equal(new Set(got).size, 11);
  assert.equal(got[7], 'rgb(0, 0, 255)|1px|1|normal|none|auto|none|luminance');
};

// Sizes of pictures: a share of the picture is filled up to all of it, and a
// size of zero shows nothing unless the page sets another.
export const svgPictureSizes = async ({ page }) => {
  const picture = a => `url(&quot;data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' ${a}><rect width='10' height='10' fill='%23080'/></svg>&quot;)`;
  const box = (a, more = '') => `<div style="position: absolute; left: ${40 * box.n++}px; width: 40px; height: 40px; background: ${picture(a)} no-repeat; ${more}"></div>`;
  box.n = 0;
  await page.setContent(HEAD + box("width='50%25' height='50%25'") + box("width='100%25' height='100%25'") + box("width='0' height='0'") + box("width='0' height='0' viewBox='0 0 10 10'", 'background-size: 40px') + box("height='0'", 'background-size: 20px') + box("height='0'", 'background-size: 20px 20px'));
  assert.equal(await colours(page, [[15, 15], [25, 25], [45, 5], [55, 15], [82, 2], [135, 35], [162, 2], [205, 5]]), '008800 ffffff 008800 ffffff ffffff 008800 ffffff 008800');
};

// The text of a picture is written with the fonts it brings along, never with
// those of the page.
export const svgPictureFonts = async ({ page }) => {
  const font = `@font-face { font-family: Own; src: url(data:font/ttf;base64,${readFileSync(new URL('../fonts/LiberationMono-Bold.ttf', import.meta.url)).toString('base64')}) }`;
  const picture = style => 'data:image/svg+xml;base64,' + Buffer.from(`<svg ${SVG} width="200" height="40"><style>${style} text { font: 30px Own, serif }</style><text y="30">Wij</text></svg>`).toString('base64');
  await page.setContent(`${HEAD}<style>${font}</style><img id=a src="${picture(font)}"><img id=b src="${picture('')}"><p style="font-family: Own">x</p>`);
  const got = await page.evaluate(async () => {
    await document.fonts.ready;
    const wide = i => {
      const c = new OffscreenCanvas(200, 40).getContext('2d');
      c.drawImage(i, 0, 0);
      const d = c.getImageData(0, 0, 200, 40).data;
      let right = 0;
      for (let k = 3; k < d.length; k += 4) if (d[k] > 60) right = Math.max(right, (k >> 2) % 200);
      return right;
    };
    return [wide(a), wide(b)];
  });
  assert(Math.abs(got[0] - 51) <= 3, `with its own font: ${got[0]}`);
  assert(got[1] < 47, `without: ${got[1]}`);
};

// An address can say what part of a drawing to show.
export const svgViews = async ({ page }) => {
  const files = { '/d.svg': ['image/svg+xml', `<svg ${SVG} width="40" height="40" viewBox="0 0 40 40"><view id="v" viewBox="20 0 20 20"/><rect width="20" height="20" fill="#f00"/><rect x="20" width="20" height="20" fill="#0f0"/><rect y="20" width="20" height="20" fill="#00f"/></svg>`] };
  const server = await serve(files);
  try {
    files['/'] = ['text/html', `${HEAD}<style>img { float: left }</style><img src="d.svg"><img src="d.svg#v"><img src="d.svg#svgView(viewBox(0,20,20,20))"><img src="d.svg#svgView(viewBox(0,0,40,20);preserveAspectRatio(none))">`];
    await page.goto(server.at + '/');
    assert.equal(await colours(page, [[5, 5], [25, 5], [45, 5], [75, 35], [85, 5], [115, 35], [125, 35], [155, 35]]), 'ff0000 00ff00 00ff00 00ff00 0000ff 0000ff ff0000 00ff00');
  } finally { server.close(); }
};

// Animations: values at a time, sums, the end, events and those that a
// script starts.
export const svgAnimations = async ({ page }) => {
  await page.setContent(`${HEAD}<svg id=s width=300 height=100>
    <rect id=a width=10 height=10><animate attributeName=x values="0;100;50" keyTimes="0;.5;1" dur=10s fill=freeze /><animate attributeName=y by=20 dur=10s fill=freeze /><set attributeName=fill to="#0f0" begin=5s /></rect>
    <rect id=b width=10 height=10 x=5><animate id=late attributeName=width to=40 dur=4s begin=indefinite fill=freeze /></rect>
    <rect id=c width=10 height=10><animateTransform attributeName=transform type=rotate from=0 to=90 dur=10s /><animateMotion path="M0 0h100" dur=10s /></rect>
    <path id=p d="M0 0L10 10"><animate attributeName=d to="M0 0L30 50" dur=10s /></path>
  </svg>`);
  const got = await page.evaluate(async () => {
    const out = {}, told = [];
    s.pauseAnimations();
    late.addEventListener('beginEvent', () => told.push('begin'));
    late.addEventListener('endEvent', () => told.push('end'));
    const at = t => { s.setCurrentTime(t); return [a.x.animVal.value, a.y.animVal.value, getComputedStyle(a).fill, a.x.baseVal.value].join(); };
    out.a = [at(0), at(2.5), at(5), at(7.5), at(20)];
    s.setCurrentTime(5);
    const m = c.getCTM(), box = p.getBBox();
    out.turn = [m.a, m.b, m.e].map(v => Math.round(v * 1000) / 1000);
    out.path = [box.width, box.height];
    s.setCurrentTime(1);
    late.beginElement();
    out.start = late.getStartTime();
    await new Promise(r => setTimeout(r, 50));
    s.setCurrentTime(3);
    out.b = b.width.animVal.value;
    s.setCurrentTime(8);
    out.end = b.width.animVal.value;
    await new Promise(r => setTimeout(r, 50));
    out.told = told;
    return out;
  });
  assert.deepEqual(got, { a: ['0,0,rgb(0, 0, 0),0', '50,5,rgb(0, 0, 0),0', '100,10,rgb(0, 255, 0),0', '75,15,rgb(0, 255, 0),0', '50,20,rgb(0, 255, 0),0'],
    turn: [0.707, 0.707, 50], path: [20, 30], start: 1, b: 25, end: 40, told: ['begin', 'end'] });
};

// Lists of dashes are repeated until both are as long.
export const svgDashes = async ({ page }) => {
  await page.setContent(`${HEAD}<svg><path id=p d="M0 0h9" /></svg>`);
  const got = await page.evaluate(() => {
    const at = (from, to) => { const a = p.animate({ strokeDasharray: [from, to] }, 1000); a.pause(); a.currentTime = 500; const v = getComputedStyle(p).strokeDasharray; a.cancel(); return v; };
    return [at('5', '15 25'), at('0 10', '10 20 30'), at('none', '10')];
  });
  assert.deepEqual(got, ['10px, 15px', '5px, 15px, 15px, 10px, 10px, 20px', '10px']);
};

// What scripts can ask of shapes, and write.
export const svgScripting = async ({ page }) => {
  await page.setContent(`${HEAD}<svg id=s width=200 height=100 viewBox="0 0 100 50"><rect id=r x=10% y=5 width=20 height=10 transform="translate(5 5) rotate(90)" /><polygon id=p points="0,0 10,0 10,10" fill=none stroke=red stroke-width=4 pointer-events=all /><path id=q d="M0 0h30v40" /></svg>`);
  const got = await page.evaluate(() => {
    const out = {}, error = f => { try { f(); return null; } catch (e) { return e.name; } };
    out.length = [r.x.baseVal.value, r.x.baseVal.unitType, r.x.baseVal.valueAsString, r.x.baseVal.valueInSpecifiedUnits];
    r.y.baseVal.newValueSpecifiedUnits(SVGLength.SVG_LENGTHTYPE_PX, 7); r.width.baseVal.value = 30;
    out.written = [r.getAttribute('y'), r.getAttribute('width')];
    const t = r.transform.baseVal;
    out.transform = [t.numberOfItems, t[1].type, t[1].angle, t.consolidate().type];
    p.points[2].x = 20; p.points.appendItem(s.createSVGPoint());
    out.points = [p.getAttribute('points'), p.points.length, error(() => p.points.getItem(9))];
    out.path = [q.getTotalLength(), q.getPointAtLength(40).y];
    out.inside = [p.isPointInFill(new DOMPoint(9, 3)), p.isPointInStroke(new DOMPoint(5, -1)), p.isPointInFill(new DOMPoint(1, 9))];
    out.box = p.getBBox().width;
    out.ctm = [s.getScreenCTM().a, q.getCTM().a];
    out.view = [s.viewBox.baseVal.width, s.preserveAspectRatio.baseVal.align, s.currentScale];
    return out;
  });
  assert.deepEqual(got, { length: [10, 2, '10%', 10], written: ['7px', '30'], transform: [2, 4, 90, 1], points: ['0 0 10 0 20 10 0 0', 4, 'IndexSizeError'], path: [70, 10], inside: [true, true, false], box: 20, ctm: [2, 2], view: [100, 6, 1] });
};

// A gradient between two circles is a cone when none is in the other.
export const svgCones = async ({ page }) => {
  await page.setContent(`${HEAD}<svg width=100 height=100><radialGradient id=g gradientUnits=userSpaceOnUse cx=50 cy=50 r=40 fx=50 fy=50 fr=20><stop stop-color="#0f0" /><stop offset=1 stop-color="#00f" /></radialGradient><radialGradient id=h gradientUnits=userSpaceOnUse cx=70 cy=50 r=20 fx=20 fy=50 fr=10><stop stop-color="#0f0" /><stop offset=1 stop-color="#0f0" /></radialGradient><rect width=100 height=100 fill="url(#g)" /></svg><svg width=100 height=100><rect width=100 height=100 fill="url(#h)" /></svg>`);
  assert.equal(await colours(page, [[50, 50], [50, 95], [20, 150], [70, 150], [2, 102]]), '00ff00 0000ff 00ff00 00ff00 ffffff');
};

// Windows bitmaps and icons.
export const bitmapPictures = async ({ page }) => {
  const u16 = v => [v & 255, v >> 8], u32 = v => [...u16(v & 65535), ...u16(v >>> 16)];
  const head = (w, h, bits, how = 0, colours = 0) => [...u32(40), ...u32(w), ...u32(h), ...u16(1), ...u16(bits), ...u32(how), ...u32(0), ...u32(0), ...u32(0), ...u32(colours), ...u32(0)];
  const bmp = (info, body, table = 0) => [0x42, 0x4d, ...u32(14 + info.length + body.length), ...u32(0), ...u32(14 + 40 + table), ...info, ...body];
  const ico = (w, h, body) => [...u16(0), ...u16(1), ...u16(1), w, h, 0, 0, ...u16(1), ...u16(32), ...u32(body.length), ...u32(22), ...body];
  const red = [0, 0, 255], green = [0, 255, 0], blue = [255, 0, 0];
  const files = {
    // Rows go from the bottom up, and end at a multiple of four bytes.
    rgb: ['bmp', bmp(head(2, 2, 24), [...red, ...green, 0, 0, ...blue, ...red, 0, 0])],
    down: ['bmp', bmp(head(2, 2 ** 32 - 2, 24), [...red, ...green, 0, 0, ...blue, ...red, 0, 0])],
    // Four bits a pixel: a table of colours, then their numbers.
    table: ['bmp', bmp(head(2, 1, 4, 0, 2), [...green, 0, ...blue, 0, 0x10, 0, 0, 0], 8)],
    // Runs of one colour: two pixels of the second, and the end.
    runs: ['bmp', bmp(head(2, 1, 8, 1, 2), [...green, 0, ...blue, 0, 2, 1, 0, 1], 8)],
    icon: ['x-icon', ico(2, 1, [...head(2, 2, 32), ...blue, 255, ...red, 0, 0, 0, 0, 0])],
  };
  await page.setContent(HEAD);
  const got = await page.evaluate(async files => {
    const out = {};
    for (const [name, [type, bytes]] of Object.entries(files)) {
      const i = new Image();
      i.src = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'image/' + type }));
      try { await i.decode(); } catch { out[name] = 'refused'; continue; }
      const c = new OffscreenCanvas(i.naturalWidth, i.naturalHeight).getContext('2d');
      c.drawImage(i, 0, 0);
      const d = [...c.getImageData(0, 0, i.naturalWidth, i.naturalHeight).data];
      out[name] = Array.from({ length: d.length / 4 }, (_, k) => d.slice(k * 4, k * 4 + 4).map(v => v ? '1' : '0').join('')).join(' ');
    }
    return out;
  }, files);
  assert.deepEqual(got, { rgb: '0011 1001 1001 0101', down: '1001 0101 0011 1001', table: '0011 0101', runs: '0011 0011', icon: '0011 0000' });
};

// An outline goes around all that an element draws, in groups, links, inner
// drawings and copies too, and around nothing when it draws nothing.
export const svgOutlines = async ({ page }) => {
  await page.setContent(`${HEAD}<style>.o { outline: 4px solid #00f }</style><svg width=300 height=50><defs><rect id=r width=20 height=20 fill="#0f0" /></defs>
    <g class=o><rect x=10 y=10 width=20 height=20 fill="#0f0" /></g><a class=o><rect x=60 y=10 width=20 height=20 fill="#0f0" /></a>
    <svg class=o x=110 y=10 width=20 height=20 viewBox="5 5 20 20"><rect x=5 y=5 width=20 height=20 fill="#0f0" /></svg><use class=o href=#r x=160 y=10 /><g class=o /></svg>`);
  assert.equal(await colours(page, [10, 60, 110, 160].flatMap(x => [[x - 2, 20], [x + 10, 20], [x + 22, 20], [x + 27, 20]])),
    Array(4).fill('0000ff 00ff00 0000ff ffffff').join(' '));
  assert.equal(await colours(page, [[1, 1]]), 'ffffff');
};

// They turn, lean and stretch with what they go around.
export const svgTurnedOutlines = async ({ page }) => {
  const at = (x, y, how, kind = 'solid') => `<g transform="translate(${x} ${y}) ${how}"><rect style="outline:4px ${kind} #00f;outline-offset:4px" width="40" height="20" fill="#0f0"/></g>`;
  await page.setContent(`${HEAD}<svg width=400 height=200>${at(60, 20, 'rotate(90)')}${at(130, 20, 'scale(-1 1)')}${at(170, 20, 'scale(2 1)')}${at(320, 20, 'rotate(45)')}${at(40, 120, 'rotate(180)', 'dashed')}${at(100, 100, 'skewX(45)')}</svg>`);
  assert.equal(await colours(page, [[50, 14], [50, 40], [50, 66], [34, 40], [66, 40], [110, 14], [84, 30], [136, 30], [210, 14], [158, 30], [262, 30], [280, 30],
    [338, 30], [327, 41], [343, 25], [308, 22], [0, 126], [100, 94], [130, 126], [96, 126]]),
  '0000ff 00ff00 0000ff 0000ff 0000ff 0000ff 0000ff 0000ff 0000ff 0000ff 0000ff ffffff 0000ff 00ff00 ffffff 0000ff ffffff 0000ff 0000ff ffffff');
};

// Links in a file count from where it was found in the end, and what one file
// says about its shapes doesn't stay when a <use> goes on to another.
export const useFilesChange = async ({ page }) => {
  const files = {
    '/old.svg': ['moved', '/sub/new.svg'],
    '/sub/new.svg': ['image/svg+xml', `<svg ${SVG}><g id="g"><rect width="20" height="20" fill="red"/><image href="picture.svg" width="20" height="20"/></g></svg>`],
    '/sub/picture.svg': ['image/svg+xml', `<svg ${SVG} width="20" height="20"><rect width="20" height="20" fill="#0a0"/></svg>`],
    '/': ['text/html', `${HEAD}<svg width=100 height=30><use id=a href="/old.svg#g"/><use id=b x=40 href="/0.svg#g"/></svg>`],
  };
  for (let i = 0; i < 6; i++) files[`/${i}.svg`] = ['image/svg+xml', `<svg ${SVG}><style>rect { fill: #0${i}0 }</style><g id="g"><rect width="20" height="20"/></g></svg>`];
  const near = await serve(files);
  try {
    await page.goto(near.at + '/');
    const seen = [];
    for (const i of [0, 1, 2, 3, 4, 5, 2, 0]) {
      await page.evaluate(i => new Promise(r => { b.onload = r; b.setAttribute('href', `/${i}.svg#g`); setTimeout(r, 300); }), i);
      seen.push(await colours(page, [[10, 10], [50, 10]]));
    }
    assert.deepEqual(seen, [0, 1, 2, 3, 4, 5, 2, 0].map(i => `00aa00 00${i}${i}00`));
  } finally { near.close(); }
};

// A clipPath that clips itself, on a page with many pixels.
export const clipsInCircles = async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1200 });
  await page.setContent(`${HEAD}<svg width=1600 height=1200><clipPath id=c><rect width=1500 height=1100 clip-path="url(#c)" /></clipPath><rect width=1600 height=1200 fill="#0f0" clip-path="url(#c)" /></svg>`);
  assert.equal(await colours(page, [[700, 600], [1550, 600]]), '00ff00 ffffff');
};
