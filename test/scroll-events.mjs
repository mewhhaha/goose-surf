import assert from 'node:assert/strict';

const frames = (page, count = 4) => page.evaluate(n => new Promise(resolve => {
  const tick = () => --n ? requestAnimationFrame(tick) : resolve();
  requestAnimationFrame(tick);
}), count);

// Keep the old coordinate occupied by another snap area. Nearest-offset
// selection alone would silently switch to that sibling on both axes.
export async function scrollResnap({page}) {
  for (const horizontal of [false, true]) {
    await page.setContent(`<!doctype html><style>
      #box {width:120px;height:120px;overflow:auto;overflow-anchor:none;
            scroll-snap-type:${horizontal ? 'x' : 'y'} mandatory;display:flex;
            flex-direction:${horizontal ? 'row' : 'column'}}
      #box div {flex:none;width:120px;height:120px;scroll-snap-align:start}
    </style><div id="box"><div></div><div id="chosen"></div><div></div><div></div></div>`);
    await frames(page);
    await page.evaluate(horizontal => {
      const box = document.querySelector('#box');
      const key = horizontal ? 'scrollLeft' : 'scrollTop';
      window.trace = [];
      for (const type of ['scroll', 'scrollend']) box.addEventListener(type, e => {
        trace.push([type, e.target === box, box[key]]);
      });
      box[key] = 108;
    }, horizontal);
    const check = async offset => {
      // Reflow must wake its own layout check even on an idle page.
      await page.waitForFunction(() => trace.some(([type]) => type === 'scrollend'), null, {polling:25});
      await frames(page);
      const trace = await page.evaluate(() => window.trace.splice(0));
      console.log('#42 re-snap', horizontal ? 'x' : 'y', offset, JSON.stringify(trace));
      assert.deepEqual(trace, [['scroll', true, offset], ['scrollend', true, offset]]);
    };
    await check(120);
    await page.evaluate(() => chosen.before(document.createElement('div')));
    await check(240);
    await page.evaluate(() => chosen.previousElementSibling.remove());
    await check(120);
    await page.evaluate(horizontal => {
      chosen.previousElementSibling.style[horizontal ? 'width' : 'height'] = '240px';
    }, horizontal);
    await check(240);
    // A different child now occupies the same coordinate. No movement.
    await page.evaluate(() => chosen.remove());
    await frames(page);
    assert.deepEqual(await page.evaluate(() => trace), []);
  }
}

// Content that goes for a while takes the scroll position with it, on both axes
// and in both writing directions, also when nothing asks for a frame.
export async function scrollShrunk({page}) {
  const all = [[146, 0], [0, 200], [146, 200]], both = all.slice(2), wrong = [], unended = [];
  // Content that goes on to the left or upwards has positions below zero.
  for (const [mode, dir, places] of [['horizontal-tb', 'ltr', all], ['vertical-lr', 'ltr', all], ['horizontal-tb', 'rtl', both], ['vertical-rl', 'ltr', both], ['vertical-rl', 'rtl', both]])
    for (const [right, down] of places) for (const whole of [true, false]) for (const name of ['page', 'box']) {
      const toLeft = mode === 'vertical-rl' || mode === 'horizontal-tb' && dir === 'rtl', upwards = mode !== 'horizontal-tb' && dir === 'rtl';
      const x = toLeft ? -right : right, y = upwards ? -down : down;
      await page.setContent(`<!doctype html><style>html {writing-mode:${mode};direction:${dir}} body {margin:0} #box {width:100px;height:100px;overflow:auto} .big {width:3000px;height:3000px}</style>
        <body>${name === 'box' ? '<div id="box"><div class="big"></div></div>' : '<div class="big"></div>'}`);
      const told = await page.evaluate(async ([x, y, whole, name]) => {
        const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
        const scroller = name === 'box' ? document.getElementById('box') : document.scrollingElement;
        const big = document.querySelector('.big'), parent = big.parentNode, trace = [];
        scroller.scrollTo(x, y);
        await wait(100);
        for (const type of ['scroll', 'scrollend'])
          (name === 'box' ? scroller : document).addEventListener(type, () => trace.push([type, scroller.scrollLeft, scroller.scrollTop]));
        if (whole) big.remove();
        else big.style.width = big.style.height = (name === 'box' ? 120 : Math.max(innerWidth, innerHeight) + 20) + 'px';
        await wait(100);
        // No position is read before the content is back: that would lay the page out.
        if (whole) parent.append(big); else big.style.width = big.style.height = '';
        return {at:[scroller.scrollLeft, scroller.scrollTop], view:[scroller.clientWidth, scroller.clientHeight], trace};
      }, [x, y, whole, name]);
      const side = name === 'box' ? 120 : Math.max(...told.view) + 20;
      const nearer = (at, most) => Math.sign(at) * Math.min(Math.abs(at), most) || 0;
      const left = whole ? [0, 0] : [nearer(x, side - told.view[0]), nearer(y, side - told.view[1])];
      const what = `${mode} ${dir} ${name} at ${x},${y} ${whole ? 'without' : 'with less'} content`;
      const want = left[0] === x && left[1] === y ? [] : [['scroll', ...left], ['scrollend', ...left]];
      // Chromium often doesn't tell of the end there.
      if ((x < 0 || y < 0) && told.trace.length === 1 && want.length === 2) { unended.push(what); want.pop(); }
      if (JSON.stringify([told.at, told.trace]) !== JSON.stringify([left, want])) wrong.push(`${what}: ${JSON.stringify([told.at, told.trace])}, not ${JSON.stringify([left, want])}`);
    }
  if (unended.length) console.log(`no scrollend, ${unended.length} times: ${unended.join('; ')}`);
  assert.deepEqual(wrong, []);
}

export async function scrollDispatch({page, context}) {
  await page.setContent(`<!doctype html><style>
    body {margin:0} #box {width:200px;height:200px;overflow:auto}
    #content {height:1600px}
  </style><div id="box"><div id="content"></div></div>`);
  await page.evaluate(() => {
    const box = document.querySelector('#box');
    window.trace = [];
    for (const type of ['scroll', 'scrollend', 'wheel', 'touchstart', 'touchend']) {
      document.addEventListener(type, e => trace.push([type, e.target.id, box.scrollTop]), {capture:true, passive:false});
    }
  });
  const session = await context.newCDPSession(page);
  await session.send('Emulation.setTouchEmulationEnabled', {enabled:true, maxTouchPoints:1});
  try {
    await frames(page);
    for (const mode of ['script', 'wheel', 'smooth', 'touch']) {
      if (mode === 'wheel') {
        await page.mouse.move(80, 90);
        await page.mouse.wheel(0, 80);
      } else if (mode === 'touch') {
        for (const [type,y] of [['touchStart',160], ['touchMove',125], ['touchMove',65], ['touchEnd']]) {
          await session.send('Input.dispatchTouchEvent', {type, touchPoints:y ? [{x:80,y}] : []});
          await page.waitForTimeout(90);
        }
      } else await page.evaluate(mode => document.querySelector('#box').scrollBy({
        top:80, behavior:mode === 'smooth' ? 'smooth' : 'instant'
      }), mode);
      await page.waitForFunction(() => trace.some(([type]) => type === 'scrollend'));
      await frames(page);
      const trace = await page.evaluate(() => window.trace.splice(0));
      console.log('#42 gesture', mode, JSON.stringify(trace));
      if (mode === 'script') {
        assert.deepEqual(trace, [['scroll','box',80], ['scrollend','box',80]]);
      } else if (mode === 'wheel') {
        assert.deepEqual(trace, [['wheel','content',80], ['scroll','box',160], ['scrollend','box',160]]);
      } else if (mode === 'touch') {
        assert.deepEqual(trace, [['touchstart','content',240], ['scroll','box',260],
          ['scroll','box',320], ['touchend','content',320], ['scrollend','box',320]]);
      } else {
        // The number of animation frames depends on the compositor.
        assert.deepEqual(trace.pop(), ['scrollend','box',240]);
        assert.ok(trace.length > 1);
        let last = 160;
        for (const [type,target,y] of trace) {
          assert.deepEqual([type,target], ['scroll','box']);
          assert.ok(y > last && y <= 240);
          last = y;
        }
        assert.equal(last,240);
      }
    }
    await page.evaluate(() => { const box = document.querySelector('#box'); box.scrollTop = box.scrollTop; });
    await frames(page);
    assert.deepEqual(await page.evaluate(() => trace), []);
  } finally {
    await session.send('Emulation.setTouchEmulationEnabled', {enabled:false});
    await session.detach();
  }
}

export async function scrollWheelRetarget({page, reference}) {
  await page.setContent(`<!doctype html><style>body {margin:0} div {height:100px}</style>
    <div id="first">wheel</div><div id="second"></div><div id="third"></div>`);
  await page.evaluate(() => {
    window.trace = [];
    window.addEventListener('wheel', e => {
      e.preventDefault();
      trace.push(e.target.id);
      if (trace.length === 1) first.style.height = '15px';
      if (trace.length === 2) first.style.display = 'none';
      if (trace.length === 3) second.remove();
    }, {passive:false});
  });
  await frames(page);
  await page.mouse.move(30,60);
  for (let i=1; i<=4; i++) {
    await page.mouse.wheel(0,20);
    await page.waitForFunction(n => trace.length === n, i);
  }
  await page.evaluate(() => { first.style.display = 'block'; });
  await page.mouse.move(30,8);
  await page.mouse.wheel(0,20);
  await page.waitForFunction(() => trace.length === 5);
  const targets = await page.evaluate(() => trace);
  console.log('#42 wheel', targets);
  // The shell starts a fresh transaction for independent CDP commands.
  // Goose latches the resized, still-rendered target at the same point.
  assert.deepEqual(targets, ['first', reference ? 'second' : 'first', 'second', 'third', 'first']);
}

export async function scrollViewport({page,context,reference}) {
  await page.setViewportSize({width:640,height:480});
  await page.setContent(`<!doctype html><style>
    body {margin:0;height:200vh} #fixed {position:fixed;left:15px;top:10px}
  </style><div id="fixed">fixed</div>`);
  const session = await context.newCDPSession(page);
  try {
    await session.send('Emulation.setPageScaleFactor', {pageScaleFactor:2});
    await frames(page);
    const metrics = async () => {
      const {cssVisualViewport:v, cssLayoutViewport:l} = await session.send('Page.getLayoutMetrics');
      return [v.scale, v.clientHeight, l.clientHeight, v.pageY, l.pageY];
    };
    assert.deepEqual(await metrics(), [2,240,480,0,0]);
    assert.deepEqual(await page.evaluate(() => {
      window.trace = [];
      for (const [name,target] of [['visual',visualViewport], ['document',document]]) {
        for (const type of ['scroll','scrollend']) target.addEventListener(type, e => {
          trace.push([type,name,e.target === target,visualViewport.offsetTop,scrollY]);
        });
      }
      return [visualViewport.scale, visualViewport.height, innerHeight, fixed.getBoundingClientRect().top];
    }), [2,240,480,10]);
    await session.send('Emulation.setTouchEmulationEnabled', {enabled:true, maxTouchPoints:1});
    for (const [type,y] of [['touchStart',180], ['touchMove',145], ['touchMove',85], ['touchEnd']]) {
      await session.send('Input.dispatchTouchEvent',{type,touchPoints:y ? [{x:80,y}] : []});
      await page.waitForTimeout(100);
    }
    await frames(page);
    const pan = await page.evaluate(() => window.trace.splice(0));
    const offset = pan.at(-1)?.[3];
    console.log('#42 scaled', JSON.stringify(pan), await metrics());
    assert.ok(offset > 60 && offset < 100);
    assert.deepEqual(pan, [['scroll','visual',true,offset-60,0], ['scroll','visual',true,offset,0],
      ['scrollend','visual',true,offset,0]]);
    assert.deepEqual(await metrics(), [2,240,480,offset,0]);
    await page.mouse.move(80,80);
    await page.mouse.wheel(0,40);
    await page.waitForFunction(() => trace.length >= 2);
    await frames(page);
    const wheel = await page.evaluate(() => trace);
    console.log('#42 scaled wheel', JSON.stringify(wheel));
    const expected = [['scroll','visual',true,offset+40,0], ['scrollend','visual',true,offset+40,0]];
    // The shell's compositor may deliver visual scrollend before scroll.
    if (reference && wheel[0][0] === 'scrollend') expected.reverse();
    assert.deepEqual(wheel, expected);
    assert.deepEqual(await metrics(), [2,240,480,offset+40,0]);
    assert.equal(await page.evaluate(() => fixed.getBoundingClientRect().top),10);
  } finally {
    await session.send('Emulation.setTouchEmulationEnabled', {enabled:false});
    await session.send('Emulation.setPageScaleFactor',{pageScaleFactor:1});
    await session.detach();
  }
}

export async function scrollGestures({page, context, reference}) {
  await page.setContent(`<!doctype html><style>
    body {margin:0;height:1800px} #box {width:200px;height:200px;overflow:auto;overscroll-behavior:contain}
    #box div {height:320px}
  </style><div id="box"><div></div></div>`);
  const session = await context.newCDPSession(page);
  try {
    await page.evaluate(() => {
      window.trace = [];
      const box = document.querySelector('#box');
      for (const type of ['scroll', 'scrollend']) box.addEventListener(type, () => trace.push([type, box.scrollTop]));
      box.addEventListener('wheel', e => trace.push(['wheel', e.deltaY]), {passive:false});
    });
    await frames(page);
    for (const speed of [300, 1600]) {
      await session.send('Input.synthesizeScrollGesture', {
        x:80, y:80, yDistance:-60, speed, gestureSourceType:'mouse', preventFling:true
      });
      await frames(page, 10);
      const trace = await page.evaluate(() => window.trace.splice(0));
      const top = speed === 300 ? 60 : 120;
      const wheels = trace.filter(([type]) => type === 'wheel');
      console.log('#42 speed', speed, wheels.length, 'wheels', trace.at(-1));
      assert.deepEqual(trace.filter(([type]) => type === 'scrollend'), [['scrollend',top]]);
      assert.deepEqual(trace.at(-1), ['scrollend',top]);
      assert.equal(wheels.reduce((sum,[,dy]) => sum + dy, 0),60);
      if (!reference) assert.deepEqual(trace, [['wheel',60], ['scroll',top], ['scrollend',top]]);
    }
    await page.mouse.move(80,80);
    await page.mouse.wheel(0,40);
    await frames(page,8);
    assert.deepEqual(await page.evaluate(() => [box.scrollTop,scrollY,trace]), [120,0,[['wheel',40]]]);
  } finally {
    await session.detach();
  }
}

export async function scrollPinch({page, context, reference}) {
  await page.setViewportSize({width:640,height:480});
  await page.setContent('<!doctype html><body style="height:1500px;margin:0">');
  const session = await context.newCDPSession(page);
  try {
    await session.send('Emulation.setTouchEmulationEnabled', {enabled:true, maxTouchPoints:2});
    await frames(page);
    for (const [type,dx] of [['touchStart',40], ['touchMove',80], ['touchMove',110], ['touchEnd']]) {
      const touchPoints = dx ? [-dx,dx].map((offset,id) => ({id, x:200+offset, y:200})) : [];
      await session.send('Input.dispatchTouchEvent', {type,touchPoints});
      await page.waitForTimeout(60);
    }
    await frames(page);
    const {cssVisualViewport:v} = await session.send('Page.getLayoutMetrics');
    const actual = await page.evaluate(() => [visualViewport.scale, visualViewport.offsetLeft, visualViewport.offsetTop]);
    console.log('#42 pinch', actual, [v.scale, v.offsetX, v.offsetY]);
    assert.ok(actual[0] > 1 && actual[1] > 0 && actual[2] > 0);
    assert.deepEqual(actual, [v.scale, v.offsetX, v.offsetY]);
    // Goose subtracts the 30px threshold once. Zooming from 1 to 160/110
    // then 2 at (200,200) adds 63px then 55px on each axis.
    if (!reference) assert.deepEqual(actual, [2,118,118]);
  } finally {
    await session.send('Emulation.setTouchEmulationEnabled', {enabled:false});
    await session.send('Emulation.setPageScaleFactor',{pageScaleFactor:1});
    await session.detach();
  }
}

// Independent overlay-scrollbar geometry and iframe child-scroll controls for
// WPT #206 ID 36 (scrollend-event-fires-to-iframe-window.html).
export async function iframeChildScrollAndGutter({page, context}) {
  await page.setContent(`<!doctype html><style>
    body { margin: 0; }
    .box { width: 200px; height: 200px; overflow: scroll; border: 1px solid red; }
    .bb { box-sizing: border-box; }
    .stable { scrollbar-gutter: stable; }
    .both { scrollbar-gutter: stable both-edges; }
    .thin { scrollbar-gutter: stable; scrollbar-width: thin; }
    .none { scrollbar-gutter: stable; scrollbar-width: none; }
    .inner { width: 400px; height: 400px; }
  </style>
  <div id=a class="box"><div class=inner></div></div>
  <div id=b class="box bb"><div class=inner></div></div>
  <div id=c class="box stable"><div class=inner></div></div>
  <div id=d class="box both"><div class=inner></div></div>
  <div id=e class="box thin"><div class=inner></div></div>
  <div id=f class="box none"><div class=inner></div></div>`);
  const geom = await page.evaluate(() => ['a','b','c','d','e','f'].map(id => {
    const el = document.getElementById(id);
    return [id, el.offsetWidth, el.clientWidth, el.clientLeft, el.offsetHeight, el.clientHeight, el.clientTop];
  }));
  console.log('#496 scrollbar geometry', JSON.stringify(geom));
  assert.deepEqual(geom, [
    ['a', 202, 200, 1, 202, 200, 1],
    ['b', 200, 198, 1, 200, 198, 1],
    ['c', 202, 185, 1, 202, 200, 1],
    ['d', 202, 170, 16, 202, 200, 1],
    ['e', 202, 190, 1, 202, 200, 1],
    ['f', 202, 200, 1, 202, 200, 1],
  ]);

  // Exact iframe geometry from scrollend-event-fires-to-iframe-window.html.
  await page.setContent('<!doctype html><body style="margin:0"><iframe id="frame" style="width:300px;height:300px"></iframe></body>');
  await page.evaluate(async () => {
    const frame = document.getElementById('frame');
    const loaded = new Promise(resolve => { frame.onload = resolve; });
    frame.srcdoc = `<!doctype html><style>
      body { margin: 0; }
      #spacer { height: 120vh; width: 120vw; border: solid 1px black; }
      #scroller { height: 200px; width: 200px; overflow: scroll; border: solid 1px red; }
      #inner-spacer { height: 400px; width: 400px; border: solid 1px black; }
    </style><body><div id="scroller" tabindex=0><div id="inner-spacer"></div></div><div id="spacer"></div></body>`;
    await loaded;
    const doc = frame.contentDocument, div = doc.getElementById('scroller');
    window.scrollEnds = [];
    window.addEventListener('scrollend', () => scrollEnds.push(['outer']));
    div.addEventListener('scrollend', () => scrollEnds.push(['div', div.scrollTop]));
    doc.addEventListener('scrollend', () => scrollEnds.push(['doc', doc.scrollingElement.scrollTop]));
    frame.contentWindow.addEventListener('scrollend', () => scrollEnds.push(['win', doc.scrollingElement.scrollTop]));
  });
  await frames(page);

  // WPT computes child coordinates but sends them in the top viewport.
  // With the iframe border, its click actually lands inside the content.
  const gutter = await page.evaluate(() => {
    const frame = document.getElementById('frame'), doc = frame.contentDocument;
    const div = doc.getElementById('scroller'), bounds = div.getBoundingClientRect();
    const width = div.offsetWidth - div.clientWidth;
    const x = bounds.right - width / 2, y = bounds.bottom - 20;
    const childX = x - frame.getBoundingClientRect().left - frame.clientLeft;
    const childY = y - frame.getBoundingClientRect().top - frame.clientTop;
    return [width, x, y, childX, childY, doc.elementFromPoint(childX, childY).id];
  });
  assert.deepEqual(gutter, [2, 201, 182, 199, 180, 'inner-spacer']);
  await page.mouse.click(gutter[1], gutter[2]);
  await frames(page);
  assert.deepEqual(await page.evaluate(() => [
    document.getElementById('frame').contentDocument.getElementById('scroller').scrollTop,
    window.scrollEnds,
  ]), [0, []]);

  // Touch drag inside the iframe scroller fires scrollend only on the scroller.
  const session = await context.newCDPSession(page);
  await session.send('Emulation.setTouchEmulationEnabled', {enabled:true, maxTouchPoints:1});
  try {
    for (const [type, y] of [['touchStart', 150], ['touchMove', 110], ['touchMove', 60], ['touchEnd']]) {
      await session.send('Input.dispatchTouchEvent', {type, touchPoints: y ? [{x: 100, y}] : []});
      await page.waitForTimeout(90);
    }
    await page.waitForFunction(() => window.scrollEnds.length > 0, null, {timeout: 3000});
    await frames(page);
    const touchRes = await page.evaluate(() => {
      const div = document.getElementById('frame').contentDocument.getElementById('scroller');
      return [div.scrollTop, window.scrollEnds.splice(0)];
    });
    console.log('#496 iframe touch', JSON.stringify(touchRes));
    assert.ok(touchRes[0] > 0);
    assert.deepEqual(touchRes[1], [['div', touchRes[0]]]);
  } finally {
    await session.send('Emulation.setTouchEmulationEnabled', {enabled:false});
    await session.detach();
  }

  // Reset scroller before mousewheel and keyboard checks.
  await page.evaluate(() => new Promise(resolve => {
    const div = document.getElementById('frame').contentDocument.getElementById('scroller');
    div.addEventListener('scrollend', () => { window.scrollEnds.splice(0); resolve(); }, {once: true});
    div.scrollTop = 0;
  }));
  await frames(page);

  // Mousewheel at center of frame (152, 152) scrolls child scroller only.
  await page.mouse.move(152, 152);
  await page.mouse.wheel(0, 40);
  await page.waitForFunction(() => window.scrollEnds.length > 0, null, {timeout: 3000});
  await frames(page);
  const wheelDiv = await page.evaluate(() => {
    const doc = document.getElementById('frame').contentDocument;
    return [doc.getElementById('scroller').scrollTop, doc.scrollingElement.scrollTop, window.scrollEnds.splice(0)];
  });
  console.log('#496 iframe wheel child', JSON.stringify(wheelDiv));
  assert.deepEqual(wheelDiv, [40, 0, [['div', 40]]]);

  // Programmatic focus on child scroller + ArrowDown scrolls child scroller only.
  await page.evaluate(() => {
    const div = document.getElementById('frame').contentDocument.getElementById('scroller');
    div.focus();
  });
  await page.keyboard.press('ArrowDown');
  await page.waitForFunction(() => window.scrollEnds.length > 0, null, {timeout: 3000});
  await frames(page);
  const keyDiv = await page.evaluate(() => {
    const doc = document.getElementById('frame').contentDocument;
    return [doc.getElementById('scroller').scrollTop, doc.scrollingElement.scrollTop, window.scrollEnds.splice(0)];
  });
  console.log('#496 iframe key child', JSON.stringify(keyDiv));
  assert.ok(keyDiv[0] > 40);
  assert.equal(keyDiv[1], 0);
  assert.deepEqual(keyDiv[2], [['div', keyDiv[0]]]);

  // Mousewheel outside child scroller (222, 20) scrolls iframe window and fires scrollend to iframe document/window only.
  await page.mouse.move(222, 20);
  await page.mouse.wheel(0, 30);
  await page.waitForFunction(() => window.scrollEnds.length >= 2, null, {timeout: 3000});
  await frames(page);
  const wheelWin = await page.evaluate(() => {
    const doc = document.getElementById('frame').contentDocument;
    return [doc.scrollingElement.scrollTop, window.scrollY, window.scrollEnds.splice(0)];
  });
  console.log('#496 iframe wheel window', JSON.stringify(wheelWin));
  assert.deepEqual(wheelWin, [30, 0, [['doc', 30], ['win', 30]]]);
}
