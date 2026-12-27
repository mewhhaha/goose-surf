// Forms: typing, what clicks do, who owns a control, and how fields look.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { colors } from '../tools/reference-png.mjs';

// The colours in the picture of a page, with how many pixels have each.
const palette = async (page, width, height) => {
  const shot = colors(await page.screenshot(), width, height), all = {};
  for (let i = 0; i < shot.length; i += 3) { const k = shot.subarray(i, i + 3).join(); all[k] = (all[k] ?? 0) + 1; }
  return all;
};

// Only what can be part of a number gets in, and half a number isn't one.
export const typedNumbers = async ({ page }) => {
  await page.setContent('<!doctype html><input id=n type=number step=any>');
  const after = async text => {
    await page.evaluate(() => { n.value = ''; n.focus(); });
    await page.keyboard.type(text);
    return page.evaluate(() => [n.value, n.validity.badInput]);
  };
  assert.deepEqual(await after('12a.5'), ['12.5', false]);
  assert.deepEqual(await after('-3e2'), ['-3e2', false]);
  assert.deepEqual(await after('1e'), ['', true]);
  assert.deepEqual(await after('-'), ['', true]);
};
// An address is checked and sent in ASCII, and shown as it was typed.
export const typedEmails = async ({ page }) => {
  await page.setContent('<!doctype html><form id=f><input id=e name=e type=email></form>');
  await page.focus('#e');
  await page.keyboard.type('a@bücher.example');
  assert.deepEqual(await page.evaluate(() => [e.value, e.validity.valid, new FormData(f).get('e')]), ['a@xn--bcher-kva.example', true, 'a@xn--bcher-kva.example']);
};
// A change is told of when it differs from the text before typing.
export const changesAfterScripts = async ({ page }) => {
  await page.setContent('<!doctype html><input id=a><input id=b>');
  await page.evaluate(() => { window.seen = []; for (const n of [a, b]) n.onchange = () => seen.push(`${n.id}:${n.value}`); });
  await page.focus('#a'); await page.keyboard.type('one'); await page.focus('#b');
  await page.evaluate(() => { a.value = 'script'; });
  await page.focus('#a'); await page.focus('#b');
  await page.focus('#a'); await page.keyboard.type('x'); await page.keyboard.press('Backspace'); await page.focus('#b');
  assert.deepEqual(await page.evaluate(() => seen), ['a:one']);
};
// Steps are counted in decimals, however small they are.
export const stepsInDecimals = async ({ page }) => {
  await page.setContent('<!doctype html><input id=n type=number>');
  const off = (step, value) => page.evaluate(([step, value]) => { n.step = step; n.value = value; return n.validity.stepMismatch; }, [step, value]);
  assert.deepEqual([await off('0.1', '0.3'), await off('0.1', '1.05'), await off('0.000000001', '1.0000000015'), await off('0.01', '1234567.891'), await off('3e-15', '17'), await off('1e-12', '-12345678.9')],
    [false, true, true, true, true, false]);
};
// A value from the page's source is checked too.
export const parsedValidity = async ({ page }) => {
  await page.setContent('<!doctype html><style>:invalid{color:rgb(1,2,3)}</style><input value=abc pattern="\\d+"><input value=123 pattern="\\d+"><input type=email value=x><input type=number value=5 max=3>');
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('input')].map(n => getComputedStyle(n).color === 'rgb(1, 2, 3)')), [true, false, true, true]);
};
// The innermost thing on the way that does something with a click gets it.
export const clickDefaults = async ({ page }) => {
  await page.setContent('<!doctype html><form id=f><a href="#link"><button type=button id=b>x</button><button id=s>y</button></a><input type=checkbox id=c></form><label for=t id=l>z</label><input id=t>');
  await page.evaluate(() => { window.sent = 0; f.onsubmit = e => { e.preventDefault(); sent++; }; });
  await page.click('#s');
  assert.deepEqual(await page.evaluate(() => [sent, location.hash]), [1, '']);
  // A control changed by its own click does what it is now.
  await page.evaluate(() => { c.onclick = () => { c.type = 'submit'; }; });
  await page.click('#c');
  assert.equal(await page.evaluate(() => sent), 2);
  await page.evaluate(() => l.focus());
  assert.equal(await page.evaluate(() => document.activeElement.id), 't');
};
// Pressing something that is partly in sight leaves the page where it is.
export const pressKeepsPlace = async ({ page }) => {
  await page.setViewportSize({ width: 300, height: 200 });
  for (const what of ['<button style="height:100px">x</button>', '<input style="height:100px">', '<div tabindex=0 style="height:100px">x</div>']) {
    await page.setContent(`<!doctype html><body style="margin:0;height:900px"><div style="height:160px"></div>${what}`);
    await page.mouse.click(10, 190);
    assert.deepEqual(await page.evaluate(() => [scrollY, document.activeElement === document.body]), [0, false]);
  }
};
// The space bar holds a button down, but not one that its listener disabled.
export const spaceHolds = async ({ page }) => {
  await page.setContent('<!doctype html><button id=b>x</button><input type=checkbox id=c>');
  const held = () => page.evaluate(() => [b.matches(':active'), c.matches(':active')]);
  await page.focus('#b'); await page.keyboard.down(' ');
  assert.deepEqual(await held(), [true, false]);
  await page.keyboard.up(' ');
  assert.deepEqual(await held(), [false, false]);
  await page.evaluate(() => { c.onkeydown = () => { c.disabled = true; }; });
  await page.focus('#c'); await page.keyboard.down(' ');
  assert.deepEqual(await held(), [false, false]);
  await page.keyboard.up(' ');
};
// One of a group is on, also after names and owners change.
export const radioGroups = async ({ page }) => {
  await page.setContent('<!doctype html><form id=f></form><input type=radio name=x id=a checked><input type=radio name=y id=b checked><input type=radio name=x id=c form=f checked>');
  const on = () => page.evaluate(() => [a, b, c].map(n => +n.checked).join(''));
  assert.equal(await on(), '111');
  await page.evaluate(() => { b.name = 'x'; });
  assert.equal(await on(), '011');
  await page.evaluate(() => { c.removeAttribute('form'); });
  assert.equal(await on(), '001');
};
// A base names the window for links and forms that name none. Going back
// brings what was filled in, except passwords and what asks not to.
export const formTargets = async ({ page }) => {
  const server = createServer((q, r) => {
    r.writeHead(200, { 'Content-Type': 'text/html' });
    r.end(q.url.startsWith('/base') ? '<!doctype html><base target=into><iframe name=into></iframe><form id=f action=/sent><input name=q value=1></form>' :
      q.url.startsWith('/fill') ? '<!doctype html><form action=/sent id=f><input id=a name=a value=first><input id=p name=p type=password><input id=o name=o autocomplete=off><input id=c name=c type=checkbox><select id=s name=s><option>1<option>2</select><textarea id=t name=t>x</textarea></form>' : '<!doctype html>ok');
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${server.address().port}`;
  try {
    await page.goto(at + '/base');
    assert.deepEqual(await page.evaluate(async () => {
      const frame = document.querySelector('iframe'), loaded = new Promise(r => { frame.onload = r; });
      f.submit(); await loaded;
      return [location.pathname, frame.contentWindow.location.pathname + frame.contentWindow.location.search];
    }), ['/base', '/sent?q=1']);
    await page.goto(at + '/fill');
    await page.evaluate(() => { a.value = 'mine'; p.value = 'secret'; o.value = 'not kept'; c.checked = true; s.value = '2'; t.value = 'two\nlines'; });
    await page.goto(at + '/sent');
    await page.goBack();
    await page.waitForFunction(() => window.a?.value === 'mine');
    assert.deepEqual(await page.evaluate(() => [a.value, p.value, o.value, c.checked, s.value, t.value]), ['mine', '', '', true, '2', 'two\nlines']);
    // A new visit starts afresh.
    await page.goto(at + '/fill?again');
    assert.deepEqual(await page.evaluate(() => [a.value, c.checked, s.value]), ['first', false, '1']);
  } finally { server.closeAllConnections(); server.close(); }
};
// A placeholder has a style of its own, on the field's line.
export const placeholderStyles = async ({ page }) => {
  await page.setViewportSize({ width: 200, height: 60 });
  await page.setContent('<!doctype html><style>body{margin:0;background:white}input{width:180px;height:50px;border:0;outline:0;font:40px/50px "Liberation Sans"}.a::placeholder{color:red;background:yellow}</style><input class=a placeholder=HHH>');
  const look = await palette(page, 200, 60);
  assert.ok(look['255,0,0'] > 300 && look['255,255,0'] > 3000, JSON.stringify(look));
  assert.deepEqual(await page.evaluate(() => { const n = document.querySelector('input'), c = () => getComputedStyle(n, '::placeholder').color, had = c(); n.className = ''; return [had, c()]; }), ['rgb(255, 0, 0)', 'rgb(117, 117, 117)']);
  const plain = await palette(page, 200, 60);
  assert.ok(plain['117,117,117'] > 300 && !plain['255,255,0'], JSON.stringify(plain));
};
// A slider with suggestions is taller and has marks at those on a step.
export const sliderMarks = async ({ page }) => {
  await page.setViewportSize({ width: 129, height: 22 });
  await page.setContent('<!doctype html><style>body{margin:0;background:white}input{margin:0;display:block}</style><input id=r type=range min=0 max=100 step=10 value=0 list=l><datalist id=l><option value=50><option value=55><option value=100><option value=200></datalist>');
  const marks = async () => {
    const shot = colors(await page.screenshot(), 129, 22), at = [];
    for (let x = 0; x < 129; x++) { const i = (19 * 129 + x) * 3; if (shot[i] < 200) at.push(x); }
    return at;
  };
  assert.deepEqual(await marks(), [64, 120]);
  assert.equal(await page.evaluate(() => r.offsetHeight), 22);
  await page.evaluate(() => { r.dir = 'rtl'; });
  assert.deepEqual(await marks(), [8, 64]);
  assert.equal(await page.evaluate(() => { r.removeAttribute('list'); return r.offsetHeight; }), 16);
};
// The button of a file field can be styled. The field grows with it, and its line stands on the same baseline as the text around it.
export const fileFieldButtons = async ({ page }) => {
  await page.setContent(`<!doctype html><style>body{margin:0;background:#fff}div{height:50px}#b::file-selector-button{padding:8px 16px;margin-right:16px;border:0;background:#0a0}#c::file-selector-button{display:none}#d{height:12px;padding:0}#d::file-selector-button{height:40px;background:#a00;border:0}</style>
    <div><input id=a type=file></div><div><input id=b type=file></div><div><input id=c type=file></div><div><input id=d type=file></div>`);
  const [a, b, c, d] = await page.evaluate(() => [...document.querySelectorAll('input')].map(n => n.getBoundingClientRect().height));
  assert.deepEqual([b - a, a - c, d], [10, 6, 12]);
  assert.deepEqual(await page.evaluate(() => { const s = getComputedStyle(document.querySelector('#a'), '::file-selector-button'); return [s.padding, s.marginRight, s.borderTopWidth, s.boxSizing]; }), ['1px 6px', '4px', '2px', 'border-box']);
  const seen = await palette(page, ...await page.evaluate(() => [innerWidth, innerHeight]));
  assert.ok(seen['0,170,0'] > 1500, `green ${seen['0,170,0']}`);
  // A field that is not tall enough cuts its button off.
  assert.ok(seen['170,0,0'] > 200 && seen['170,0,0'] < 1200, `red ${seen['170,0,0']}`);
};
// A colour that only an animation brings leaves a field its own look. A page's own colour doesn't.
export const animatedFieldLook = async ({ page }) => {
  await page.setContent(`<!doctype html><style>body{margin:0;background:#fff}input{display:block;width:90px}@keyframes k{to{background-color:#f00}}#a{animation:1e9s steps(2,start) k}#b{background-color:#00f}</style><input id=a><input id=b>`);
  const seen = await palette(page, ...await page.evaluate(() => [innerWidth, innerHeight]));
  assert.equal(seen['255,128,128'] ?? 0, 0);
  assert.ok(seen['0,0,255'] > 1000);
};
// Pressing Escape closes the last dialog if that may be closed so, also one that was open in the page's source, and a page can refuse once.
export const dialogEscape = async ({ page }) => {
  await page.setContent(`<!doctype html><dialog open id=a closedby=closerequest>a</dialog><dialog id=b closedby=none>b</dialog><button id=k>k</button>`);
  const open = () => page.evaluate(() => [a.open, b.open]);
  await page.keyboard.press('Escape');
  assert.deepEqual(await open(), [false, false]);
  await page.evaluate(() => { a.show(); b.show(); });
  await page.keyboard.press('Escape');
  assert.deepEqual(await open(), [true, true]);
  await page.setContent('<!doctype html><dialog id=c>c</dialog>');
  await page.evaluate(() => { c.showModal(); window.asked = []; c.oncancel = e => { asked.push(e.cancelable); e.preventDefault(); }; });
  await page.mouse.click(5, 5);
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => c.open), true);
  await page.keyboard.press('Escape');
  assert.deepEqual(await page.evaluate(() => [c.open, ...asked]), [false, true, false]);
};
