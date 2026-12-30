// A page and a frame of the same site that are read by turns keep their styles
// and boxes: what makes those stale is seen, they stay apart, and reading by
// turns costs far less than doing both documents again.
// KS_HOST names a native host; without it the Node host runs.
// CHROMIUM=path tests that browser instead.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
// Whatever a full style or layout pass starts afresh is of one document. It has
// to change places with the other's, unless it is only used during a pass.
const source = Object.fromEntries(await Promise.all(['es_core', 'ks_css', 'ks_layout'].map(async name =>
  [name, await readFile(new URL(`../src/${name}.goose`, import.meta.url), 'utf8')])));
const part = (text, from, to) => { const at = text.indexOf(from); assert(at >= 0, from); return text.slice(at, text.indexOf(to, at)); };
const kept = new Set([...part(source.es_core, 'root struct AwayView {', '\n}').matchAll(/(\w+): /g)].map(m => m[1]));
const passing = new Set((
  'style_ver layout_ver layout_seq rule_stale css_seq css_moves_at css_base css_base_was css_held_was css_prev css_img_seen sd_inc sd_full ' +
  'sd_from sh_cache_gen sh_track_impure motion_base hi_measured hi_cached hi_styles layout_struct_dirty sheet_limit selector_limit ' +
  'sheet_unit_limit face_of vt rule_cand mlist mkeys mroots mhosts ilist ikeys hints cx_st cx_lh cx_zoom flow_ver flow_reuse top_memos turn_memos ' +
  'turn_last lay_memos lay_last lay_debt lay_depth lay_owed lay_paying items floats shape_edges math_marks math_fits math_dom try_values ' +
  'try_pending cur_tf fl_mark bfc_x bfc_y cnts cnt_mark cnt_wall quote_at svg_has_foreign svg_has_blend opens zl trimmed_doc hp_vb hp_nb ' +
  'hp_an hp_av sheets_dirty kept_ok kept_ver storing lay_gen lay_pass0 lay_in wide_memos wide_last keep_taint keep_items keep_loose keep_rest anchor_asked row_at table_at rows_kept tables_kept cells_kept cols_kept table_runs own_vars has_bare has_told has_list_seen has_own doc_quirks ua_math').split(' '));
for (const [name, fn] of [['ks_css', 'fn style_all('], ['ks_css', 'fn sheets_collect('], ['ks_layout', 'fn layout_pass(']]) {
  for (const [, field] of part(source[name], fn, '\n}').matchAll(/\bes\.(\w+)(?:\.clear\(\)| = )/g)) {
    assert(kept.has(field) || passing.has(field), `${fn}) resets ${field}, which AwayView doesn't have`);
  }
}

const native = process.env.KS_HOST;
const host = process.env.CHROMIUM ? null : spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = host && once(host, 'exit');

const style = `html { font: 16px/20px monospace } body { margin: 0 } p { margin: 0; width: 50% }
  @layer low, high; @layer high { .layered { height: 30px } } @layer low { .layered { height: 90px } }`;
const inside = `body { margin: 0 } p { margin: 0; width: 25% } p:not(.layered) { height: 10px } .tall.tall { height: 70px } .vw.vw { width: 50vw }
  @layer one, two, three, high, low; @layer low { .layered { height: 40px } } @layer high { .layered { height: 80px } }
  @media (max-width: 250px) { p:not(.layered) { height: 15px } } @media (prefers-color-scheme: dark) { p:not(.layered) { height: 25px } }`;
const read = selector => {
  const size = e => { const r = e.getBoundingClientRect(); return `${r.width}x${r.height}`; };
  const frame = document.querySelector('iframe');
  // Twice, so that each is asked again after the other.
  const all = [0, 1].map(() => [document, frame?.contentDocument].map(d => d && size(d.querySelector(selector))).join(' | '));
  if (all[0] !== all[1]) throw new Error(`first ${all[0]}, then ${all[1]}`);
  return all[0];
};

let browsers = 0;
const check = async browser => {
  const page = await browser.newPage({viewport: {width: 800, height: 600}});
  const start = async (doctype = '<!doctype html>') => {
    await page.setContent(`<!doctype html><style>${style}</style><p id=a>page<p class=layered>x</p><iframe style="width:400px;height:200px;border:0"></iframe>`);
    await page.evaluate(([html]) => {
      window.frame = document.querySelector('iframe');
      window.inner = frame.contentDocument;
      inner.open(); inner.write(html); inner.close();
    }, [`${doctype}<style>${inside}</style><p id=a>frame<p class=layered>x</p>`]);
  };
  const expect = async (what, wanted, selector = 'p') => assert.equal(await page.evaluate(read, selector), wanted, what);
  const change = async (what, wanted, f, selector) => { await page.evaluate(f); await expect(what, wanted, selector); };

  await start();
  await expect('two documents', '400x20 | 100x10');
  await expect('the order of layers in each', '400x30 | 100x40', '.layered');
  await change('a class in the frame', '400x20 | 100x70', () => { inner.querySelector('p').className = 'tall'; });
  await change('a sheet in the page', '80x20 | 100x70', () => { document.querySelector('style').append('p { width: 10% }'); });
  await change('both at once', '80x50 | 200x10', () => {
    document.querySelector('p').style.height = '50px'; inner.querySelector('p').className = 'vw';
  });
  await change('a rule of the frame', '80x50 | 200x33', () => { inner.styleSheets[0].insertRule('p { height: 33px !important }', 0); });
  await change('the frame made narrower by the page', '80x50 | 100x33', () => { frame.style.width = '200px'; });
  await change('its media query', '80x50 | 100x15', () => { inner.styleSheets[0].deleteRule(0); });
  await change('hidden', '80x50 | 0x0', () => { frame.style.display = 'none'; });
  await change('shown again', '80x50 | 100x15', () => { frame.style.display = ''; });
  await page.emulateMedia({colorScheme: 'dark'});
  await expect('dark', '80x50 | 100x25');
  await page.emulateMedia({colorScheme: 'light'});
  await page.setViewportSize({width: 500, height: 400});
  await expect('the page made narrower', '50x50 | 100x15');
  await page.setViewportSize({width: 800, height: 600});
  await change('a node that moves to the page', '80x20 | 50x40', () => {
    const moved = inner.querySelector('p'); moved.className = '';
    inner.body.append(document.querySelector('p')); document.body.prepend(moved);
  });
  await change('a frame that navigates', '80x20 | 60x7', () => {
    inner.open(); inner.write('<!doctype html><p style="width:60px;height:7px">'); inner.close();
  });
  await change('a frame that is gone', '80x20 | ', () => { frame.remove(); });

  await start('');
  await expect('quirks mode in the frame only', '0x0 | 0x0', 'head');
  assert.deepEqual(await page.evaluate(() => {
    const body = d => d.body.scrollHeight === d.documentElement.clientHeight;
    return [document, inner, document, inner].map(d => [d.compatMode, body(d), d.elementFromPoint(1, 1).textContent]);
  }), [['CSS1Compat', false, 'page'], ['BackCompat', true, 'frame'], ['CSS1Compat', false, 'page'], ['BackCompat', true, 'frame']]);

  await start();
  assert.deepEqual(await page.evaluate(() => {
    // Three documents, one frame in the other, and a scrolled one with its anchor.
    const deep = inner.createElement('iframe'); inner.body.append(deep);
    const last = deep.contentDocument; last.body.innerHTML = '<div style="height:44px">x</div>';
    const long = inner.createElement('div'); long.innerHTML = '<p>1<p>2<p>3'.repeat(60); inner.body.append(long);
    const tops = () => [document.querySelector('p'), inner.querySelector('p'), last.querySelector('div')].map(e => e.getBoundingClientRect().height);
    const before = tops();
    inner.scrollingElement.scrollTop = 900;
    const out = [before, tops(), inner.scrollingElement.scrollTop];
    document.querySelector('p').textContent = 'page two';
    inner.querySelector('p').textContent = 'frame two';
    return [...out, tops(), document.querySelector('p').innerText, inner.querySelector('p').innerText];
  }), [[20, 10, 44], [20, 10, 44], 900, [20, 10, 44], 'page two', 'frame two']);
  assert.deepEqual(await page.evaluate(() => {
    // The values that something had before the other document was asked start its transition.
    const sheet = inner.createElement('style');
    sheet.textContent = '.slow { width: 100px; transition: width 100s linear -50s } .slow.on { width: 200px }';
    inner.head.append(sheet);
    const p = inner.querySelector('p'); p.className = 'slow';
    const width = e => e.getBoundingClientRect().width;
    const out = [width(p), width(document.querySelector('p'))];
    p.classList.add('on');
    return [...out, Math.round(width(p)), width(document.querySelector('p')), Math.round(width(p))];
  }), [100, 400, 150, 400, 150]);

  if (host) {
    // A new color in the frame is told as painted, though every box stays.
    await start();
    const session = await page.context().newCDPSession(page);
    const {targetInfo: {targetId}} = await session.send('Target.getTargetInfo');
    const painted = async () => (await session.send('Kitesurf.getPaintDamageSince', {targetId})).nodeIds.length;
    await session.send('Kitesurf.markPaintDamage', {targetId});
    const color = value => page.evaluate(value => { inner.querySelector('.layered').style.color = value; }, value);
    await color('teal');
    assert.deepEqual([await painted(), await painted()], [1, 0]);
  }

  // Reading by turns against doing the styles and boxes of both again.
  const times = await page.evaluate(() => {
    const rows = Array.from({length: 1500}, (_, i) => `<div>Row ${i} <b>bold</b> some text</div>`).join('');
    document.body.innerHTML = rows + '<iframe></iframe>';
    const other = document.querySelector('iframe').contentDocument;
    other.body.innerHTML = rows;
    const sheets = [document, other].map(d => d.head.appendChild(d.createElement('style')));
    const turns = () => { document.body.offsetHeight; other.body.offsetHeight; };
    const time = f => { const from = performance.now(); for (let i = 0; i < 8; i++) f(i); return performance.now() - from; };
    turns();
    const least = f => Math.min(...[0, 1, 2].map(() => time(f)));
    return {read: least(turns), again: least(i => { for (const s of sheets) s.textContent = `b { padding: ${i % 2 + 1}px }`; turns(); })};
  });
  assert(times.read * 3 < times.again, `reading by turns takes ${times.read} ms, and doing both again ${times.again} ms`);
  await page.close();
  browsers++;
};
try {
  if (process.env.CHROMIUM) {
    const browser = await chromium.launch({executablePath: process.env.CHROMIUM});
    try { await check(browser); } finally { await browser.close(); }
  } else {
    const [line] = await once(host.stdout, 'data');
    const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
    await check(browser);
    await browser.close();
  }
} finally {
  if (host) { host.kill('SIGTERM'); await exited; }
}
assert.equal(browsers, 1);
console.log('frame switches: ok');
