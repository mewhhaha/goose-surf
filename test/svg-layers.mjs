// What has an effect in a drawing is painted in a layer that is no larger than
// what shows of it. A layer that is too small cuts something off; one as large
// as the drawing makes every small shape as slow as the whole picture.
// KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');

const defs = `<defs>
  <linearGradient id="fade"><stop stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient>
  <pattern id="dots" width="7.3" height="6.1" patternUnits="userSpaceOnUse" patternTransform="rotate(20)"><circle cx="3" cy="3" r="2" fill="navy"/></pattern>
  <marker id="arrow" markerWidth="6" markerHeight="5" refX="2" refY="2" orient="auto"><path d="M0 0L6 2L0 4z" fill="green"/></marker>
  <marker id="open" markerWidth="2" markerHeight="2" orient="33" overflow="visible" viewBox="0 0 10 10"><circle r="25" fill="context-stroke" opacity=".6"/></marker>
  <symbol id="sign" viewBox="0 0 60 60"><path d="M5 5h70v20z" opacity=".5" stroke="red" stroke-width="4"/></symbol>
  <filter id="shadow"><feDropShadow dx="6" dy="4" stdDeviation="3"/></filter>
  <filter id="far" x="-1" y="-1" width="3" height="3"><feGaussianBlur stdDeviation="8"/><feOffset dx="40" dy="-25"/></filter>
  <filter id="moved"><feDropShadow dx="70" dy="0" stdDeviation="9"/></filter>
  <filter id="flood" filterUnits="userSpaceOnUse" x="30" y="150" width="90.5" height="40"><feFlood flood-color="teal" flood-opacity=".5"/></filter>
  <filter id="noise" x="-20%" y="-20%" width="140%" height="140%"><feTurbulence baseFrequency=".07" numOctaves="2"/><feDisplacementMap in="SourceGraphic" scale="25"/></filter>
  <filter id="tile" x="-.5" y="-.5" width="2" height="2"><feOffset x="60" y="50" width="13" height="11"/><feTile/></filter>
  <filter id="used"><feImage href="#dot"/><feComposite in2="SourceGraphic" operator="over"/></filter>
  <filter id="lit"><fePointLight/><feDiffuseLighting surfaceScale="4"><fePointLight x="90" y="60" z="30"/></feDiffuseLighting></filter>
  <circle id="dot" cx="20" cy="20" r="18" fill="orange" opacity=".7"/>
  <clipPath id="round" clipPathUnits="objectBoundingBox"><circle cx=".5" cy=".5" r=".45"/></clipPath>
  <clipPath id="user" transform="rotate(12)"><path d="M40 40h90v70l-50 20z"/></clipPath>
  <mask id="half"><rect width="400" height="300" fill="url(#fade)"/></mask>
  <mask id="unit" maskContentUnits="objectBoundingBox" mask-type="alpha"><circle cx=".6" cy=".4" r=".4"/></mask>
  <mask id="soft"><circle cx="90" cy="75" r="15" fill="white" stroke="white" stroke-width="30" filter="url(#far)"/></mask>
  <filter id="woven" filterUnits="userSpaceOnUse"><feTurbulence baseFrequency=".12" stitchTiles="stitch"/></filter>
</defs>`;
const shapes = {
  rect: '<rect x="70.1" y="50.7" width="50" height="33"/>',
  spike: '<path d="M60 90L120 80L60 72" fill="none" stroke="#c30" stroke-width="9" stroke-miterlimit="30"/>',
  arcs: '<path d="M60 90c40 -90 60 70 90 -10a20 9 30 0 1 -30 40z" fill="url(#fade)" stroke="black" stroke-width="5" stroke-linejoin="round"/>',
  caps: '<path d="M60 60L110 75M80 100h0" stroke="purple" stroke-width="22" stroke-linecap="square" stroke-dasharray="20 5"/>',
  thin: '<line x1="50" y1="70" x2="130" y2="70" stroke="black"/>',
  steady: '<ellipse cx="12" cy="8" rx="5" ry="3" transform="translate(20 10) scale(6 9) skewX(20)" stroke="#28c" stroke-width="11" vector-effect="non-scaling-stroke"/>',
  markers: '<path d="M60 60L110 75L90 110" fill="none" stroke="red" stroke-width="4" marker-start="url(#open)" marker-mid="url(#arrow)" marker-end="url(#arrow)"/>',
  pattern: '<circle cx="90" cy="80" r="31.7" fill="url(#dots)"/>',
  text: '<text x="50" y="90" font-size="34" font-style="italic" font-weight="bold" stroke="red" text-decoration="underline overline" rotate="8">fjÅgy<tspan dy="20" opacity=".4" style="text-shadow:30px 20px 0 blue">tip</tspan></text>',
  image: `<image x="60" y="50" width="70" height="40" preserveAspectRatio="none" transform="rotate(25 90 70)" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='4' height='4'%3E%3Cpath d='M0 0h4L0 4z' fill='green'/%3E%3C/svg%3E"/>`,
  use: '<use href="#sign" x="55" y="45" width="80" height="50" stroke="url(#fade)"/>',
  inner: '<svg x="50" y="40" width="80" height="60" viewBox="5 5 40 40" overflow="visible"><rect width="60" height="20" fill="green" opacity=".5"/><circle cx="30" cy="30" r="15"/></svg>',
  group: '<g transform="rotate(-20 90 70)"><rect x="60" y="40" width="30" height="30" fill="gold" opacity=".8"/><g style="mix-blend-mode:multiply"><circle cx="100" cy="75" r="22" fill="tomato"/></g></g>',
  nested: '<g filter="url(#shadow)"><rect x="60" y="40" width="50" height="40" fill="gold"/><g filter="url(#woven)"/></g>',
  turned: '<rect x="1" y="1" width="6" height="5" stroke="#070" stroke-width="2" transform="translate(140 40) scale(-11 9) skewY(15)"/>',
  outlined: '<rect x="70" y="50" width="40" height="30" style="outline:4px dashed red;outline-offset:7px"/>',
  edge: '<circle cx="4" cy="5" r="30" fill="url(#fade)" stroke="black" stroke-width="6"/>',
  empty: '<path d="M70 70"/>',
};
const effects = ['opacity:.6', 'isolation:isolate', 'mix-blend-mode:difference', 'mix-blend-mode:multiply;opacity:.7',
  'filter:url(#shadow)', 'filter:url(#far)', 'filter:url(#moved)', 'filter:url(#flood)', 'filter:url(#noise)', 'filter:url(#tile)', 'filter:url(#used)', 'filter:url(#lit)',
  'filter:url(#shadow) url(#far)', 'filter:url(#missing)', 'filter:blur(1.2px)', 'filter:blur(6px) drop-shadow(-25px 18px 4px red)', 'filter:drop-shadow(30px -20px 0 lime) invert(1)',
  'clip-path:url(#round)', 'clip-path:url(#user);opacity:.5', 'clip-path:inset(-4px 20% 5px -9px)', 'mask:url(#half)', 'mask:url(#unit)', 'mask:url(#soft)', 'mask-image:linear-gradient(black,transparent)'];
// A foreignObject may paint anywhere, so that its group keeps a layer over all
// that is visible. An empty one shows nothing, and may change nothing.
const wide = '<foreignObject width="0" height="0"/>';
const drawing = (shape, whole) => `<svg width="200" height="200" viewBox="3.3 1 200 200">${defs}<rect width="150" height="100" fill="#cde"/>${shape.replace('@', whole ? wide : '')}</svg>`;
const page = body => `<!doctype html><style>body{margin:9px 0 0 6px;background:#fff}svg{display:inline-block}</style>${body}`;

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  for (const scale of [1, 1.5]) {
    const context = await browser.newContext({viewport: {width: 1220, height: 640}, deviceScaleFactor: scale});
    const tab = await context.newPage();
    for (const effect of effects) {
      const shot = async whole => {
        await tab.setContent(page(Object.values(shapes).map(shape => drawing(`<g style="${effect}">@${shape}</g>`, whole)).join('')));
        return tab.screenshot();
      };
      const small = await shot(false);
      assert.ok(small.equals(await shot(true)), `${effect} at ${scale} is cut off or moved in a small layer`);
    }
    await context.close();
  }

  // Sixty-four small shadows took over ten seconds when each blurred the whole
  // drawing. They take a few hundredths of one in layers of their own size.
  const tab = await browser.newPage({viewport: {width: 1280, height: 800}});
  await tab.setContent(page(`<svg width="1200" height="760">${defs}${Array.from({length: 64}, (_, i) =>
    `<circle cx="${i * 37 % 1200}" cy="${i * 53 % 760}" r="4" fill="red" filter="url(#shadow)"/>`).join('')}</svg>`));
  const start = performance.now();
  await tab.screenshot();
  const took = performance.now() - start;
  assert.ok(took < 3000, `64 small shadows took ${took.toFixed()} ms`);
  console.log('ok svg layers');
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
