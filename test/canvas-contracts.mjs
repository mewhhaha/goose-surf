// Page tests about what canvases draw: colours, filters, pictures without
// pixels of their own, and canvases that a worker draws for the page.
import assert from 'node:assert/strict';

// The colour of one place in the page's picture.
const shown = async (page, x, y) => {
  const png = (await page.screenshot()).toString('base64');
  return page.evaluate(async ([png, x, y]) => {
    const i = new Image();
    i.src = 'data:image/png;base64,' + png;
    await i.decode();
    const at = new OffscreenCanvas(1, 1).getContext('2d');
    at.drawImage(i, -x, -y);
    return [...at.getImageData(0, 0, 1, 1).data].slice(0, 3);
  }, [png, x, y]);
};
const near = (got, want, slack, what) => got.forEach((v, i) => assert(Math.abs(v - want[i]) <= slack, `${what}: got ${got}, not ${want}`));

// Filters work on what is drawn, before it is clipped and joined to the rest.
export const canvasFilters = async ({ page }) => {
  await page.setContent(`<!doctype html><svg width=0 height=0><filter id=turn color-interpolation-filters=sRGB><feColorMatrix values="0 1 0 0 0  1 0 0 0 0  0 0 1 0 0  0 0 0 1 0"/></filter></svg><canvas id=c width=100 height=100 style="color: rgb(0, 0, 255)"></canvas>`);
  const got = await page.evaluate(() => {
    const x = c.getContext('2d'), at = (l, t) => [...x.getImageData(l, t, 1, 1).data];
    const draw = (filter, fill = '#f00') => { x.reset(); x.filter = filter; x.fillStyle = fill; x.fillRect(20, 20, 40, 40); return x.filter; };
    const out = {};
    draw('invert(1)'); out.invert = at(40, 40);
    draw('url(#turn)'); out.element = at(40, 40);
    draw('drop-shadow(30px 0 0 currentcolor)'); out.shadow = [at(75, 40), at(40, 40)];
    draw('blur(4px)'); out.blur = [at(40, 40)[0], at(18, 40)[3] > 20, at(18, 40)[3] < 235];
    out.kept = [draw('nonsense(1)'), (x.filter = 'blur(2px)', x.filter = 'bad', x.filter)];
    x.reset(); x.beginPath(); x.rect(0, 0, 100, 30); x.clip(); x.filter = 'invert(1)'; x.fillStyle = '#f00'; x.fillRect(0, 0, 100, 100); out.clip = [at(50, 20), at(50, 50)];
    return out;
  });
  assert.deepEqual(got, { invert: [0, 255, 255, 255], element: [0, 255, 0, 255], shadow: [[0, 0, 255, 255], [255, 0, 0, 255]], blur: [255, true, true], kept: ['none', 'blur(2px)'], clip: [[0, 255, 255, 255], [0, 0, 0, 0]] });
};

// What a canvas is asked to be: wide colours, no alpha, and options that aren't any.
export const canvasSettings = async ({ page }) => {
  await page.setContent('<!doctype html>');
  const got = await page.evaluate(() => {
    const make = (o, w = 4, h = 4) => { const e = document.createElement('canvas'); e.width = w; e.height = h; return e.getContext('2d', o); };
    const error = f => { try { f(); return null; } catch (e) { return e.name; } };
    const solid = make({ alpha: false }), before = [...solid.getImageData(0, 0, 1, 1).data];
    solid.clearRect(0, 0, 4, 4); solid.globalCompositeOperation = 'destination-out'; solid.fillRect(0, 0, 4, 4);
    const wide = make({ colorSpace: 'display-p3' });
    wide.fillStyle = 'color(display-p3 0 1 0)'; wide.fillRect(0, 0, 4, 4);
    const own = wide.getImageData(0, 0, 1, 1), plain = wide.getImageData(0, 0, 1, 1, { colorSpace: 'srgb' });
    const huge = make(undefined, 60000, 60000);
    huge.fillRect(0, 0, 1, 1);
    return { before, after: [...solid.getImageData(0, 0, 1, 1).data], own: [own.colorSpace, ...own.data], other: make(5).canvas.width, plain: [plain.colorSpace, ...plain.data],
      errors: [error(() => make({ colorSpace: 'nothing' })), error(() => new OffscreenCanvas(-1, 1)), error(() => new OffscreenCanvas(NaN, 1))], huge: huge.canvas.toDataURL() };
  });
  assert.deepEqual(got, { before: [0, 0, 0, 255], after: [0, 0, 0, 255], own: ['display-p3', 0, 255, 0, 255], other: 4, plain: ['srgb', 0, 255, 0, 255], errors: ['TypeError', 'TypeError', 'TypeError'], huge: 'data:,' });
};

// A drawing is made as large as it is shown, so its edges stay sharp.
export const canvasDrawings = async ({ page }) => {
  await page.setContent('<!doctype html><canvas id=c width=200 height=100></canvas>');
  const got = await page.evaluate(async () => {
    const i = new Image(), x = c.getContext('2d');
    i.src = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="5" height="10" fill="lime"/><rect x="5" width="5" height="10" fill="blue"/></svg>');
    await i.decode();
    x.drawImage(i, 0, 0, 100, 100);
    x.drawImage(i, 5, 0, 5, 10, 100, 0, 100, 100);
    const at = l => [...x.getImageData(l, 50, 1, 1).data], sharp = [at(48), at(51), at(101), at(198)];
    const b = await createImageBitmap(i, { resizeWidth: 40, resizeHeight: 20 }), size = [b.width, b.height];
    x.reset(); x.drawImage(b, 0, 0);
    const error = async p => { try { await p; return null; } catch (e) { return e.name; } };
    return { sharp, size, bitmap: [at(2)[3], [...x.getImageData(18, 10, 1, 1).data], [...x.getImageData(21, 10, 1, 1).data]],
      errors: [await error(createImageBitmap(i, 0, 0, 0, 5)), await error(createImageBitmap(i, { resizeWidth: 0 })), await error(createImageBitmap(null))] };
  });
  const lime = [0, 255, 0, 255], blue = [0, 0, 255, 255];
  assert.deepEqual(got, { sharp: [lime, blue, blue, blue], size: [40, 20], bitmap: [0, lime, blue], errors: ['RangeError', 'InvalidStateError', 'TypeError'] });
};

// The page shows what a worker draws on its canvas, frame after frame.
export const canvasFromWorker = async ({ page }) => {
  await page.setContent('<!doctype html><style>body { margin: 0 } canvas { display: block; font: 20px monospace }</style><canvas id=c width=100 height=100></canvas>');
  const tell = () => page.evaluate(() => new Promise(r => { worker.onmessage = e => r(e.data); worker.postMessage(null); }));
  const first = await page.evaluate(() => new Promise((done, bad) => {
    const code = `let x, n = 0; onmessage = e => {
      if (e.data) { x = e.data.getContext('2d'); }
      x.reset(); x.filter = 'drop-shadow(0 0 0 canvastext)'; x.fillStyle = ['rgb(0, 200, 0)', 'rgb(0, 0, 200)'][n++ % 2]; x.fillRect(0, 0, 100, 100);
      requestAnimationFrame(() => postMessage(n));
    };`;
    window.worker = new Worker(URL.createObjectURL(new Blob([code])));
    worker.onmessage = e => done(e.data); worker.onerror = e => bad(new Error(e.message));
    const off = c.transferControlToOffscreen();
    worker.postMessage(off, [off]);
    try { c.width = 5; bad(new Error('the page can still size it')); } catch {}
  }));
  assert.equal(first, 1);
  await page.waitForTimeout(100);
  near(await shown(page, 50, 50), [0, 200, 0], 1, 'first drawing');
  assert.equal(await tell(), 2);
  await page.waitForTimeout(100);
  near(await shown(page, 50, 50), [0, 0, 200], 1, 'second drawing');
};
