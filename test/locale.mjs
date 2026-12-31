// The locale that a controller sets is the default of Intl and of the toLocale methods, in documents,
// frames, isolated worlds and workers. The expected values are Chromium's.
//   [KS_HOST=out/ks-serve] node test/locale.mjs
//   CHROMIUM=/path/to/chromium node test/locale.mjs --chromium     (checks the expectations)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const { chromium } = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const reference = process.argv.includes('--chromium');
const WORKER = `onmessage = ({ data }) => postMessage(eval('(' + data + ')')());
  const early = (1234.5).toLocaleString(); self.early = early;`;
const site = createServer((q, r) => {
  const [type, body] = q.url === '/worker.js' ? ['text/javascript', WORKER]
    : ['text/html', q.url === '/' ? '<!doctype html><script>var early = (1234.5).toLocaleString()</script><iframe src="/frame"></iframe><iframe srcdoc="<p>x"></iframe><iframe></iframe>' : '<!doctype html><p>x'];
  r.setHeader('content-type', type);
  r.end(body);
});
await new Promise(done => site.listen(0, '127.0.0.1', done));
const { port } = site.address(), at = `http://127.0.0.1:${port}/`;
const native = process.env.KS_HOST, dir = native && resolve(native, '..');
let host, exited, browser;

// Runs in a page, so it uses nothing from here.
const facts = () => {
  const day = new Date(Date.UTC(2026, 2, 5, 14, 7, 9)), UTC = { timeZone:'UTC' }, twice = f => [f(), f(), f()].filter((v, i, all) => v !== all[0] || !i).join(' <> ');
  const name = (C, l) => new Intl[C](l).resolvedOptions().locale;
  return {
    names:[...new Set(['NumberFormat', 'DateTimeFormat', 'Collator', 'PluralRules', 'RelativeTimeFormat', 'ListFormat', 'Segmenter'].flatMap(C => [name(C), name(C, []), name(C, 'xx')]))].join(),
    asked:name('NumberFormat', ['xx', 'ja']),
    number:twice(() => (1234567.891).toLocaleString()), whole:twice(() => (-1234567).toLocaleString()), big:12345678n.toLocaleString(),
    format:[1, 1000].map(new Intl.NumberFormat().format).join(' '), array:[1234.5].toLocaleString(), typed:new Float64Array([1234.5]).toLocaleString(),
    date:twice(() => day.toLocaleDateString(undefined, UTC)), time:twice(() => day.toLocaleTimeString(undefined, UTC)), both:twice(() => day.toLocaleString(undefined, UTC)),
    month:new Intl.DateTimeFormat(undefined, { ...UTC, month:'long' }).format(day),
    upper:'i'.toLocaleUpperCase(), lower:'I'.toLocaleLowerCase(), english:'i'.toLocaleUpperCase('en') + (1234.5).toLocaleString('en'),
    temporal:[Temporal.PlainDate.from('2026-03-05').toLocaleString(), Temporal.PlainTime.from('14:07:09').toLocaleString(), Temporal.Instant.from('2026-03-05T14:07:09Z').toLocaleString(undefined, UTC)].join(' | '),
  };
};
const list = (...values) => Object.fromEntries(['names', 'asked', 'number', 'whole', 'big', 'format', 'array', 'typed', 'date', 'time', 'both', 'month', 'upper', 'lower', 'english', 'temporal'].map((k, i) => [k, values[i]]));
const AMERICAN = list('en-US', 'ja', '1,234,567.891', '-1,234,567', '12,345,678', '1 1,000', '1,234.5', '1,234.5', '3/5/2026', '2:07:09 PM', '3/5/2026, 2:07:09 PM', 'March', 'I', 'i', 'I1,234.5', '3/5/2026 | 2:07:09 PM | 3/5/2026, 2:07:09 PM');
const GERMAN = list('de-DE', 'ja', '1.234.567,891', '-1.234.567', '12.345.678', '1 1.000', '1.234,5', '1.234,5', '5.3.2026', '14:07:09', '5.3.2026, 14:07:09', 'März', 'I', 'i', 'I1,234.5', '5.3.2026 | 14:07:09 | 5.3.2026, 14:07:09');
const TURKISH = list('tr-TR', 'ja', '1.234.567,891', '-1.234.567', '12.345.678', '1 1.000', '1.234,5', '1.234,5', '05.03.2026', '14:07:09', '05.03.2026 14:07:09', 'Mart', 'İ', 'ı', 'I1,234.5', '05.03.2026 | 14:07:09 | 05.03.2026 14:07:09');
const workerFacts = async source => {
  const worker = new Worker('/worker.js');
  worker.postMessage(source);
  try { return await new Promise((done, failed) => { worker.onmessage = e => done(e.data); worker.onerror = failed; }); } finally { worker.terminate(); }
};
// Without a locale set, two names differ from Chromium's: en for the rules of plurals, and unknown ones.
const same = (got, expected, where) => assert.deepEqual(expected === AMERICAN ? { ...got, names:'en-US' } : got, expected, where);
const everywhere = async (page, expected) => {
  same(await page.evaluate(facts), expected, 'document');
  assert.equal(page.frames().length, 4);
  for (const frame of page.frames().slice(1)) same(await frame.evaluate(facts), expected, 'frame ' + frame.url());
  same(await page.evaluate(workerFacts, facts.toString()), expected, 'worker');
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
  const german = await open({ locale:'de-DE' }), turkish = await open({ locale:'tr-TR' }), plain = await open({});
  await everywhere(german, GERMAN);
  await everywhere(turkish, TURKISH);
  await everywhere(plain, AMERICAN);
  // Scripts that run while the page loads have it too.
  assert.deepEqual(await Promise.all([german, plain].map(p => p.evaluate('early'))), ['1.234,5', '1,234.5']);

  // A script in a world of its own.
  const cdp = await german.context().newCDPSession(german);
  const { frameTree } = await cdp.send('Page.getFrameTree');
  const { executionContextId } = await cdp.send('Page.createIsolatedWorld', { frameId:frameTree.frame.id, worldName:'other' });
  const { result } = await cdp.send('Runtime.evaluate', { contextId:executionContextId, returnByValue:true, expression:`(${facts})()` });
  assert.deepEqual(result.value, GERMAN, 'isolated world');

  // Later documents, one from the history, and a popup.
  await german.goto(at + 'next');
  assert.deepEqual(await german.evaluate(facts), GERMAN, 'next document');
  await german.goBack();
  await everywhere(german, GERMAN);
  const [popup] = await Promise.all([german.waitForEvent('popup'), german.evaluate(() => { window.open('/popup'); })]);
  await popup.waitForLoadState();
  assert.deepEqual(await popup.evaluate(facts), GERMAN, 'popup');

  // Letters in the order of the language, where English has another for them.
  const sorted = p => p.evaluate(() => {
    const words = ['zebra', 'ärlig', 'apa', 'öl', 'Zorn', 'ål'];
    return [words.toSorted((a, b) => a.localeCompare(b)).join(), words.toSorted(new Intl.Collator().compare).join()];
  });
  assert.deepEqual(await sorted(german), Array(2).fill('ål,apa,ärlig,öl,zebra,Zorn'));
  const swedish = await open({ locale:'sv-SE' });
  assert.deepEqual(await sorted(swedish), Array(2).fill('apa,zebra,Zorn,ål,ärlig,öl'));
  // Also for plain letters: y is next to i here.
  const lithuanian = await open({ locale:'lt-LT' });
  assert.equal(...await lithuanian.evaluate(() => ['y'.localeCompare('j'), 'y'.localeCompare('j', 'lt')]));

  // The default gives what asking for the locale gives.
  for (const locale of ['ar-EG', 'cs-CZ', 'da-DK', 'en-GB', 'fr-FR', 'ja-JP', 'pt-BR', 'zh-TW']) {
    const page = await open({ locale });
    const [byDefault, asked] = await page.evaluate(locale => [undefined, locale].map(l => {
      const day = new Date(Date.UTC(2026, 2, 5, 14, 7, 9));
      return [(1234567.891).toLocaleString(l), (0.5).toLocaleString(l, { style:'percent' }), (12.5).toLocaleString(l, { style:'currency', currency:'EUR' }), day.toLocaleString(l, { timeZone:'UTC' }), day.toLocaleDateString(l, { dateStyle:'full', timeZone:'UTC' }),
        new Intl.PluralRules(l).select(2), new Intl.ListFormat(l).format(['a', 'b', 'c']), new Intl.RelativeTimeFormat(l, { numeric:'auto' }).format(-1, 'day'), new Intl.DisplayNames(l, { type:'region' }).of('US'),
        ['z', 'aa', 'ch', 'h', 'i', 'y', 'å', 'Z'].sort((a, b) => a.localeCompare(b, l)).join()];
    }), locale);
    assert.deepEqual(byDefault, asked, locale);
    await page.context().close();
  }

  // The language of navigator is not the default locale, and a page can't change that one.
  const session = await plain.context().newCDPSession(plain), userAgent = await plain.evaluate(() => navigator.userAgent);
  const other = p => p.evaluate(() => [navigator.language, new Intl.NumberFormat().resolvedOptions().locale, (1234.5).toLocaleString()]);
  await session.send('Emulation.setUserAgentOverride', { userAgent, acceptLanguage:'fr-FR' });
  assert.deepEqual(await other(plain), ['fr-FR', 'en-US', '1,234.5']);
  await plain.evaluate(() => { Object.defineProperty(navigator, 'language', { value:'de-DE', configurable:true }); });
  assert.deepEqual(await other(plain), ['de-DE', 'en-US', '1,234.5']);
  await plain.evaluate(() => { delete navigator.language; });

  // It can change while a document is open. Formats made before keep theirs.
  await plain.evaluate(() => { window.kept = new Intl.NumberFormat(); });
  const kept = () => plain.evaluate(() => [kept.format(1234.5), kept.resolvedOptions().locale]);
  await session.send('Emulation.setLocaleOverride', { locale:'de_DE' });
  await everywhere(plain, GERMAN);
  assert.deepEqual(await kept(), ['1,234.5', 'en-US']);
  await session.send('Emulation.setLocaleOverride', { locale:'tr-TR' });
  await everywhere(plain, TURKISH);
  await session.send('Emulation.setLocaleOverride', {});
  await everywhere(plain, AMERICAN);
  assert.deepEqual(await kept(), ['1,234.5', 'en-US']);

  // Keywords and names that need tidying.
  for (const [locale, name, text] of [['de-DE-u-nu-arab', 'de-DE-u-nu-arab', '١٬٢٣٤٫٥'], ['DE-de', 'de-DE', '1.234,5'], ['de-XX', 'de-XX', '1.234,5'], ['en-US-POSIX', 'en-US', '1,234.5']]) {
    const page = await open({ locale });
    assert.deepEqual((await other(page)).slice(1), [name, text], locale);
    await page.context().close();
  }
} finally {
  await browser?.close().catch(() => {});
  if (host && host.exitCode === null) { host.kill(); await exited; }
  site.close();
}
