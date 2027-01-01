// Page tests about what pages embed: pictures that wait, fail or change,
// frames, embeds, and the borders around them.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';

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
// A server of files, given as path to [type, body, headers]. It keeps what
// was asked for in `asked`, as [path, referrer].
const serve = async files => {
  const asked = [];
  const server = createServer((q, r) => {
    const path = q.url.split('?')[0], f = files[path];
    asked.push([q.url, q.headers.referer]);
    if (!f) { r.writeHead(404, { 'content-type': 'text/plain' }); r.end(); return; }
    r.writeHead(200, { 'content-type': f[0], ...f[2] });
    setTimeout(() => r.end(f[1]), f[3] || 0);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { at: `http://127.0.0.1:${server.address().port}`, asked, close: () => { server.closeAllConnections(); server.close(); } };
};
const svg = (w, h, colour) => ['image/svg+xml', `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="${colour}"/></svg>`];
const HEAD = '<!doctype html><style>body { margin: 0 } img { vertical-align: top }</style>';

// Pictures far down load when they come near, those in a frame that isn't
// shown don't, and a screenshot right after the load has what it shows.
export const lazyImages = async ({ page }) => {
  const near = await serve({
    '/a.svg': svg(20, 20, '#0a0'), '/b.svg': svg(20, 20, '#00a'), '/c.svg': svg(20, 20, '#a00'),
    '/': ['text/html', `${HEAD}<img loading=lazy src=/a.svg width=20 height=20><div style="height:9000px"></div><img id=far loading=lazy src=/b.svg><img id=eager loading=lazy src=/c.svg>`],
  });
  try {
    await page.goto(near.at + '/');
    assert.equal(await colours(page, [[10, 10]]), '00aa00');
    const wants = () => near.asked.map(a => a[0]).filter(p => /svg/.test(p)).join(' ');
    assert.equal(wants(), '/a.svg');
    assert.deepEqual(await page.evaluate(() => [far.complete, far.naturalWidth]), [false, 0]);
    // Without the attribute it loads at once.
    assert.equal(await page.evaluate(() => new Promise(r => { eager.onload = () => r(eager.naturalWidth); eager.loading = 'eager'; })), 20);
    assert.equal(wants(), '/a.svg /c.svg');
    assert.deepEqual(await page.evaluate(() => new Promise(r => { far.onload = () => r([far.complete, far.naturalWidth]); far.scrollIntoView(); })), [true, 20]);
  } finally { near.close(); }
};

// Another picture is taken when the window or `sizes` changes, and the old
// one stays until it is there.
export const imagesRefit = async ({ page }) => {
  const near = await serve({
    '/s.svg': svg(100, 50, '#0a0'), '/l.svg': svg(400, 200, '#00a'), '/n.svg': svg(30, 30, '#a00'),
    '/': ['text/html', `${HEAD}<img id=i srcset="/s.svg 100w, /l.svg 400w" sizes="(min-width: 500px) 400px, 100px"><picture><source media="(min-width: 500px)" srcset=/l.svg><img id=p src=/n.svg></picture>`],
  });
  try {
    await page.setViewportSize({ width: 400, height: 300 });
    await page.goto(near.at + '/');
    const names = () => page.evaluate(() => [i, p].map(n => [n.currentSrc.replace(/.*\//, ''), n.width]));
    assert.deepEqual(await names(), [['s.svg', 100], ['n.svg', 30]]);
    await page.setViewportSize({ width: 600, height: 300 });
    await page.waitForFunction(() => i.currentSrc.endsWith('l.svg') && p.currentSrc.endsWith('l.svg'));
    assert.deepEqual(await names(), [['l.svg', 400], ['l.svg', 400]]);
    // One without a change to its candidate doesn't load again.
    assert.equal(near.asked.filter(a => a[0] === '/s.svg').length, 1);
  } finally { near.close(); }
};

// decode() waits for the picture that the element has when it is called.
export const imagesDecode = async ({ page }) => {
  const near = await serve({ '/a.svg': [...svg(20, 20, '#0a0'), {}, 100], '/': ['text/html', HEAD] });
  try {
    await page.goto(near.at + '/');
    const got = await page.evaluate(async () => {
      const how = p => p.then(v => String(v), e => e.name), i = new Image();
      const none = await how(i.decode());
      i.src = '/a.svg';
      const first = how(i.decode());
      i.src = '/a.svg?2';
      const second = how(i.decode());
      const all = [none, await first, await second, i.complete];
      i.src = '/none.png';
      all.push(await how(i.decode()));
      return all;
    });
    assert.deepEqual(got, ['EncodingError', 'EncodingError', 'undefined', true, 'EncodingError']);
  } finally { near.close(); }
};

// What a picture that isn't there leaves: a frame where both sizes are
// known, or else a sign and its text.
export const missingImages = async ({ page }) => {
  const near = await serve({ '/': ['text/html', `${HEAD}<style>img, input { vertical-align: baseline }</style><div style="font: 12px/15px sans-serif; white-space: nowrap">
    <img src=x.png><img src=x.png alt=""><img src=x.png width=40><img src=x.png width=40 height=40><img src=x.png width=9 height=9><img width=30 height=30><img src=x.png width=40 height=40 alt="x"><img src=x.png style="display:block"><img src=x.png style="aspect-ratio:2;width:60px"><input type=image src=x.png alt="">
    </div><img src=x.png width=40 height=40 style="position:absolute;left:100px;top:100px;border-radius:20px"><img src=x.png width=40 height=40 style="position:absolute;left:200px;top:100px;padding:5px"><img src=x.png width=9 height=9 style="position:absolute;left:300px;top:100px">`] });
  try {
    await page.goto(near.at + '/');
    const sizes = await page.evaluate(() => [...document.querySelectorAll('div > *')].map(n => { const r = n.getBoundingClientRect(); return `${r.width}x${r.height}`; }));
    assert.match(sizes.splice(6, 1)[0], /^2\d(\.\d+)?x16$/);
    assert.deepEqual(sizes, ['16x16', '0x0', '16x16', '40x40', '9x9', '30x30', '1280x16', '60x30', '0x0']);
    assert.equal(await colours(page, [[101, 101], [120, 120], [205, 105], [203, 103], [244, 144], [230, 130], [300, 100]]), 'ffffff ffffff c0c0c0 ffffff c0c0c0 ffffff ffffff');
    assert.notEqual(await colours(page, [[208, 112]]), 'ffffff');
  } finally { near.close(); }
};

// Images of documents that no window shows resolve addresses, but don't load.
export const inertImages = async ({ page }) => {
  const near = await serve({ '/a.svg': svg(20, 20, '#0a0'), '/': ['text/html', HEAD] });
  try {
    await page.goto(near.at + '/');
    const got = await page.evaluate(async () => {
      const d = new DOMParser().parseFromString('<img src=/a.svg?1>', 'text/html'), t = document.createElement('template');
      t.innerHTML = '<img src=/a.svg?2>';
      await new Promise(r => setTimeout(r, 100));
      const i = d.querySelector('img'), before = [i.naturalWidth, i.src.replace(location.origin, '')];
      await new Promise(r => { i.onload = r; document.body.append(i); });
      return [...before, i.naturalWidth];
    });
    assert.deepEqual(got, [0, '/a.svg?1', 20]);
    assert.deepEqual(near.asked.map(a => a[0]).filter(p => /svg/.test(p)), ['/a.svg?1']);
  } finally { near.close(); }
};

// An embed tells `load` for whatever comes, also for what fails, and nothing
// for an address that runs a script. A change of it loads again.
export const embeds = async ({ page }) => {
  const near = await serve({
    '/one.html': ['text/html', 'one'], '/two.html': ['text/html', 'two'], '/no.html': ['text/html', 'no', { 'x-frame-options': 'DENY' }],
    '/': ['text/html', HEAD],
  });
  try {
    await page.goto(near.at + '/');
    const got = await page.evaluate(async () => {
      const all = [];
      const list = ['/one.html', '/no.html', 'javascript:"x"'].map(src => {
        const n = document.createElement('embed'), seen = [];
        n.src = src; n.onload = () => seen.push('load'); n.onerror = () => seen.push('error');
        document.body.append(n);
        return [n, seen];
      });
      await new Promise(r => setTimeout(r, 400));
      all.push(list.map(l => l[1].join()));
      const text = () => window[0].document.body.textContent;
      all.push(text());
      await new Promise(r => { list[0][0].onload = r; list[0][0].src = '/two.html'; });
      all.push(text());
      return all;
    });
    assert.deepEqual(got, [['load', 'load', ''], 'one', 'two']);
  } finally { near.close(); }
};

// A frame that waits asks with the policy it had when its address was set.
export const lazyFramePolicy = async ({ page }) => {
  const near = await serve({
    '/f.html': ['text/html', 'f'],
    '/': ['text/html', `${HEAD}<div style="height:9000px"></div><iframe id=f loading=lazy referrerpolicy=no-referrer src="/f.html"></iframe>`],
  });
  try {
    await page.goto(near.at + '/');
    await page.evaluate(() => { f.referrerPolicy = 'unsafe-url'; return new Promise(r => { f.onload = r; f.scrollIntoView(); }); });
    assert.deepEqual(near.asked.filter(a => a[0] === '/f.html'), [['/f.html', undefined]]);
  } finally { near.close(); }
};

// Stopping a load leaves the empty document with what scripts put in it.
export const stoppedFrames = async ({ page }) => {
  const near = await serve({
    '/slow.html': ['text/html', 'slow', {}, 300],
    '/': ['text/html', `${HEAD}<p>x`],
  });
  try {
    await page.goto(near.at + '/');
    await page.evaluate(() => {
      document.body.innerHTML = '<iframe src="/slow.html" style="border:0;display:block"></iframe>';
      window[0].document.body.style.background = '#0a0';
      window.stop();
    });
    await page.waitForTimeout(500);
    assert.equal(await colours(page, [[50, 50]]), '00aa00');
  } finally { near.close(); }
};

// Light and shade of borders: very dark colours get lighter on both sides,
// very light ones only darker, and one that comes from the text is grey,
// but not in tables.
export const shadedBorders = async ({ page }) => {
  const kinds = ['#000', '#101010', '#303030', '#aaa', '#eee', 'currentcolor'];
  await page.setContent(`${HEAD}<style>div { box-sizing: border-box; position: absolute; top: 0; width: 30px; height: 30px; color: red }</style>${kinds.map((c, i) => `<div style="left:${i * 40}px;border:8px inset ${c}"></div>`).join('')}
    <div style="left:240px;border:8px outset;display:table"></div><div style="left:280px;border:8px groove"></div><div style="left:320px;border-left:8px outset #aaa;border-right:8px dotted #00f"></div>`);
  const at = [];
  for (let i = 0; i < 7; i++) at.push([i * 40 + 15, 2], [i * 40 + 15, 28]);
  assert.equal(await colours(page, at), '545454 a8a8a8 646464 b8b8b8 000000 848484 565656 ffffff 9a9a9a eeeeee 9a9a9a eeeeee ff0000 ab0000');
  assert.equal(await colours(page, [[295, 2], [295, 6], [322, 15], [346, 4], [342, 0]]), '9a9a9a eeeeee ffffff 0000ff ffffff');
};

// Where cells share a border, a sunken side counts as a ridge and a raised
// one as a groove. The first of two alike wins.
export const sharedBorderKinds = async ({ page }) => {
  const table = (a, b, x) => `<table style="border-collapse:collapse;position:absolute;top:0;left:${x}px"><td style="padding:0;width:20px;height:20px;border:6px ${a} #00f"><td style="padding:0;width:20px;height:20px;border:6px ${b} #f00"></table>`;
  await page.setContent(HEAD + [['outset', 'inset'], ['inset', 'outset'], ['groove', 'outset'], ['groove', 'inset']].map((p, i) => table(...p, i * 80)).join(''));
  const red = (await colours(page, [0, 1, 2, 3].map(i => [i * 80 + 28, 16]))).split(' ').map(c => c.slice(0, 2) !== '00');
  assert.deepEqual(red, [true, false, false, true]);
};

// The areas of an image map, by name, with their edges.
export const imageMaps = async ({ page }) => {
  const near = await serve({ '/a.svg': svg(100, 100, '#0a0'), '/': ['text/html', `${HEAD}<img src=/a.svg usemap="#m"><map name=m><area id=r href="#r" shape=rect coords="10,10,40,40"><area id=c href="#c" shape=circle coords="70,70,20"><area id=p href="#p" shape=poly coords="60,0,100,0,100,30"></map>`] });
  try {
    await page.goto(near.at + '/');
    const got = await page.evaluate(() => [[20, 20], [70, 60], [95, 10], [50, 50], [10, 10]].map(([x, y]) => document.elementFromPoint(x, y).id));
    assert.deepEqual(got, ['r', 'c', 'p', '', 'r']);
    await page.mouse.click(70, 70);
    assert.equal(await page.evaluate(() => location.hash), '#c');
  } finally { near.close(); }
};

// A pattern of another site's picture taints a canvas once it is the style.
export const patternTaint = async ({ page }) => {
  const other = await serve({ '/a.svg': svg(20, 20, '#0a0') });
  const near = await serve({ '/': ['text/html', `${HEAD}<img id=i src="${other.at.replace('127.0.0.1', 'localhost')}/a.svg">`] });
  try {
    await page.goto(near.at + '/');
    const got = await page.evaluate(() => {
      const c = document.createElement('canvas').getContext('2d'), reads = () => { try { c.getImageData(0, 0, 1, 1); return true; } catch (e) { return e.name; } };
      const p = c.createPattern(i, 'repeat'), before = reads();
      c.fillStyle = p;
      c.fillRect(0, 0, 10, 10);
      return [before, reads()];
    });
    assert.deepEqual(got, [true, 'SecurityError']);
  } finally { near.close(); other.close(); }
};

// Sound and film stop in a frame that isn't shown, where the page says so.
export const hiddenFrameMedia = async ({ page }) => {
  const movie = readFileSync(new URL('fixtures/film.webm', import.meta.url));
  const near = await serve({
    '/white.webm': ['video/webm', movie],
    '/f.html': ['text/html', '<video id=v muted loop src=/white.webm></video>'],
    '/': ['text/html', `${HEAD}<iframe id=f src=/f.html allow="media-playback-while-not-visible 'none'"></iframe>`],
  });
  try {
    await page.goto(near.at + '/');
    const got = await page.evaluate(async () => {
      const v = f.contentWindow.v, seen = [];
      await v.play();
      seen.push(v.paused);
      f.style.display = 'none';
      await new Promise(r => setTimeout(r, 300));
      seen.push(v.paused, await v.play().then(() => 'plays', e => e.name));
      return seen;
    });
    assert.deepEqual(got, [false, true, 'NotAllowedError']);
  } finally { near.close(); }
};

// A frame in a sandbox closes the window around it only where it may lead
// that elsewhere, and its opener sees it at once.
export const sandboxedClose = async ({ page }) => {
  const near = await serve({
    '/f.html': ['text/html', `<script>window.top.close(); window.parent.opener.postMessage('done', '*')</script>`],
    '/': ['text/html', HEAD],
  });
  try {
    await page.goto(near.at + '/');
    const got = await page.evaluate(async () => {
      const seen = [];
      for (const may of ['allow-scripts', 'allow-scripts allow-top-navigation']) {
        const w = window.open('about:blank');
        const told = new Promise(r => addEventListener('message', r, { once: true }));
        const n = w.document.createElement('iframe');
        n.sandbox = may; n.src = '/f.html';
        w.document.body.append(n);
        await told;
        seen.push(w.closed);
        w.close();
      }
      return seen;
    });
    assert.deepEqual(got, [false, true]);
  } finally { near.close(); }
};

// AVIF pictures: colours with more bits, wide and bright ones, transparency,
// turns, tiles, and pictures that move.
export const avifPictures = async ({ page }) => {
  const films = JSON.parse(readFileSync(new URL('./fixtures/avif.json', import.meta.url)));
  const bytes = n => Buffer.from(films[n], 'base64');
  const names = Object.keys(films);
  // Its second picture is outside of the file.
  const torn = bytes('moving');
  torn.writeUInt32BE(0x7fffffff, torn.indexOf('stsz') + 20);
  const near = await serve({
    ...Object.fromEntries(names.map(n => [`/${n}.avif`, ['image/avif', bytes(n)]])),
    '/torn.avif': ['image/avif', torn],
    '/cut.avif': ['image/avif', bytes('grid').subarray(0, 200)],
    '/plain.svg': svg(10, 10, '#a00'),
    '/': ['text/html', HEAD],
    '/all': ['text/html', HEAD + `<picture><source type="image/avif" srcset="/p3.avif"><img src="/plain.svg"></picture><img src="/turned.avif" style="image-orientation:none"><div style="width:128px;height:64px;background:image-set(url(/plain.svg) type('image/none'), url(/grid.avif) type('image/avif'))"></div><svg width="32" height="32"><image href="data:image/avif;base64,${films.deep}"/></svg>`],
  });
  try {
    await page.goto(near.at + '/');
    const got = await page.evaluate(async names => {
      const out = {};
      for (const n of names) {
        const i = new Image();
        i.src = `/${n}.avif`;
        try { await i.decode(); } catch (e) { out[n] = e.name; continue; }
        const w = i.naturalWidth, h = i.naturalHeight, c = new OffscreenCanvas(w, h).getContext('2d');
        c.drawImage(i, 0, 0);
        out[n] = [w, h, ...[[1, 1], [3, 1], [1, 3], [3, 3]].flatMap(([x, y]) => [...c.getImageData(w * x / 4, h * y / 4, 1, 1).data])];
      }
      return out;
    }, [...names, 'cut']);
    const want = {
      turned: [32, 64, 39, 180, 41, 255, 221, 219, 60, 128, 200, 40, 40, 255, 38, 40, 199, 128],
      grid: [128, 64, 199, 40, 40, 255, 39, 180, 41, 255, 41, 39, 197, 255, 220, 220, 63, 255],
      pq: [32, 32, 255, 0, 0, 255, 0, 0, 255, 255, 114, 114, 114, 255, 255, 255, 255, 255],
      hlg: [32, 32, 230, 0, 0, 255, 0, 8, 171, 255, 92, 92, 92, 255, 241, 243, 242, 255],
      p3: [32, 32, 220, 0, 6, 255, 29, 30, 207, 255, 120, 120, 120, 255, 240, 240, 240, 255],
      deep: [32, 32, 197, 31, 31, 255, 30, 31, 195, 255, 119, 119, 119, 255, 236, 238, 237, 255],
      moving: [32, 32, 199, 1, 0, 255, 199, 1, 0, 255, 199, 1, 0, 255, 199, 1, 0, 255],
    };
    for (const n of names) assert.ok(got[n].length === 18 && got[n].every((v, k) => Math.abs(v - want[n][k]) <= (k < 2 ? 0 : 4)), `${n}: ${got[n]} instead of ${want[n]}`);
    assert.equal(got.cut, 'EncodingError');

    await page.goto(near.at + '/all');
    assert.deepEqual(await page.evaluate(() => [...document.images].map(i => [i.currentSrc.split('/').pop(), i.width, i.height])), [['p3.avif', 32, 32], ['turned.avif', 64, 32]]);
    const close = (a, b) => a.match(/\w\w/g).every((v, k) => Math.abs(parseInt(v, 16) - parseInt(b.replaceAll(' ', '').match(/\w\w/g)[k], 16)) <= 4);
    const seen = await colours(page, [[8, 8], [48, 8], [32, 80], [8, 104]]);
    assert.ok(close(seen.replaceAll(' ', ''), 'dc0006 c82828 2927c5 c51f1f'), seen);

    // It shows its second picture after half a second, and stays there.
    await page.goto(near.at + '/');
    await page.evaluate(async () => {
      const i = new Image();
      i.src = '/moving.avif';
      await i.decode();
      document.body.append(i);
    });
    let shown;
    for (let i = 0; i < 40 && !(shown && close(shown, '009600')); i++) { await page.waitForTimeout(100); shown = await colours(page, [[16, 16]]); }
    assert.ok(close(shown, '009600'), shown);
    await page.waitForTimeout(700);
    assert.ok(close(await colours(page, [[16, 16]]), '009600'));

    // A file without its second picture doesn't stop the page.
    await page.goto(near.at + '/');
    await page.evaluate(() => { const i = new Image(); i.src = '/torn.avif'; document.body.append(i); });
    await page.waitForTimeout(800);
    await page.screenshot();
    assert.equal(await page.evaluate(() => 1 + 1), 2);
  } finally { near.close(); }
};
