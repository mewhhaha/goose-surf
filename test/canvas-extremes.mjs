// Extreme numbers in canvas calls: they may draw nothing, but must not end the
// page's process. Also the limits of a blur, and large areas, which are drawn in
// bands. KS_HOST names a native host; COMPARE_CHROMIUM a browser to compare with;
// without either the Node host runs.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const {chromium} = createRequire(process.env.KITESURF_TEST_DEPS ? process.env.KITESURF_TEST_DEPS + '/' : new URL('../examples/', import.meta.url))('playwright-core');
let host, browser, passed = 0, failed = 0;
try {
  if (process.env.COMPARE_CHROMIUM) browser = await chromium.launch({executablePath: process.env.COMPARE_CHROMIUM, args: ['--no-sandbox']});
  else {
    const native = process.env.KS_HOST;
    host = spawn(native || process.execPath, [...(native ? [] : [fileURLToPath(new URL('../host/ks-serve.mjs', import.meta.url))]), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
    const [line] = await once(host.stdout, 'data');
    browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  }
  // Each check has a page of its own, for the memory and for what a crash takes along.
  const run = async (name, look, want, arg) => {
    const page = await browser.newPage();
    let got, timer;
    try { got = await Promise.race([page.evaluate(look, arg), new Promise((_, no) => { timer = setTimeout(() => no(new Error('took too long')), 25000); })]); }
    catch (e) { got = String(e.message).split('\n')[0]; }
    clearTimeout(timer);
    if (JSON.stringify(got) === JSON.stringify(want)) passed++;
    else { failed++; console.log(`${name}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`); }
    await page.close().catch(() => {});
  };

  // The middle of a shadow at growing radii, for a shape beside the canvas.
  const shadows = ({image, radii}) => {
    const source = document.createElement('canvas');
    source.width = source.height = 200;
    source.getContext('2d').fillRect(0, 0, 200, 200);
    return radii.map(radius => {
      const c = document.createElement('canvas'), x = c.getContext('2d');
      c.width = c.height = 20;
      x.shadowColor = '#000'; x.shadowBlur = radius; x.shadowOffsetX = 600;
      if (image) x.drawImage(source, -690, -90); else { x.arc(-590, 10, 100, 0, 7); x.fill(); }
      return x.getImageData(10, 10, 1, 1).data[3];
    }).map((v, i, all) => (i ? (v === all[i - 1] ? 'same' : v < all[i - 1] ? 'weaker' : 'stronger') : v > 0 ? 'some' : 'none'));
  };
  await run('blur of a shape', shadows, ['some', 'weaker', 'weaker', 'same', 'same', 'same'], {image: false, radii: [100, 200, 270, 300, 3000, 1e9]});
  await run('blur of an image', shadows, ['some', 'weaker', 'same'], {image: true, radii: [300, 1064, 3000]});

  await run('huge filters', () => {
    for (const v of ['1e6', '1e9', '4294967296', '1e19', '1e40', '1e300']) for (const f of [`blur(${v}px)`, `drop-shadow(1px 1px ${v}px red)`, `drop-shadow(${v}px -${v}px 3px red)`]) {
      const x = document.createElement('canvas').getContext('2d');
      x.filter = f; x.fillRect(5, 5, 50, 50);
    }
    return 'done';
  }, 'done');

  await run('extreme numbers', () => {
    const image = document.createElement('canvas');
    image.width = image.height = 9;
    for (const v of [NaN, Infinity, -Infinity, 0, 1e-300, -1e-9, 1e9, -1e9, 2147483648, 1e15, -1e40, 1.7e308]) {
      const x = document.createElement('canvas').getContext('2d'), size = Math.abs(v) || 0;
      const step = f => { x.save(); try { f(); } catch (e) { if (!(e instanceof DOMException || e instanceof TypeError || e instanceof RangeError)) throw e; } x.restore(); };
      x.shadowColor = 'red'; x.shadowBlur = 3; x.font = '20px serif';
      for (const f of ['fillRect', 'strokeRect', 'clearRect']) { step(() => x[f](v, 5, 30, 30)); step(() => x[f](5, 5, v, v)); }
      step(() => { x.scale(v, v); x.fillRect(1, 1, 9, 9); x.strokeRect(1, 1, 9, 9); x.fillText('a', 1, 20); });
      step(() => { x.setTransform(v, v, v, v, v, v); x.fillRect(1, 1, 9, 9); });
      step(() => { x.shadowOffsetX = v; x.shadowOffsetY = v; x.fillRect(1, 1, 9, 9); });
      step(() => { x.shadowBlur = v; x.fillRect(1, 1, 9, 9); });
      step(() => { x.beginPath(); x.arc(5, 5, size, 0, v); x.arcTo(1, 1, 5, 9, size); x.lineTo(v, 5); x.bezierCurveTo(v, 1, 1, v, 9, 9); x.fill(); x.stroke(); });
      step(() => { x.lineWidth = v; x.miterLimit = v; x.setLineDash([size, 3]); x.lineDashOffset = v; x.strokeRect(5, 5, 60, 60); });
      step(() => { x.drawImage(image, v, 1, size, 9); });
      step(() => { x.letterSpacing = `${v}px`; x.font = `${size}px serif`; x.fillText('ab', 5, 20, v); x.measureText('ab'); });
      step(() => { const g = x.createRadialGradient(5, 5, 1, v, 5, size); g.addColorStop(0, 'red'); x.fillStyle = g; x.fillRect(0, 0, 90, 90); });
      step(() => { x.putImageData(x.createImageData(5, 5), 1, 1, v, v, v, v); });
      step(() => { image.width = v; });
      image.width = 9;
    }
    return 'done';
  }, 'done');

  await run('long dashed lines with round ends', () => {
    const x = document.createElement('canvas').getContext('2d');
    x.lineCap = 'round'; x.lineWidth = 200; x.setLineDash([1, 1]);
    x.moveTo(-1e6, 5); x.lineTo(1e6, 5);
    for (let i = 0; i < 3; i++) x.stroke();
    x.setLineDash(Array.from({length: 100000}, (_, i) => i % 7)); x.lineWidth = 1; x.strokeRect(5, 5, 60, 60);
    return 'done';
  }, 'done');

  // The same drawing on a large canvas and on a small one that shows a part of it.
  const parts = ({size, blur, half}) => {
    const draw = (x, left, top) => {
      x.translate(-left, -top);
      x.shadowColor = '#00f8'; x.shadowBlur = blur; x.shadowOffsetX = 9;
      x.fillStyle = '#f008';
      x.beginPath(); x.arc(size / 2, size / 2, half, 0, 7); x.arc(size / 2, size / 2, half - 60, 0, 7); x.fill('evenodd');
    };
    const large = document.createElement('canvas'), x = large.getContext('2d');
    large.width = large.height = size;
    draw(x, 0, 0);
    let worst = 0, ink = 0;
    for (let top = 0; top + 40 <= size; top += 520) {
      const at = Math.sqrt(Math.max(0, half * half - (top + 20 - size / 2) ** 2)), left = Math.max(0, Math.round(size / 2 - at) - 20);
      const small = document.createElement('canvas'), y = small.getContext('2d');
      small.width = small.height = 40;
      draw(y, left, top);
      const a = x.getImageData(left, top, 40, 40).data, b = y.getImageData(0, 0, 40, 40).data;
      for (let i = 0; i < a.length; i++) { worst = Math.max(worst, Math.abs(a[i] - b[i])); ink += b[i]; }
    }
    return [worst <= 2, ink > 0];
  };
  // (Chromium's smooth edges depend on where they are.)
  if (!process.env.COMPARE_CHROMIUM) await run('a large area in bands', parts, [true, true], {size: 4600, blur: 0, half: 2290});
  if (!process.env.COMPARE_CHROMIUM) await run('a large area with a shadow', parts, [true, true], {size: 4600, blur: 6, half: 2200});
  await run('a very large canvas', () => {
    const c = document.createElement('canvas'), x = c.getContext('2d');
    c.width = c.height = 8000;
    x.arc(4000, 4000, 3990, 0, 7); x.fill();
    return [[4000, 20], [4000, 4000], [7980, 4000], [4000, 7980], [30, 30]].map(([a, b]) => x.getImageData(a, b, 1, 1).data[3]);
  }, [255, 255, 255, 255, 0]);
} finally {
  await browser?.close().catch(() => {});
  host?.kill();
}
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
