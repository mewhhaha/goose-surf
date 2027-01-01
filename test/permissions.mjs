// What a page is allowed and where it is, as a Playwright test sets them: permission states and
// their changes, positions and watches, notifications, and the <geolocation> element.
//   [KS_HOST=out/ks-serve] node test/permissions.mjs
//   CHROMIUM=/path/to/chromium node test/permissions.mjs    (checks the test itself)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const { chromium } = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const site = createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(q.url === '/' ? '<!doctype html><iframe src="/frame"></iframe><geolocation></geolocation>' : '<!doctype html>'); });
await new Promise(done => site.listen(0, '127.0.0.1', done));
const at = `http://127.0.0.1:${site.address().port}`, elsewhere = `http://localhost:${site.address().port}`;
let host, exited, browser;
if (process.env.CHROMIUM) browser = await chromium.launch({ executablePath:process.env.CHROMIUM });
else {
  const native = process.env.KS_HOST, dir = native && resolve(native, '..');
  host = spawn(native ? resolve(native) : process.execPath, [...(native ? ['--engine', join(dir, 'ks-engine'), '--assets', join(dir, 'assets')] : ['host/ks-serve.mjs']), '--port', '0'], { stdio:['ignore', 'pipe', 'inherit'] });
  exited = new Promise(done => host.once('exit', done));
  let output = '';
  browser = await chromium.connectOverCDP(await new Promise(done => host.stdout.on('data', data => {
    const match = /ws:\/\/\S+(?=\s)/.exec(output += data);
    if (match) done(match[0]);
  })));
}

const open = async options => {
  const context = await browser.newContext(options), page = await context.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(at);
  return [context, page];
};
const states = (page, ...names) => page.evaluate(names => Promise.all(names.map(name => navigator.permissions.query({ name }).then(s => s.state))), names);
const locate = (page, options) => page.evaluate(options => new Promise(done => navigator.geolocation.getCurrentPosition(
  p => done([p.coords.latitude, p.coords.longitude, p.coords.accuracy]), e => done([e.code, e.message]), options)), options);
const until = (page, name, expected) => page.waitForFunction(([name, expected]) => JSON.stringify(window[name]) === expected, [name, JSON.stringify(expected)])
  .catch(async () => assert.deepEqual(await page.evaluate(name => window[name], name), expected));
const here = { permissions:['geolocation'], geolocation:{ latitude:1, longitude:2 } };
// Chromium tells a watch that there is no position before each new one: only positions and refusals count here.
const watch = page => page.evaluate(() => {
  window.seen = [];
  return navigator.geolocation.watchPosition(p => seen.push(p.coords.latitude), e => { if (e.code !== 2) seen.push('error ' + e.code); });
});

try {
  { // Nothing set, then changes to what is granted.
    const [context, page] = await open();
    assert.deepEqual(await states(page, 'geolocation', 'notifications', 'camera', 'clipboard-read', 'clipboard-write', 'accelerometer', 'storage-access'),
      ['prompt', 'prompt', 'prompt', 'prompt', 'granted', 'granted', 'granted']);
    assert.deepEqual(await states(page.frames()[1], 'clipboard-write', 'storage-access'), ['granted', 'prompt'], 'a frame has access to its storage unasked');
    assert.equal(await page.evaluate(() => Notification.permission), 'default');
    await page.evaluate(async () => {
      window.heard = [];
      const geo = await navigator.permissions.query({ name:'geolocation' }), notes = await navigator.permissions.query({ name:'notifications' });
      geo.onchange = e => heard.push(['geolocation', geo.state, e.type, e.isTrusted, e.target === geo]);
      notes.addEventListener('change', () => heard.push(['notifications', notes.state, Notification.permission]), { once:true });
      window.quiet = await navigator.permissions.query({ name:'geolocation' });
    });
    await context.grantPermissions(['geolocation']);
    const heard = [['geolocation', 'granted', 'change', true, true], ['notifications', 'denied', 'denied']];
    await until(page, 'heard', heard);
    assert.deepEqual(await states(page, 'geolocation', 'camera', 'clipboard-write', 'storage-access'), ['granted', 'denied', 'denied', 'prompt']);
    await context.grantPermissions(['clipboard-read']);
    assert.deepEqual(await states(page, 'geolocation', 'clipboard-read', 'clipboard-write'), ['granted', 'granted', 'denied']);
    await context.clearPermissions();
    heard.push(['geolocation', 'prompt', 'change', true, true]);
    await until(page, 'heard', heard);
    assert.equal(await page.evaluate(() => quiet.state), 'prompt');
    assert.deepEqual(await locate(page), [1, 'User denied Geolocation']);
    await context.close();
  }
  { // A grant for one origin says nothing of others.
    const [context, page] = await open();
    await context.grantPermissions(['geolocation'], { origin:elsewhere });
    assert.deepEqual(await states(page, 'geolocation', 'notifications'), ['prompt', 'prompt']);
    await page.goto(elsewhere);
    assert.deepEqual(await states(page, 'geolocation', 'notifications'), ['granted', 'denied']);
    await context.close();
  }
  { // Positions, in the page, its frames and its workers.
    const [context, page] = await open(here);
    assert.deepEqual(await locate(page), [1, 2, 0]);
    assert.deepEqual(await locate(page.frames()[1]), [1, 2, 0]);
    assert.deepEqual(await page.evaluate(async () => {
      const frame = document.body.appendChild(document.createElement('iframe')).contentWindow;
      return [(await frame.navigator.permissions.query({ name:'geolocation' })).state, await new Promise(done => frame.navigator.geolocation.getCurrentPosition(p => done(p.coords.latitude), e => done(e.message)))];
    }), ['granted', 1]);
    assert.equal(await page.evaluate(() => new Promise(done => {
      new Worker(URL.createObjectURL(new Blob(['navigator.permissions.query({ name:"geolocation" }).then(s => postMessage(s.state))']))).onmessage = e => done(e.data);
    })), 'granted');
    assert.deepEqual(await locate(page, { timeout:0 }), [3, 'Timeout expired']);
    // An answer never comes before the call returns, and an error in one callback stops no other.
    assert.deepEqual(await page.evaluate(() => new Promise(done => {
      const order = [];
      addEventListener('error', e => { e.preventDefault(); order.push('error'); }, { once:true });
      navigator.geolocation.getCurrentPosition(() => { throw new Error('page'); });
      navigator.geolocation.getCurrentPosition(() => setTimeout(() => done(order), 50));
      order.push('returned');
    })), ['returned', 'error']);

    assert.equal(await watch(page), 1);
    await until(page, 'seen', [1]);
    await context.setGeolocation({ latitude:3, longitude:4, accuracy:7 });
    await until(page, 'seen', [1, 3]);
    // (Chromium keeps a new request waiting while a watch has the position already.)
    await page.evaluate(() => navigator.geolocation.clearWatch(1));
    assert.deepEqual(await locate(page), [3, 4, 7]);
    await context.setGeolocation({ latitude:5, longitude:6 });
    assert.deepEqual(await locate(page), [5, 6, 0]);
    assert.deepEqual(await page.evaluate(() => seen), [1, 3]);

    // A refusal ends a watch for good.
    assert.equal(await watch(page), 2);
    await until(page, 'seen', [5]);
    await context.clearPermissions();
    await until(page, 'seen', [5, 'error 1']);
    await context.grantPermissions(['geolocation']);
    await context.setGeolocation({ latitude:8, longitude:6 });
    assert.deepEqual(await locate(page), [8, 6, 0]);
    assert.deepEqual(await page.evaluate(() => seen), [5, 'error 1']);
    await context.close();
  }
  { // The position can't be found.
    const [context, page] = await open({ permissions:['geolocation'] });
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setGeolocationOverride', {});
    assert.deepEqual(await locate(page), [2, '']);
    await context.close();
  }
  { // All that a position can say.
    const [context, page] = await open({ permissions:['geolocation'] });
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setGeolocationOverride', { latitude:1, longitude:2, accuracy:3, altitude:4, altitudeAccuracy:5, heading:6, speed:7 });
    assert.deepEqual(await page.evaluate(() => new Promise(done => navigator.geolocation.getCurrentPosition(p => done([p.toJSON().coords, Math.abs(Date.now() - p.timestamp) < 5000])))),
      [{ latitude:1, longitude:2, accuracy:3, altitude:4, altitudeAccuracy:5, heading:6, speed:7 }, true]);
    await context.close();
  }
  { // Granted, but no position set: the request waits until its time runs out.
    const [context, page] = await open({ permissions:['geolocation'] });
    assert.deepEqual(await locate(page, { timeout:200 }), [3, 'Timeout expired']);
    await context.close();
  }
  { // Notifications.
    const [context, page] = await open({ permissions:['notifications'] });
    assert.deepEqual(await states(page, 'notifications', 'geolocation'), ['granted', 'denied']);
    assert.deepEqual(await locate(page), [1, 'User denied Geolocation']);
    assert.deepEqual(await page.evaluate(async () => {
      const note = new Notification('x'), next = type => new Promise(done => { note['on' + type] = e => done(e.type); });
      const got = [Notification.permission, await Notification.requestPermission(), await next('show')];
      note.close();
      return [...got, await next('close')];
    }), ['granted', 'granted', 'show', 'close']);
    await context.close();
    const [undecided, other] = await open();
    assert.deepEqual(await other.evaluate(async () => [Notification.permission, await Notification.requestPermission(), Notification.permission,
      await new Promise(done => { new Notification('x').onerror = e => done(e.type); })]), ['default', 'denied', 'denied', 'error']);
    await undecided.close();
  }
  // The <geolocation> element: what a click on it does.
  for (const [options, status, expected] of [
    [{}, 'prompt', ['promptaction', 'denied', null]],
    [{ permissions:['notifications'] }, 'denied', ['promptdismiss', 'denied', null]],
    [here, 'granted', ['location', 'granted', 1]],
  ]) {
    const [context, page] = await open(options);
    await page.waitForFunction(([status]) => { const g = document.querySelector('geolocation'); return g.isValid && g.permissionStatus === status; }, [status]);
    await page.waitForTimeout(process.env.CHROMIUM ? 700 : 0); // Chromium ignores clicks on an element that is new.
    await page.evaluate(() => {
      window.events = [];
      const g = document.querySelector('geolocation');
      for (const type of ['location', 'promptaction', 'promptdismiss']) g.addEventListener(type, () => events.push([type, g.permissionStatus, g.position && g.position.coords.latitude]));
    });
    await page.click('geolocation');
    await until(page, 'events', [expected]);
    assert.equal(await page.evaluate(() => document.querySelector('geolocation').initialPermissionStatus), 'prompt');
    await context.close();
  }
  await browser.close();
} finally {
  if (host && host.exitCode === null) { host.kill(); await exited; }
  site.close();
}
