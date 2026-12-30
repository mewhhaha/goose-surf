// Extreme lengths in CSS filters, shadows and shapes, and very many clips of saved
// canvas states: they must not end the page's process, and they look like the
// strongest blur, or like a shadow that is out of sight. KS_HOST names a native
// host; COMPARE_CHROMIUM a browser to compare with; without either the Node host runs.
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
  // Each check has a page of its own, for what a crash takes along.
  const run = async (name, look, want) => {
    const page = await browser.newPage();
    let got;
    try {
      await page.setViewportSize({width: 200, height: 200});
      got = await look(page);
    } catch (e) { got = String(e.message).split('\n')[0]; }
    if (JSON.stringify(got) === JSON.stringify(want)) passed++;
    else { failed++; console.log(`${name}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`); }
    await page.close().catch(() => {});
  };
  const shot = async (page, html) => {
    await page.setContent('<!doctype html><body style="margin:0">' + html);
    return (await page.screenshot()).toString('base64');
  };
  // The colours at some points of a screenshot, by decoding it in the page.
  const colours = (page, data, points) => page.evaluate(async ({data, points}) => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + data;
    await image.decode();
    const x = Object.assign(document.createElement('canvas'), {width: image.width, height: image.height}).getContext('2d');
    x.drawImage(image, 0, 0);
    return points.map(([a, b]) => [...x.getImageData(a, b, 1, 1).data.slice(0, 3)].join());
  }, {data, points});
  const box = (style, more = '') => `<div style="position:absolute;left:40px;top:40px;width:50px;height:50px;background:red;${style}">${more}</div>`;
  const RED = '255,0,0', WHITE = '255,255,255', BLUE = '0,0,255';
  const lengths = ['1e5px', '1e9px', '1e15px', '1e30px', 'calc(infinity * 1px)'];

  // What is blurred that much can't be seen any more; the box itself stays.
  for (const v of lengths) {
    await run(`blur(${v})`, async page => colours(page, await shot(page, box(`filter:blur(${v})`)), [[65, 65], [150, 150]]), [WHITE, WHITE]);
    await run(`shadows ${v} away`, async page => {
      const seen = [];
      for (const style of [`filter:drop-shadow(${v} ${v} 3px blue)`, `filter:drop-shadow(calc(-1 * ${v}) 0 blue)`, `filter:drop-shadow(${v} 0 ${v.startsWith('calc') ? '1e9px' : v} blue)`, `text-shadow:${v} ${v} 3px blue`, `box-shadow:${v} 0 9px blue`])
        seen.push(...await colours(page, await shot(page, box(style, '&nbsp;')), [[65, 65], [150, 150]]));
      return seen;
    }, Array(5).fill([RED, WHITE]).flat());
    await run(`circle(${v})`, async page => colours(page, await shot(page, box(`clip-path:circle(${v})`)), [[65, 65], [150, 150]]), [RED, WHITE]);
    await run(`blurred behind by ${v}`, async page => colours(page, await shot(page, `<div style="position:absolute;inset:0;background:red"></div>` + box(`background:none;backdrop-filter:blur(${v})`)), [[65, 65], [150, 150]]), [RED, RED]);
  }
  await run('lengths that are no number', async page => {
    const seen = [];
    for (const style of ['filter:blur(calc(NaN * 1px))', 'filter:blur(calc(-infinity * 1px))', 'filter:brightness(calc(infinity))', 'filter:drop-shadow(calc(NaN * 1px) 0 blue)', 'clip-path:inset(calc(NaN * 1px))'])
      seen.push(...await colours(page, await shot(page, box(style)), [[65, 65]]));
    return seen;
  }, Array(5).fill(RED));

  // From some strength on, a stronger blur makes no difference.
  const same = (make, strong) => async page => {
    const first = await shot(page, make(strong[0])), weaker = await shot(page, make(strong[0] / 4));
    const others = [];
    for (const v of strong.slice(1)) others.push(await shot(page, make(v)) === first);
    return [first !== weaker, ...others];
  };
  const wide = 'position:absolute;inset:-900px;background:linear-gradient(90deg,red 50%,blue 50%)';
  await run('the strongest blur', same(v => `<div style="${wide};filter:blur(${v}px)"></div>`, [532, 1000, 1e9]), [true, true, true]);
  await run('the strongest text shadow', same(v => `<div style="font:900 300px/200px serif;color:transparent;text-shadow:0 0 ${v}px blue">MMM</div>`, [270, 1000, 1e15]), [true, true, true]);
  await run('the strongest box shadow', same(v => `<div style="width:50px;height:200px;box-shadow:0 0 ${v}px blue"></div>`, [270, 1000, 1e5]), [true, true, true]);
  await run('very many blurs', async page => { await shot(page, box(`filter:${'blur(1px) '.repeat(200)}`)); return page.evaluate(() => 'alive'); }, 'alive');

  // A coloured copy of what is out of sight itself.
  for (const far of [300, 9999, 99999]) await run(`a shadow from ${far} pixels away`, async page => {
    const seen = [];
    for (const [x, y] of [[-1, 0], [1, 0], [0, -1], [0, 1]])
      seen.push(...await colours(page, await shot(page, `<div style="position:fixed;left:${60 + x * far}px;top:${60 + y * far}px;width:40px;height:40px;background:red;filter:drop-shadow(${-x * far}px ${-y * far}px 0 blue)"></div>`), [[80, 80], [55, 80], [80, 105], [105, 80], [80, 55]]));
    return seen;
  }, Array(4).fill([BLUE, WHITE, WHITE, WHITE, WHITE]).flat());

  // Clips of saved states.
  const canvas = draw => async page => { await page.setContent('<canvas width=120 height=120>'); return page.evaluate(draw); };
  for (const [name, half] of [['whole', 0], ['half', .5]]) await run(`20000 saved clips at ${name} pixels`, async page => {
    await page.setContent('<canvas width=120 height=120>');
    return page.evaluate(half => {
      const x = document.querySelector('canvas').getContext('2d');
      for (let i = 0; i < 20000; i++) { x.save(); x.beginPath(); x.rect(half, half, 100, 100); x.clip(); }
      x.fillRect(90, 90, 30, 30);
      for (let i = 0; i < 20000; i++) x.restore();
      x.fillRect(110, 0, 5, 5);
      return [[95, 95], [105, 105], [112, 2]].map(([a, b]) => x.getImageData(a, b, 1, 1).data[3]);
    }, half);
  }, [255, 0, 255]);
  await run('clips in clips', canvas(() => {
    const x = document.querySelector('canvas').getContext('2d'), seen = [];
    const clip = (...r) => { x.beginPath(); x.rect(...r); x.clip(); };
    const look = () => { x.putImageData(x.createImageData(120, 120), 0, 0); x.fillRect(0, 0, 120, 120); seen.push([[5, 5], [15, 15], [35, 35], [55, 55], [85, 85]].map(([a, b]) => (x.getImageData(a, b, 1, 1).data[3] ? 1 : 0)).join('')); };
    clip(10, 10, 80, 80); look();
    x.save(); clip(30, 0, 90, 120); look();
    x.save(); clip(50, 50, -30, -30); look();
    x.save(); clip(60, 60, 20, 20); look();
    x.restore(); x.beginPath(); x.arc(40, 40, 12, 0, 7); x.clip(); look();
    clip(0, 0, 120, 120); look();
    x.restore(); clip(0, 0, 60, 60); look();
    x.restore(); look();
    x.save(); x.beginPath(); x.clip(); look();
    x.restore(); x.reset(); x.fillRect(0, 0, 9, 9); seen.push(x.getImageData(5, 5, 1, 1).data[3]);
    return seen;
  }), ['01111', '00111', '00100', '00000', '00100', '00100', '00110', '01111', '00000', 255]);
} finally {
  await browser?.close().catch(() => {});
  host?.kill();
}
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
