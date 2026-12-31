// The time zone that a controller sets is that of Date, the default of Intl.DateTimeFormat and that of
// Temporal.Now, in documents, frames, isolated worlds and workers. The expected values are Chromium's.
//   [KS_HOST=out/ks-serve] node test/timezone.mjs
//   CHROMIUM=/path/to/chromium node test/timezone.mjs --chromium     (checks the expectations)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const { chromium } = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const reference = process.argv.includes('--chromium');
const WORKER = `onmessage = ({ data }) => postMessage(eval('(' + data + ')')());`;
const site = createServer((q, r) => {
  const [type, body] = q.url === '/worker.js' ? ['text/javascript', WORKER]
    : ['text/html', q.url === '/' ? '<!doctype html><script>var early = new Date(0).getHours()</script><iframe src="/frame"></iframe><iframe srcdoc="<p>x"></iframe><iframe></iframe>' : '<!doctype html><p>x'];
  r.setHeader('content-type', type);
  r.end(body);
});
await new Promise(done => site.listen(0, '127.0.0.1', done));
const { port } = site.address(), at = `http://127.0.0.1:${port}/`;
const native = process.env.KS_HOST, dir = native && resolve(native, '..');
let host, exited, browser;

// Runs in a page, so it uses nothing from here.
const facts = () => {
  const winter = new Date(Date.UTC(2026, 0, 5, 20, 7, 9)), summer = new Date(Date.UTC(2026, 6, 5, 20, 7, 9)), now = Temporal.Now.zonedDateTimeISO();
  const parts = d => [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getDay(), d.getHours(), d.getMinutes(), d.getTimezoneOffset()].join(' ');
  const moved = new Date(summer), utc = new Date(summer);
  moved.setHours(1, 2, 3, 4);
  utc.setUTCHours(1, 2, 3, 4);
  return [
    String(winter), String(summer), parts(winter), parts(summer), summer.getUTCHours() + ' ' + summer.toISOString(),
    new Date(2026, 6, 5, 12).toISOString(), moved.toISOString(), utc.toISOString(),
    ...['2026-07-05T12:00', '7/5/2026 12:00', '5 Jul 2026', '2026-07-05', '2026-07-05T12:00Z', 'Jul 5 2026 12:00 GMT+0300'].map(text => new Date(text).toISOString().slice(0, 16)),
    summer.toLocaleString(), summer.toLocaleDateString(), summer.toLocaleTimeString(), new Intl.DateTimeFormat('en', { dateStyle:'short', timeStyle:'short' }).format(winter),
    summer.toLocaleTimeString('en', { timeZone:'UTC' }), Temporal.Instant.from('2026-07-05T20:07:09Z').toLocaleString(),
    [Intl.DateTimeFormat().resolvedOptions().timeZone, Temporal.Now.timeZoneId(), now.timeZoneId, now.offsetNanoseconds / -6e10 === new Date().getTimezoneOffset()].join(),
  ].map(text => text.replaceAll('\u202f', ' '));
};
const UTC = [
  'Mon Jan 05 2026 20:07:09 GMT+0000 (Coordinated Universal Time)', 'Sun Jul 05 2026 20:07:09 GMT+0000 (Coordinated Universal Time)',
  '2026 1 5 1 20 7 0', '2026 7 5 0 20 7 0', '20 2026-07-05T20:07:09.000Z',
  '2026-07-05T12:00:00.000Z', '2026-07-05T01:02:03.004Z', '2026-07-05T01:02:03.004Z',
  '2026-07-05T12:00', '2026-07-05T12:00', '2026-07-05T00:00', '2026-07-05T00:00', '2026-07-05T12:00', '2026-07-05T09:00',
  '7/5/2026, 8:07:09 PM', '7/5/2026', '8:07:09 PM', '1/5/26, 8:07 PM', '8:07:09 PM', '7/5/2026, 8:07:09 PM', 'UTC,UTC,UTC,true',
];
const ZONES = {
  'Europe/Berlin':[
    'Mon Jan 05 2026 21:07:09 GMT+0100 (Central European Standard Time)', 'Sun Jul 05 2026 22:07:09 GMT+0200 (Central European Summer Time)',
    '2026 1 5 1 21 7 -60', '2026 7 5 0 22 7 -120', '20 2026-07-05T20:07:09.000Z',
    '2026-07-05T10:00:00.000Z', '2026-07-04T23:02:03.004Z', '2026-07-05T01:02:03.004Z',
    '2026-07-05T10:00', '2026-07-05T10:00', '2026-07-04T22:00', '2026-07-05T00:00', '2026-07-05T12:00', '2026-07-05T09:00',
    '7/5/2026, 10:07:09 PM', '7/5/2026', '10:07:09 PM', '1/5/26, 9:07 PM', '8:07:09 PM', '7/5/2026, 10:07:09 PM',
    'Europe/Berlin,Europe/Berlin,Europe/Berlin,true',
  ],
  'America/New_York':[
    'Mon Jan 05 2026 15:07:09 GMT-0500 (Eastern Standard Time)', 'Sun Jul 05 2026 16:07:09 GMT-0400 (Eastern Daylight Time)',
    '2026 1 5 1 15 7 300', '2026 7 5 0 16 7 240', '20 2026-07-05T20:07:09.000Z',
    '2026-07-05T16:00:00.000Z', '2026-07-05T05:02:03.004Z', '2026-07-05T01:02:03.004Z',
    '2026-07-05T16:00', '2026-07-05T16:00', '2026-07-05T04:00', '2026-07-05T00:00', '2026-07-05T12:00', '2026-07-05T09:00',
    '7/5/2026, 4:07:09 PM', '7/5/2026', '4:07:09 PM', '1/5/26, 3:07 PM', '8:07:09 PM', '7/5/2026, 4:07:09 PM',
    'America/New_York,America/New_York,America/New_York,true',
  ],
  'Asia/Kolkata':[
    'Tue Jan 06 2026 01:37:09 GMT+0530 (India Standard Time)', 'Mon Jul 06 2026 01:37:09 GMT+0530 (India Standard Time)',
    '2026 1 6 2 1 37 -330', '2026 7 6 1 1 37 -330', '20 2026-07-05T20:07:09.000Z',
    '2026-07-05T06:30:00.000Z', '2026-07-05T19:32:03.004Z', '2026-07-05T01:02:03.004Z',
    '2026-07-05T06:30', '2026-07-05T06:30', '2026-07-04T18:30', '2026-07-05T00:00', '2026-07-05T12:00', '2026-07-05T09:00',
    '7/6/2026, 1:37:09 AM', '7/6/2026', '1:37:09 AM', '1/6/26, 1:37 AM', '8:07:09 PM', '7/6/2026, 1:37:09 AM',
    'Asia/Calcutta,Asia/Calcutta,Asia/Calcutta,true',
  ],
  'Australia/Sydney':[
    'Tue Jan 06 2026 07:07:09 GMT+1100 (Australian Eastern Daylight Time)', 'Mon Jul 06 2026 06:07:09 GMT+1000 (Australian Eastern Standard Time)',
    '2026 1 6 2 7 7 -660', '2026 7 6 1 6 7 -600', '20 2026-07-05T20:07:09.000Z',
    '2026-07-05T02:00:00.000Z', '2026-07-05T15:02:03.004Z', '2026-07-05T01:02:03.004Z',
    '2026-07-05T02:00', '2026-07-05T02:00', '2026-07-04T14:00', '2026-07-05T00:00', '2026-07-05T12:00', '2026-07-05T09:00',
    '7/6/2026, 6:07:09 AM', '7/6/2026', '6:07:09 AM', '1/6/26, 7:07 AM', '8:07:09 PM', '7/6/2026, 6:07:09 AM',
    'Australia/Sydney,Australia/Sydney,Australia/Sydney,true',
  ],
};
// Clocks around the changes of 2026 and of years far away: what 24 hours of UTC show, and what times
// on the clock mean, with those that are skipped or come twice.
const changes = days => days.map(([y, m, d]) => {
  const clock = Array.from({ length:26 }, (_, h) => new Date(Date.UTC(y, m - 1, d, h, 30))), minutes = t => (t - Date.UTC(y, m - 1, d)) / 6e4;
  return clock.map(t => t.getHours()).join(' ') + ' | ' + Array.from({ length:8 }, (_, i) => minutes(+new Date(y, m - 1, d, 0, 30 + i * 30))).join(' ');
});
const DAYS = {
  'Europe/Berlin':[[2026, 3, 29], [2026, 10, 25], [1980, 4, 6], [2150, 3, 29]],
  'America/New_York':[[2026, 3, 8], [2026, 11, 1], [1974, 1, 6]],
  'Australia/Lord_Howe':[[2026, 4, 5], [2026, 10, 4]],
};
const CHANGES = {
  'Europe/Berlin':[
    '1 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 0 1 2 3 | -30 0 30 60 90 60 90 120',
    '2 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 0 1 2 | -90 -60 -30 0 30 120 150 180',
    '1 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 0 1 2 3 | -30 0 30 60 90 60 90 120',
    '1 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 0 1 2 3 | -30 0 30 60 90 60 90 120',
  ],
  'America/New_York':[
    '19 20 21 22 23 0 1 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 | 330 360 390 420 450 420 450 480',
    '20 21 22 23 0 1 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 | 270 300 330 420 450 480 510 540',
    '19 20 21 22 23 0 1 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 | 330 360 390 420 450 420 450 480',
  ],
  'Australia/Lord_Howe':[
    '11 12 13 14 15 16 17 18 19 20 21 22 23 0 1 2 3 4 5 6 7 8 9 10 11 12 | -630 -600 -570 -510 -480 -450 -420 -390',
    '11 12 13 14 15 16 17 18 19 20 21 22 23 0 1 2 3 4 5 6 7 8 9 10 11 12 | -600 -570 -540 -510 -510 -480 -450 -420',
  ],
};
const workerFacts = async source => {
  const worker = new Worker('/worker.js');
  worker.postMessage(source);
  try { return await new Promise((done, failed) => { worker.onmessage = e => done(e.data); worker.onerror = failed; }); } finally { worker.terminate(); }
};
const everywhere = async (page, expected) => {
  assert.deepEqual(await page.evaluate(facts), expected, 'document');
  assert.equal(page.frames().length, 4);
  for (const frame of page.frames().slice(1)) assert.deepEqual(await frame.evaluate(facts), expected, 'frame ' + frame.url());
  assert.deepEqual(await page.evaluate(workerFacts, facts.toString()), expected, 'worker');
};

try {
  if (reference) browser = await chromium.launch({ executablePath:process.env.CHROMIUM });
  else {
    host = spawn(native ? resolve(native) : process.execPath, [...(native ? ['--engine', join(dir, 'ks-engine'), '--assets', join(dir, 'assets')] : ['host/ks-serve.mjs']), '--port', '0'], { stdio:['ignore', 'pipe', 'inherit'] });
    exited = new Promise(done => host.once('exit', done));
    let output = '';
    browser = await chromium.connectOverCDP(await new Promise(done => host.stdout.on('data', data => {
      const match = /ws:\/\/\S+(?=\s)/.exec(output += data);
      if (match) done(match[0]);
    })));
  }
  const open = async options => { const page = await (await browser.newContext(options)).newPage(); await page.goto(at); return page; };
  const pages = {};
  for (const timezoneId in ZONES) await everywhere(pages[timezoneId] = await open({ timezoneId }), ZONES[timezoneId]);
  const plain = await open({}), session = await plain.context().newCDPSession(plain), berlin = pages['Europe/Berlin'], BERLIN = ZONES['Europe/Berlin'];
  // Without a zone, Chromium has that of the machine, which can be another than UTC.
  const unset = reference ? 'UTC' : '';
  if (reference) await session.send('Emulation.setTimezoneOverride', { timezoneId:unset });
  await everywhere(plain, UTC);
  // Scripts that run while the page loads have it too.
  assert.deepEqual(await Promise.all([berlin, pages['America/New_York']].map(p => p.evaluate('early'))), [1, 19]);

  for (const [timezoneId, days] of Object.entries(DAYS)) {
    const page = await open({ timezoneId });
    assert.deepEqual(await page.evaluate(changes, days), CHANGES[timezoneId], timezoneId);
    await page.context().close();
  }

  // A getter that has been compiled follows the zone too.
  const hot = p => p.evaluate(() => { const d = new Date(Date.UTC(2026, 6, 5, 23)); let local = 0, utc = 0; for (let i = 0; i < 50000; i++) { local += d.getHours(); utc += d.getUTCHours(); } return [local / 50000, utc / 50000]; });
  assert.deepEqual(await Promise.all([hot(berlin), hot(plain)]), [[1, 23], [23, 23]]);

  // A script in a world of its own.
  const cdp = await berlin.context().newCDPSession(berlin);
  const { frameTree } = await cdp.send('Page.getFrameTree');
  const { executionContextId } = await cdp.send('Page.createIsolatedWorld', { frameId:frameTree.frame.id, worldName:'other' });
  const { result } = await cdp.send('Runtime.evaluate', { contextId:executionContextId, returnByValue:true, expression:`(${facts})()` });
  assert.deepEqual(result.value, BERLIN, 'isolated world');

  // Later documents, one from the history, and a popup.
  await berlin.goto(at + 'next');
  assert.deepEqual(await berlin.evaluate(facts), BERLIN, 'next document');
  await berlin.goBack();
  await everywhere(berlin, BERLIN);
  for (const url of ['/popup', 'about:blank']) {
    const [popup] = await Promise.all([berlin.waitForEvent('popup'), berlin.evaluate(url => { window.open(url); }, url)]);
    await popup.waitForLoadState();
    assert.deepEqual(await popup.evaluate(facts), BERLIN, 'popup ' + url);
    assert.deepEqual(await berlin.evaluate(facts), BERLIN, 'opener of ' + url);
    await popup.close();
    assert.deepEqual(await berlin.evaluate(facts), BERLIN, 'opener after ' + url);
  }

  // It can change while a document is open. Formats made before keep their zone.
  await plain.evaluate(() => { window.format = new Intl.DateTimeFormat('en', { hour:'numeric', hourCycle:'h23' }); });
  for (const [timezoneId, expected] of [['America/New_York', ZONES['America/New_York']], ['Asia/Kolkata', ZONES['Asia/Kolkata']], [unset, UTC]]) {
    await session.send('Emulation.setTimezoneOverride', { timezoneId });
    await everywhere(plain, expected);
    assert.equal(await plain.evaluate(() => format.format(0)), '00');
  }
  // The other contexts never noticed.
  await everywhere(pages['Australia/Sydney'], ZONES['Australia/Sydney']);
} finally {
  await browser?.close().catch(() => {});
  if (host && host.exitCode === null) { host.kill(); await exited; }
  site.close();
}
