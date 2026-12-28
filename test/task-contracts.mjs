// Page tests about tasks: the scheduler and its priorities, idle callbacks,
// the Tab key between sites, and the encoding of pages that don't name one.
import assert from 'node:assert/strict';

export const taskPriorities = async ({ page }) => {
  assert.deepEqual(await page.evaluate(async () => {
    const out = [], log = [], say = x => () => { log.push(x); }, done = async (...tasks) => { await Promise.all(tasks); out.push(log.splice(0).join(' ')); };
    const post = (x, priority) => scheduler.postTask(typeof x === 'function' ? x : say(x), { priority });
    await done(post('b', 'background'), post('v'), post('u', 'user-blocking'), post('b2', 'background'), post('v2'));
    // What goes on after a yield comes before what is new.
    for (const priority of ['user-blocking', 'user-visible', 'background']) {
      const steps = async () => { for (let i = 0; i < 3; i++) { log.push(i); await scheduler.yield(); } };
      await done(post(steps, priority), post('u', 'user-blocking'), post('v'), post('b', 'background'));
    }
    // A change of priority moves what waits, in the order it was posted.
    const c = new TaskController({ priority: 'background' }), { signal } = c;
    const tasks = [post('u', 'user-blocking'), scheduler.postTask(say('c1'), { signal }), post('v1'), scheduler.postTask(say('c2'), { signal }), post('v2')];
    const heard = [];
    signal.onprioritychange = e => heard.push(e instanceof TaskPriorityChangeEvent, e.previousPriority, signal.priority);
    const follows = TaskSignal.any([], { priority: signal });
    follows.onprioritychange = () => heard.push('any ' + follows.priority);
    c.setPriority('user-visible');
    await done(...tasks);
    return [...out, heard.join(' ')];
  }), ['u v v2 b b2', '0 1 2 u v b', 'u 0 1 2 v b', 'u v 0 1 2 b', 'u c1 v1 c2 v2', 'true background user-visible any user-visible']);
};

// What a task awaits goes on with its priority and its signal, and timers don't.
export const taskStates = async ({ page }) => {
  assert.deepEqual(await page.evaluate(async () => {
    const out = {}, order = async (wait, priority = 'background') => {
      const log = [];
      await scheduler.postTask(async () => {
        await wait();
        const other = scheduler.postTask(() => { log.push('task'); });
        await scheduler.yield();
        log.push('yield');
        await other;
      }, { priority });
      return log.join(' ');
    };
    out.settled = await order(() => Promise.resolve());
    out.timer = await order(() => new Promise(done => setTimeout(done)));
    out.thenable = await order(() => ({ then(done) { done(); } }));
    out.microtask = await order(() => new Promise(done => queueMicrotask(() => done())));
    out.fetch = await order(() => fetch('data:,x'));
    out.visible = await order(() => null, 'user-visible');
    out.inTimer = await new Promise(done => scheduler.postTask(() => { setTimeout(async () => done(await order(() => 0, 'user-visible'))); }, { priority: 'background' }));
    const c = new TaskController(), why = async p => { try { return await p; } catch (e) { return e.name || e; } };
    out.aborted = await why(scheduler.postTask(async () => { await null; c.abort('stop'); await scheduler.yield(); }, { signal: c.signal }));
    out.during = await why(scheduler.postTask(() => { d.abort('now'); return 1; }, { signal: (window.d = new AbortController()).signal }));
    out.after = await why(scheduler.postTask(() => 1, { signal: AbortSignal.abort('late') }));
    const wrong = [];
    for (const o of [[], [() => 0, { priority: 'x' }], [() => 0, { delay: -1 }], [() => 0, { signal: {} }], [() => 0, 5]]) wrong.push(await why(scheduler.postTask(...o)));
    out.wrong = wrong.join(' ');
    const again = new TaskController();
    again.signal.onprioritychange = () => { try { again.setPriority('background'); } catch (e) { out.again = e.name; } };
    again.setPriority('user-blocking');
    return out;
  }), {
    settled: 'task yield', timer: 'task yield', thenable: 'task yield', microtask: 'task yield', fetch: 'task yield', visible: 'yield task', inTimer: 'yield task',
    aborted: 'stop', during: 'now', after: 'late', wrong: 'TypeError TypeError TypeError TypeError TypeError', again: 'NotAllowedError',
  });
};

export const taskFrames = async ({ page }) => {
  await page.setContent('<iframe id=f srcdoc="<p>x"></iframe>');
  assert.deepEqual(await page.evaluate(async () => {
    const inner = f.contentWindow, log = [], say = x => () => { log.push(x); };
    await Promise.all([scheduler.postTask(say('outer')), inner.scheduler.postTask(say('inner')), inner.scheduler.postTask(say('first'), { priority: 'user-blocking' })]);
    // A state belongs to one window's scheduler.
    const low = { priority: 'background' };
    await Promise.all([scheduler.postTask(async () => { await inner.scheduler.yield(); log.push('goes on'); }, low), scheduler.postTask(async () => { await scheduler.yield(); log.push('waits'); }, low), scheduler.postTask(say('low'), low)]);
    const kept = inner.scheduler, { DOMException: Err } = inner;
    kept.postTask(say('never')); kept.yield().then(say('never'));
    f.remove();
    const why = await kept.yield().catch(e => (e instanceof Err) + ' ' + e.name);
    await new Promise(done => setTimeout(done, 20));
    return [log.join(', '), why];
  }), ['first, outer, inner, goes on, waits, low', 'true NotSupportedError']);
};

export const idlePeriods = async ({ page }) => {
  assert.deepEqual(await page.evaluate(async () => {
    const idle = (options, f = d => [d.didTimeout, d.timeRemaining()]) => new Promise(done => requestIdleCallback(d => done(f(d)), options));
    const out = {}, busy = ms => { const from = performance.now(); while (performance.now() - from < ms); };
    const [timedOut, left] = await idle();
    out.idle = !timedOut && left > 0 && left <= 50;
    // Others that wait take nothing from it.
    const two = idle(undefined, d => { requestIdleCallback(() => {}); return d.timeRemaining() > 20; });
    idle();
    out.shared = await two;
    // A timer that is due soon ends it early.
    out.timer = await idle(undefined, d => { const before = d.timeRemaining(); setTimeout(() => {}, 10); const after = d.timeRemaining(); return after <= 10 && after <= before; });
    // Nothing is idle while timers follow each other, but a timeout comes anyway.
    let rounds = 0, inLoop = null;
    const loop = () => { busy(40); if (++rounds < 8) setTimeout(loop); };
    setTimeout(loop);
    await new Promise(done => setTimeout(done));
    const waited = idle().then(() => rounds), forced = idle({ timeout: 100 }).then(([late, left]) => `${late} ${left} ${rounds < 8}`);
    out.forced = await forced;
    out.waited = await waited;
    const id = requestIdleCallback(() => { out.cancelled = true; });
    cancelIdleCallback(id);
    await idle();
    return out;
  }), { idle: true, timer: true, shared: true, forced: 'true 0 true', waited: 8 });
};

// The Tab key goes into frames of other sites and out of them again.
export const tabBetweenSites = async ({ page }, base) => {
  const other = new URL(base);
  other.hostname = other.hostname === 'localhost' ? '127.0.0.1' : 'localhost';
  await page.route('**/tab-inside', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><input id=i1><input id=i2><script>for (const t of ["focus", "blur"]) addEventListener(t, e => { if (e.target.id) parent.postMessage(t + " " + e.target.id, "*"); }, true);</script>' }));
  await page.route('**/tab-outside', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><input id=a><iframe id=f src="${new URL('/tab-inside', other)}"></iframe><input id=b>` }));
  await page.goto(new URL('/tab-outside', base).href);
  await page.evaluate(() => { window.log = []; addEventListener('message', e => log.push(e.data)); });
  const at = [];
  for (const key of ['Tab', 'Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab']) {
    await page.keyboard.press(key);
    at.push(await page.evaluate(() => document.activeElement.id));
  }
  assert.deepEqual(at, ['a', 'f', 'f', 'b', 'f', 'f', 'a']);
  await page.waitForFunction(() => log.length >= 8);
  assert.deepEqual(await page.evaluate(() => log), ['focus i1', 'blur i1', 'focus i2', 'blur i2', 'focus i2', 'blur i2', 'focus i1', 'blur i1']);
};

// Bytes of old pages that name no encoding, and what they are taken for.
export const guessedEncodings = async ({ page }, base) => {
  const PAGES = [
    ['cff0e8e2e5f22c20ece8f02120d1e5e3eee4edff20f5eef0eef8e0ff20efeee3eee4e02e', 'windows-1251', 'Привет, мир! Сегодня хорошая погода.'],
    ['bbb6d3adb7c3cecaced2c3c7b5c4cdf8d5be', 'GBK', '欢迎访问我们的网站'],
    ['82e682a482b182bb8e8482cc837a815b83808379815b835782d6', 'Shift_JIS', 'ようこそ私のホームページへ'],
    ['5a61bff3b3e62067ea9c6cb9206a619ff1', 'windows-1250', 'Zażółć gęślą jaźń'],
    ['c761207661207472e873206269656e2c206dea6d652063686f7365', 'windows-1252', 'Ça va très bien, même chose'],
    ['3230b043', 'windows-1252', '20°C'],
    ['d0bfd180d0b8d0b2d0b5d182', 'windows-1252', null],
  ];
  let bytes;
  await page.route('**/old-page', route => route.fulfill({ contentType: 'text/html', body: bytes }));
  for (const [hex, name, text] of PAGES) {
    bytes = Buffer.concat([Buffer.from('<!doctype html><title>t</title><p>'), Buffer.from(hex, 'hex'), Buffer.from('</p>')]);
    await page.goto(new URL('/old-page', base).href);
    const [set, read] = await page.evaluate(() => [document.characterSet, document.querySelector('p').textContent]);
    assert.equal(set, name, hex);
    if (text) assert.equal(read, text);
  }
};
