// Page tests about elements that a canvas shows: <canvas content=drawable>
// lays out the `drawable` elements in it, tells when they look different, and
// draws them where the page asks.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

const HEAD = `<!doctype html><style>body { margin: 0 } canvas { display: block } #d { width: 60px; height: 40px }</style>`;
// In the page: the next paint event, and the colour of a place in the canvas.
const TOOLS = `<script>
  const x = c.getContext('2d'), at = (l, t) => [...x.getImageData(l, t, 1, 1).data].join();
  const painted = (e = c) => new Promise(r => e.addEventListener('paint', r, { once: true }));
  const frames = async n => { while (n--) await new Promise(r => requestAnimationFrame(r)); };
</script>`;

// What is in the canvas has boxes, but the page itself doesn't show it. Only
// the `drawable` elements can be drawn.
export const drawnElements = async ({ page }) => {
  await page.setContent(`${HEAD}<canvas id=c width=200 height=100 content=drawable><div id=d drawable style="background: rgb(0, 128, 0)"><p id=p style="margin: 10px; height: 20px; background: rgb(0, 0, 200)"></p></div><b id=other>x</b></canvas>${TOOLS}`);
  const got = await page.evaluate(async () => {
    const out = { box: [d.offsetWidth, d.offsetHeight, p.offsetWidth], other: other.getClientRects().length };
    const wait = painted(); c.requestPaint(); await wait;
    out.before = at(5, 5);
    x.drawElementImage(d, 100, 50);
    out.drawn = [at(105, 55), at(120, 65), at(95, 55), at(161, 55)];
    x.reset(); x.scale(2, 2); x.drawElementImage(d, 0, 0);
    out.scaled = [at(118, 78), at(121, 78)];
    x.reset(); x.globalAlpha = 0.5; x.drawElementImage(d, 0, 0);
    out.half = at(5, 5);
    const error = f => { try { f(); return null; } catch (e) { return e.name; } };
    out.errors = [error(() => x.drawElementImage(document.body, 0, 0)), error(() => x.drawElementImage(p, 0, 0)), error(() => x.drawElementImage(other, 0, 0)), error(() => x.drawElementImage(null, 0, 0))];
    return out;
  });
  const { errors, half, ...rest } = got;
  assert.deepEqual(rest, { box: [60, 40, 40], other: 1, before: '0,0,0,0', drawn: ['0,128,0,255', '0,0,200,255', '0,0,0,0', '0,0,0,0'], scaled: ['0,128,0,255', '0,0,0,0'] });
  const a = half.split(',').map(Number);
  assert(Math.abs(a[3] - 128) <= 1 && Math.abs(a[1] - 128) <= 1, `half as strong: ${half}`);
  assert(errors.every(Boolean), `other nodes are refused: ${errors}`);
};

// What is directly in the canvas is a block as wide as its contents, at the
// corner of the canvas, and holds what is positioned in it.
export const drawnElementSizes = async ({ page }) => {
  await page.setContent(`${HEAD}<canvas id=c width=300 height=150 content=drawable style="font: 20px monospace">text<div id=a drawable style="position: absolute; left: 10px; width: auto"><i style="display: block; width: 50px; height: 10px"></i><b id=in style="position: absolute; right: 0; top: 0; width: 5px; height: 5px"></b></div><span id=s drawable style="float: right; height: 50%"><i style="display: inline-block; width: 30px"></i></span></canvas>`);
  const got = await page.evaluate(() => {
    const of = id => { const e = document.getElementById(id), g = getComputedStyle(e); return [e.offsetLeft, e.offsetTop, e.offsetWidth, e.offsetHeight, e.offsetParent.id, g.display, g.position].join(); };
    return [of('a'), of('s'), of('in')];
  });
  assert.deepEqual(got, ['0,0,50,10,,block,static', '0,0,30,75,,block,static', '45,0,5,5,a,block,absolute']);
};

// A paint event comes when an element looks different, names it, and doesn't
// come again when nothing changed.
export const drawnElementEvents = async ({ page }) => {
  await page.setContent(`${HEAD}<canvas id=c width=200 height=100 content=drawable><div id=d drawable style="background: red"></div><div id=e drawable>text</div></canvas>${TOOLS}`);
  const got = await page.evaluate(async () => {
    const out = {}, seen = [];
    await frames(4);
    c.addEventListener('paint', e => { seen.push(e.changedElements.map(n => n.id).join()); x.reset(); x.drawElementImage(d, 0, 0); });
    const during = async f => { seen.length = 0; f(); await frames(6); return seen.join('|'); };
    out.nothing = await during(() => {});
    out.colour = await during(() => { d.style.background = 'rgb(0, 128, 0)'; });
    out.shows = at(5, 5);
    out.text = await during(() => { e.firstChild.data = 'other'; });
    out.same = await during(() => { d.title = 'no difference'; });
    out.asked = await during(() => c.requestPaint());
    return out;
  });
  assert.deepEqual(got, { nothing: '', colour: 'd', shows: '0,128,0,255', text: 'e', same: '', asked: '' + got.asked });
  assert.equal(got.asked.includes('|'), false, 'one event for one request');
};

// What was drawn last is where the element is: clicks reach it there, and
// text can be selected.
export const drawnElementPlaces = async ({ page }) => {
  await page.setContent(`${HEAD}<canvas id=c width=200 height=100 content=drawable><div id=d drawable><button id=b style="all: unset; display: block; width: 60px; height: 20px">hello there</button><p id=p style="margin: 0; font: 10px/20px monospace">word next</p></div></canvas>${TOOLS}`);
  const place = await page.evaluate(async () => {
    window.clicks = []; b.onclick = e => clicks.push([e.offsetX, e.offsetY]);
    const wait = painted(); c.requestPaint(); await wait;
    x.drawElementImage(d, 120, 50);
    await frames(2);
    const r = b.getBoundingClientRect();
    return [r.x, r.y, r.width, document.elementFromPoint(130, 60).id, document.elementFromPoint(10, 10).id];
  });
  assert.deepEqual(place, [120, 50, 60, 'b', 'c']);
  await page.mouse.click(125, 57);
  await page.mouse.click(5, 7);
  assert.deepEqual(await page.evaluate(() => clicks), [[5, 7]]);
  await page.mouse.dblclick(125, 80);
  assert.equal(await page.evaluate(() => String(getSelection())), 'word');
};

// Pictures and frames of other sites are left out, so that a page can't read
// them. The page's own, and those that allow it, are drawn.
export const drawnElementSecrets = async ({ page }) => {
  const picture = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="green"/></svg>`;
  const server = createServer((q, r) => {
    const path = new URL(q.url, 'http://x').pathname;
    r.writeHead(200, { 'content-type': path === '/' ? 'text/html' : path === '/frame' ? 'text/html' : 'image/svg+xml', ...path === '/open.svg' && { 'access-control-allow-origin': '*' } });
    r.end(path === '/' ? `${HEAD}<canvas id=c width=100 height=100 content=drawable></canvas>${TOOLS}` : path === '/frame' ? '<!doctype html><body style="background: green">' : picture);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const near = `http://127.0.0.1:${server.address().port}`, far = near.replace('127.0.0.1', 'localhost');
  try {
    await page.goto(near + '/');
    const got = await page.evaluate(async ([far, near]) => {
      const filter = (site, property) => `<svg width=0 height=0 style="position: absolute"><filter id=f><feImage href="${site}/a.svg"/></filter></svg><div style="width: 40px; height: 40px; ${property === 'filter' ? 'background: blue; ' : ''}${property}: url(#f)"></div>`;
      const kinds = {
        own: `<img src="${near}/a.svg">`, open: `<img crossorigin src="${far}/open.svg">`, ownFrame: `<iframe src="${near}/frame"></iframe>`,
        img: `<img src="${far}/a.svg">`, background: `<div style="width: 40px; height: 40px; background: url(${far}/a.svg)"></div>`,
        mask: `<div style="width: 40px; height: 40px; background: green; mask-image: url(${far}/a.svg)"></div>`,
        inSvg: `<svg width=40 height=40><image width=40 height=40 href="${far}/a.svg"/></svg>`, poster: `<video width=40 height=40 poster="${far}/a.svg"></video>`,
        frame: `<iframe src="${far}/frame"></iframe>`, inFrame: `<iframe srcdoc="<img src='${far}/a.svg'>"></iframe>`, object: `<object data="${far}/a.svg"></object>`,
        imageSet: `<div style="width: 40px; height: 40px; background: image-set('${far}/a.svg' 1x)"></div>`, cover: `<div style="width: 40px; height: 40px; background: cross-fade(url(${far}/a.svg) 100%, url(${far}/a.svg))"></div>`,
        ownFilter: filter(near, 'filter'), filter: filter(far, 'filter'), ownBackdrop: filter(near, 'backdrop-filter'), backdrop: filter(far, 'backdrop-filter'), canvas: '<canvas id=inner width=40 height=40></canvas>',
      }, out = {};
      for (const [name, html] of Object.entries(kinds)) {
        c.innerHTML = `<div drawable style="width: 100px; height: 100px">${html}</div>`;
        if (name === 'canvas') {
          const i = new Image(); i.src = far + '/a.svg'; await i.decode();
          inner.getContext('2d').drawImage(i, 0, 0);
        }
        await new Promise(r => setTimeout(r, 200));
        const wait = painted(); c.requestPaint(); await wait;
        x.reset(); x.drawElementImage(c.firstChild, 0, 0);
        const data = x.getImageData(0, 0, 100, 100).data;
        let green = 0;
        for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 200 && data[i + 1] > 100 && data[i] < 50) green++;
        out[name] = green > 500 ? true : green;
      }
      return out;
    }, [far, near]);
    assert.deepEqual(got, { own: true, open: true, ownFrame: true, img: 0, background: 0, mask: 0, inSvg: 0, poster: 0, frame: 0, inFrame: 0, object: 0, imageSet: 0, cover: 0, ownFilter: true, filter: 0, ownBackdrop: true, backdrop: 0, canvas: 0 });
  } finally { server.closeAllConnections(); server.close(); }
};

// A worker draws a picture of an element that the page made for it, on a
// canvas that the page shows.
export const drawnElementInWorker = async ({ page }) => {
  await page.setContent(`${HEAD}<canvas id=c width=200 height=100 content=drawable><div id=d drawable style="background: rgb(0, 128, 0)"></div></canvas>`);
  const got = await page.evaluate(async () => {
    const off = c.transferControlToOffscreen();
    const wait = new Promise(r => c.addEventListener('paint', r, { once: true })); c.requestPaint(); await wait;
    const image = c.captureElementImage(d);
    const code = `onmessage = e => { const [off, image] = e.data, x = off.getContext('2d'); x.drawElementImage(image, 10, 10); postMessage([[...x.getImageData(15, 15, 1, 1).data].join(), [...x.getImageData(5, 5, 1, 1).data].join()]); }`;
    const worker = new Worker(URL.createObjectURL(new Blob([code])));
    return new Promise((r, bad) => { worker.onmessage = e => r(e.data); worker.onerror = e => bad(new Error(e.message)); worker.postMessage([off, image], [off, image]); });
  });
  assert.deepEqual(got, ['0,128,0,255', '0,0,0,0']);
};

// An element can leave the canvas for the top layer after it was drawn. Its
// place there has nothing to do with the one it had in the canvas.
export const drawnElementToTopLayer = async ({ page }) => {
  await page.setContent(`${HEAD}<canvas id=c width=200 height=100 content=drawable><div id=d drawable popover style="display: block; inset: auto; margin: 0; border: 0; padding: 0; left: 30px; top: 50px; background: rgb(0, 128, 0)"></div></canvas>${TOOLS}`);
  const got = await page.evaluate(async () => {
    const out = {}, place = () => { const r = d.getBoundingClientRect(); return [r.x, r.y, r.width, r.height, document.elementFromPoint(35, 55)?.id].join(); };
    const wait = painted(); c.requestPaint(); await wait;
    x.drawElementImage(d, 0, 0);
    out.drawn = at(5, 5);
    d.showPopover(); await frames(3);
    out.shown = place();
    try { x.drawElementImage(d, 0, 0); out.error = null; } catch (e) { out.error = e.name; }
    d.hidePopover(); await frames(3);
    x.reset(); x.drawElementImage(d, 0, 0);
    out.again = at(5, 5);
    return out;
  });
  assert.deepEqual(got, { drawn: '0,128,0,255', shown: '30,50,60,40,d', error: 'InvalidStateError', again: '0,128,0,255' });
};
