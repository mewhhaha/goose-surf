// Page tests about the mouse, pens and fingers: which events a page gets and
// in what order, captures, pointer lock, drags that scroll and number fields.
import assert from 'node:assert/strict';

const BOXES = '<!doctype html><style>*{margin:0}#p{width:400px;height:300px}#a,#b{width:100px;height:100px}</style><div id=p><div id=a></div><div id=b></div></div>';
const KINDS = ['pointerover', 'pointerenter', 'pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'pointerout', 'pointerleave', 'gotpointercapture', 'lostpointercapture', 'mouseover', 'mouseenter', 'mousemove', 'mousedown', 'mouseup', 'mouseout', 'mouseleave', 'click', 'auxclick', 'dblclick'];
// A page with two boxes that notes its events, short: p for pointer, m for mouse.
const boxes = async (page, fields = [], html = BOXES) => {
  await page.setContent(html);
  await page.evaluate(([kinds, fields]) => {
    window.log = [];
    for (const id of ['p', 'a', 'b']) for (const kind of kinds) document.getElementById(id).addEventListener(kind, e => {
      if (e.eventPhase !== 2) return;
      log.push(kind.replace('pointer', 'p').replace('mouse', 'm') + '@' + id + fields.map(k => ' ' + e[k]).join(''));
    });
  }, [KINDS, fields]);
  const cdp = await page.context().newCDPSession(page);
  return {
    mouse: (type, x, y, more) => cdp.send('Input.dispatchMouseEvent', { type: 'mouse' + type, x, y, ...more }),
    touch: (type, ...points) => cdp.send('Input.dispatchTouchEvent', { type: 'touch' + type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) }),
    log: async () => (await page.evaluate(() => log.splice(0))).join(', '),
    end: () => cdp.detach(),
  };
};
const LEFT = { button: 'left', buttons: 1, clickCount: 1 }, LEFT_UP = { button: 'left', buttons: 0, clickCount: 1 };

export const mouseOrder = async ({ page }) => {
  const { mouse, log, end } = await boxes(page, ['button', 'buttons', 'movementX', 'movementY']);
  await mouse('Moved', 50, 50); await mouse('Moved', 60, 150);
  assert.equal(await log(), 'pover@a -1 0 0 0, penter@p -1 0 0 0, penter@a -1 0 0 0, mover@a 0 0 0 0, menter@p 0 0 0 0, menter@a 0 0 0 0, pmove@a -1 0 0 0, mmove@a 0 0 0 0, ' +
    'pout@a -1 0 0 0, pleave@a -1 0 0 0, pover@b -1 0 0 0, penter@b -1 0 0 0, mout@a 0 0 0 0, mleave@a 0 0 0 0, mover@b 0 0 0 0, menter@b 0 0 0 0, pmove@b -1 0 10 100, mmove@b 0 0 10 100');
  // Only the first button presses the pointer, and only the last one lets it go.
  await mouse('Pressed', 60, 150, LEFT);
  await mouse('Pressed', 60, 150, { button: 'middle', buttons: 5, clickCount: 1 });
  await mouse('Released', 60, 150, { button: 'middle', buttons: 1, clickCount: 1 });
  await mouse('Released', 60, 150, { button: 'left', buttons: 0, clickCount: 0 });
  assert.equal(await log(), 'pdown@b 0 1 0 0, mdown@b 0 1 0 0, pmove@b 1 5 0 0, mdown@b 1 5 0 0, pmove@b 1 1 0 0, mup@b 1 1 0 0, auxclick@b 1 1 0 0, pup@b 0 0 0 0, mup@b 0 0 0 0');
  await end();
};

// What a listener takes away or moves is left at once, and new when it's back.
export const pointerTargetsGone = async ({ page }) => {
  const run = async (kind, back) => {
    const fresh = await page.context().newPage(), { mouse, log } = await boxes(fresh);
    await fresh.evaluate(([kind, back]) => { if (!back) b.remove(); a.addEventListener(kind, () => { log.push('-'); if (back) p.prepend(a); else a.remove(); }, { once: true }); }, [kind, back]);
    await mouse('Moved', 50, 50);
    await mouse('Pressed', 50, 50, LEFT); await mouse('Released', 50, 50, LEFT_UP);
    const all = await log();
    await fresh.close();
    return all.slice(all.indexOf('-'));
  };
  assert.equal(await run('pointerover', false), '-, penter@p, penter@a, pmove@a, mmove@a, pover@p, mover@p, menter@p, pdown@p, mdown@p, pup@p, mup@p, click@p');
  assert.equal(await run('pointerdown', false), '-, mdown@p, pover@p, mover@p, pup@p, mup@p');
  assert.equal(await run('pointerup', false), '-, mup@p, pover@p, mover@p');
  assert.equal(await run('pointerdown', true), '-, mdown@p, pover@a, penter@a, mover@a, menter@a, pup@a, mup@a');
  assert.equal(await run('mousemove', true), '-, pover@a, penter@a, mover@a, menter@a, pdown@a, mdown@a, pup@a, mup@a, click@a');
};

export const pointerCaptures = async ({ page }) => {
  const { mouse, touch, log, end } = await boxes(page);
  await page.evaluate(() => a.addEventListener('pointerdown', e => b.setPointerCapture(e.pointerId)));
  await mouse('Pressed', 50, 50, LEFT); await log();
  await mouse('Moved', 52, 50, LEFT);
  assert.equal(await log(), 'pout@a, pleave@a, pover@b, penter@b, gotpcapture@b, mout@a, mleave@a, mover@b, menter@b, pmove@b, mmove@b');
  await mouse('Released', 52, 50, LEFT_UP); await mouse('Moved', 55, 50);
  assert.equal(await log(), 'pup@b, mup@b, lostpcapture@b, click@b, pout@b, pleave@b, pover@a, penter@a, mout@b, mleave@b, mover@a, menter@a, pmove@a, mmove@a');
  // A finger is captured by what it touches, unless something else is said.
  await touch('Start', [50, 50]); await touch('Move', [55, 53]); await touch('End');
  assert.equal(await log(), 'pover@a, penter@p, penter@a, pdown@a, pout@a, pleave@a, pover@b, penter@b, gotpcapture@b, pmove@b, pup@b, lostpcapture@b, pout@b, pleave@b, pleave@p, mmove@a, mdown@a, mup@a, click@a');
  await end();
};

export const fingerOrder = async ({ page }) => {
  const { touch, log, end } = await boxes(page, ['detail']);
  await touch('Start', [50, 50]); await touch('End');
  const finger = 'pover@a 0, penter@p 0, penter@a 0, pdown@a 0, gotpcapture@a 0, pup@a 0, lostpcapture@a 0, pout@a 0, pleave@a 0, pleave@p 0';
  assert.equal(await log(), finger + ', mover@a 0, menter@p 0, menter@a 0, mmove@a 0, mdown@a 1, mup@a 1, click@a 1');
  await touch('Start', [50, 50]); await touch('End');
  assert.equal(await log(), finger + ', mmove@a 0, mdown@a 2, mup@a 2, click@a 2, dblclick@a 2');
  // A finger that nothing holds is over whatever it goes to.
  await page.evaluate(() => { p.style.touchAction = 'none'; a.addEventListener('pointerdown', e => { e.preventDefault(); a.releasePointerCapture(e.pointerId); }); });
  await touch('Start', [50, 50]); await touch('Move', [55, 150]); await touch('End');
  assert.equal(await log(), 'pover@a 0, penter@p 0, penter@a 0, pdown@a 0, pout@a 0, pleave@a 0, pover@b 0, penter@b 0, pmove@b 0, pup@b 0, pout@b 0, pleave@b 0, pleave@p 0');
  await end();
};

export const penEvents = async ({ page }) => {
  const { mouse, log, end } = await boxes(page, ['pointerType', 'tiltX', 'twist', 'isPrimary']);
  const pen = { pointerType: 'pen', tiltX: 20, twist: 9, force: 0.5 };
  await mouse('Pressed', 50, 50, { ...pen, ...LEFT }); await mouse('Released', 50, 50, { ...pen, ...LEFT_UP });
  const all = (await log()).split(', ').filter(e => /@a/.test(e) && !/mouse/.test(e));
  assert.deepEqual(all.filter(e => /^p(down|up)|^click/.test(e)), ['pdown@a pen 20 9 true', 'pup@a pen 20 9 true', 'click@a pen 0 0 false']);
  assert.deepEqual(await page.evaluate(() => {
    const of = o => { const e = new PointerEvent('pointerdown', o); return [e.tiltX, e.tiltY, +e.azimuthAngle.toFixed(3), +e.altitudeAngle.toFixed(3)].join(' '); };
    return [of({}), of({ tiltX: 45 }), of({ tiltX: -30, tiltY: 60 }), of({ azimuthAngle: 1, altitudeAngle: 1 }), of({ altitudeAngle: 0 }), of({ tiltX: 45, azimuthAngle: 1 })];
  }), ['0 0 0 1.571', '45 0 0 0.785', '-30 60 1.893 0.501', '19 28 1 1', '90 0 0 0', '45 0 1 1.571']);
  await end();
};

// A drag that starts along one axis stays on it for a while, and touch-action
// says which ways it may start.
export const fingerScrolls = async ({ page }) => {
  const run = async (action, ...steps) => {
    await page.setContent(`<!doctype html><style>*{margin:0}</style><div id=s style="width:300px;height:300px;overflow:scroll;touch-action:${action}"><div style="width:2000px;height:2000px"></div></div>`);
    await page.evaluate(() => { window.end = ''; s.scrollTo(500, 500); for (const t of ['pointerup', 'pointercancel']) s.addEventListener(t, () => { end = t; }); });
    const cdp = await page.context().newCDPSession(page), out = [];
    let x = 150, y = 150;
    const send = (type, touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
    await send('touchStart', [{ x, y }]);
    for (const [dx, dy] of steps) {
      await send('touchMove', [{ x: x -= dx, y: y -= dy }]);
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      out.push(await page.evaluate(() => `${s.scrollLeft - 500},${s.scrollTop - 500}`));
    }
    await send('touchCancel', []);
    out.push(await page.evaluate(() => end));
    await cdp.detach();
    return out.join(' ');
  };
  assert.equal(await run('auto', [0, 30], [30, 0], [30, 0]), '0,15 0,15 30,15 pointercancel');
  assert.equal(await run('auto', [30, 30], [30, 0]), '19,19 49,19 pointercancel');
  assert.equal(await run('auto', [20, 30], [20, 30]), '0,18 0,48 pointercancel');
  assert.equal(await run('auto;scroll-axis-lock:none', [30, 5], [30, 5]), '15,3 45,8 pointercancel');
  assert.equal(await run('pan-x;scroll-axis-lock:none', [30, 5], [30, 5]), '15,0 45,0 pointercancel');
  assert.equal(await run('pan-x', [30, 0], [0, 30], [0, 30]), '15,0 15,0 15,0 pointercancel');
  assert.equal(await run('pan-x', [0, 30], [30, 0]), '0,0 0,0 pointercancel');
  assert.equal(await run('pan-down', [0, 30], [0, -30]), '0,15 0,-15 pointercancel');
  assert.equal(await run('pan-down', [0, -30], [0, 30]), '0,0 0,0 pointercancel');
  assert.deepEqual(await page.evaluate(() => ['pan-y pan-x', 'pinch-zoom pan-up pan-left', 'pan-y pinch-zoom pan-x', 'pan-x pan-left', 'none pan-x', 'bogus'].map(v => {
    s.style.touchAction = 'none'; s.style.touchAction = v;
    return getComputedStyle(s).touchAction;
  })), ['pan-x pan-y', 'pan-left pan-up pinch-zoom', 'manipulation', 'none', 'none', 'none']);
};

export const pointerLocks = async ({ page }) => {
  const { mouse, log, end } = await boxes(page, ['clientX', 'movementX']);
  assert.deepEqual(await page.evaluate(async () => {
    window.says = [];
    for (const t of ['pointerlockchange', 'pointerlockerror']) document.addEventListener(t, () => says.push(t.slice(11) + ' ' + (document.pointerLockElement?.id ?? null)));
    const name = async f => { try { await f(); return 'fine'; } catch (e) { return e.name; } };
    const why = await name(() => document.createElement('p').requestPointerLock());
    await new Promise(done => setTimeout(done, 50));
    return [why, document.pointerLockElement, ...says.splice(0)];
  }), ['WrongDocumentError', null, 'error null']);
  await mouse('Moved', 50, 50); await mouse('Pressed', 50, 50, LEFT); await mouse('Released', 50, 50, LEFT_UP); await log();
  await page.evaluate(() => b.requestPointerLock());
  await mouse('Moved', 60, 50); await mouse('Moved', 90, 50);
  await mouse('Pressed', 90, 50, LEFT); await mouse('Released', 90, 50, LEFT_UP);
  assert.equal(await log(), 'pmove@b 50 10, mmove@b 50 10, pmove@b 50 30, mmove@b 50 30, pdown@b 50 0, mdown@b 50 0, pup@b 50 0, mup@b 50 0, click@b 50 0');
  assert.deepEqual(await page.evaluate(async () => {
    const out = [document.pointerLockElement.id];
    try { a.setPointerCapture(1); } catch (e) { out.push(e.name); }
    b.remove();
    out.push(document.pointerLockElement);
    await new Promise(done => setTimeout(done, 50));
    return [...out, ...says];
  }), ['b', 'InvalidStateError', null, 'change b', 'change null']);
  await end();
};

// A number field asks before each step, also when its arrows are pressed.
export const numberSteps = async ({ page }) => {
  await page.setContent('<!doctype html><style>*{margin:0}</style><input id=n type=number value=5 step=3 min=0 style="width:100px;height:20px;border:0;padding:0">');
  await page.evaluate(() => { window.log = []; for (const t of ['beforeinput', 'input', 'change']) n.addEventListener(t, e => { log.push([t, e.inputType, e.data, n.value].join(' ').replace(/ +/g, ' ')); if (window.halt && t === 'beforeinput') e.preventDefault(); }); });
  const log = () => page.evaluate(() => log.splice(0).join(', '));
  await page.focus('#n');
  await page.keyboard.press('ArrowUp');
  assert.equal(await log(), 'beforeinput insertText 6 5, input 6, change 6');
  await page.mouse.click(92, 15);
  assert.equal(await log(), 'beforeinput insertText 3 6, input 3, change 3');
  await page.evaluate(() => { halt = true; });
  await page.mouse.click(92, 5);
  await page.keyboard.press('ArrowUp');
  assert.equal(await log(), 'beforeinput insertText 6 3, beforeinput insertText 6 3');
  // Most pages name the arrows only to hide them.
  await page.addStyleTag({ content: '::-webkit-inner-spin-button{appearance:none;margin:0}' });
  await page.mouse.click(92, 5);
  assert.equal(await log(), '');
};

// A finger that no element holds goes from the page into a frame and back.
export const fingerBetweenFrames = async ({ page }) => {
  await page.setContent('<!doctype html><style>*{margin:0;border:0}#a,iframe{display:block;width:200px;height:100px}</style><div id=a></div><iframe id=f sandbox="allow-scripts"></iframe>');
  await page.evaluate(() => new Promise(done => {
    window.log = [];
    addEventListener('message', e => { log.push(e.data); if (e.data === 'ready') done(); });
    f.srcdoc = `<style>*{margin:0;touch-action:none}#i{height:100px}</style><div id=i></div><script>
      for (const t of ['pointerover', 'pointermove', 'pointerup', 'pointerout']) i.addEventListener(t, e => parent.postMessage(t.slice(7) + '@i ' + e.clientY + ' ' + e.relatedTarget, '*'));
      parent.postMessage('ready', '*');
    <\/script>`;
  }));
  await page.evaluate(() => {
    document.documentElement.style.touchAction = 'none';
    const note = (el, name) => { for (const t of ['pointerover', 'pointermove', 'pointerup', 'pointerout']) el.addEventListener(t, e => log.push(`${t.slice(7)}@${name} ${e.clientY} ${e.relatedTarget?.id ?? null}`)); };
    note(a, 'a'); note(f, 'f');
    a.addEventListener('pointerdown', e => a.releasePointerCapture(e.pointerId));
  });
  const cdp = await page.context().newCDPSession(page), send = (type, ...y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: y.map(y => ({ x: 50, y })) });
  await send('touchStart', 50); await send('touchMove', 60); await send('touchMove', 150); await send('touchMove', 160); await send('touchMove', 70); await send('touchEnd');
  await page.waitForFunction(() => log.some(e => e.startsWith('out@i')));
  const all = await page.evaluate(() => log.slice(1));
  // (Chromium gives the place in the frame when a finger goes into it, and
  // the page's when it leaves.)
  assert.deepEqual(all.filter(e => !/@i/.test(e)).map(e => e.replace(/^(out@a|over@f) \d+ (f|a)$/, '$1 $2')), ['over@a 50 null', 'move@a 60 null', 'out@a f', 'over@f a', 'out@f 70 a', 'over@a 70 f', 'move@a 70 null', 'up@a 70 null', 'out@a 70 null']);
  assert.deepEqual(all.filter(e => /@i/.test(e)).map(e => e.replace(/^out@i.*/, 'out@i')), ['over@i 50 null', 'move@i 50 null', 'move@i 60 null', 'out@i']);
  await cdp.detach();
};
