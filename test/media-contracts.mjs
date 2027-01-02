// Sounds, their controls, text tracks and what pages say about what they play.
// Real movies are in video-playback.mjs, which needs files from elsewhere.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { colors } from '../tools/reference-png.mjs';

// A silent sound of so many seconds, as an address.
const sound = seconds => {
  const rate = 8000, size = Math.round(rate * seconds), b = Buffer.alloc(44 + size, 128);
  b.write('RIFF', 0); b.writeUInt32LE(36 + size, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate, 28);
  b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write('data', 36); b.writeUInt32LE(size, 40);
  return 'data:audio/wav;base64,' + b.toString('base64');
};
const captions = text => 'data:text/vtt,' + encodeURIComponent('WEBVTT\n\n' + text);

export const soundEvents = async ({ page }) => {
  await page.setContent('<!doctype html><body>');
  assert.deepEqual(await page.evaluate(async src => {
    const a = new Audio(), seen = [], out = {};
    const once = name => new Promise(r => a.addEventListener(name, r, { once: true }));
    for (const e of ['loadstart', 'durationchange', 'loadedmetadata', 'loadeddata', 'canplay', 'canplaythrough', 'play', 'playing', 'seeking', 'seeked', 'pause', 'ended', 'emptied'])
      a.addEventListener(e, () => seen.push(e));
    out.before = [a.paused, a.networkState, a.readyState, String(a.duration), a.buffered.length];
    a.muted = true;
    a.src = src;
    await once('canplaythrough');
    out.loaded = [seen.splice(0).join(' '), a.duration, a.readyState, a.seekable.length, a.seekable.end(0), a.currentSrc === src];
    const playing = a.play();
    out.started = a.paused;
    await playing;
    a.pause();
    await once('pause');
    out.played = [seen.splice(0).join(' '), a.paused, a.currentTime < 0.3];
    // The last place asked for wins, and none lies outside the sound.
    a.currentTime = 0.2; a.currentTime = 9;
    await once('seeked');
    out.sought = [seen.splice(0).join(' '), a.currentTime, a.ended];
    a.currentTime = 0.4;
    await once('seeked');
    seen.length = 0;
    a.play();
    await once('ended');
    // Chromium says once more that it can play after going back from the end.
    out.ended = [seen.splice(0).filter(e => !e.startsWith('canplay')).join(' '), a.paused, a.ended, a.currentTime];
    a.load();
    const cut = a.play().catch(e => e.name);
    a.src = '';
    out.cut = [await cut];
    a.src = 'data:audio/wav,nothing';
    out.broken = [await a.play().catch(e => e.name), a.error.code, a.networkState];
    return out;
  }, sound(0.6)), {
    before: [true, 0, 0, 'NaN', 0],
    loaded: ['loadstart durationchange loadedmetadata loadeddata canplay canplaythrough', 0.6, 4, 1, 0.6, true],
    started: false,
    played: ['play playing pause', true, true],
    sought: ['seeking seeking seeked', 0.6, true],
    ended: ['play playing pause ended', true, true, 0.6],
    cut: ['AbortError'],
    broken: ['NotSupportedError', 4, 3],
  });
};

// A part of the address says where to start and stop.
export const soundFragments = async ({ page }) => {
  await page.setContent('<!doctype html><body>');
  assert.deepEqual(await page.evaluate(async src => {
    const start = async part => {
      const a = new Audio(src + part);
      await new Promise(r => { a.onloadeddata = r; a.load(); });
      return a.currentTime;
    };
    const out = [];
    for (const part of ['', '#t=1', '#t=1,2', '#t=%6Ept:1.5', '#t=00:00:01.25', '#u=2&t=1', '#t=1&t=2', '#t=2,1', '#t=x', '#t=9']) out.push(await start(part));
    const a = new Audio(src + '#t=0.2,0.5');
    a.muted = true;
    a.play();
    await new Promise(r => a.onpause = r);
    out.push(a.currentTime >= 0.5 && a.currentTime < 1.5, a.ended);
    return out;
  }, sound(3)), [0, 1, 1, 1.5, 1.25, 1, 2, 0, 0, 3, true, false]);
};

// Each source in turn, also when a parser made them.
export const soundSources = async ({ page }) => {
  await page.setContent(`<!doctype html><audio preload=auto><source src="data:audio/wav,bad" type="audio/wav"><source src="data:," type="audio/x-none"><source src="${sound(0.5)}" type="audio/wav"></audio>`);
  assert.deepEqual(await page.evaluate(async src => {
    const a = document.querySelector('audio'), all = [...a.children];
    if (a.readyState < 1) await new Promise(r => a.onloadedmetadata = r);
    const out = [a.duration, a.currentSrc === all[2].src, a.error, a.networkState > 0];
    // Without a source that works it waits for another one.
    const b = document.createElement('audio'), seen = [];
    const s = b.appendChild(document.createElement('source'));
    s.src = 'data:audio/wav,bad';
    await new Promise(r => s.onerror = r);
    await new Promise(r => setTimeout(r));
    out.push(b.networkState, b.error);
    const t = document.createElement('source');
    t.src = src;
    b.append(t);
    await new Promise(r => b.onloadedmetadata = r);
    out.push(b.duration);
    return out;
  }, sound(0.25)), [0.5, true, null, true, 3, null, 0.25]);
};

export const cueContents = async ({ page }) => {
  await page.setContent('<!doctype html><body>');
  assert.deepEqual(await page.evaluate(async src => {
    const v = document.createElement('video'), t = document.createElement('track');
    v.append(t); document.body.append(v);
    t.track.mode = 'hidden';
    const loaded = new Promise(r => t.onload = r);
    t.src = src;
    await loaded;
    const html = c => { const d = document.createElement('div'); d.append(c.getCueAsHTML()); return d.innerHTML; };
    return [...t.track.cues].map(c => [c.id, c.startTime, c.endTime, c.vertical, c.snapToLines, c.line, c.lineAlign, c.position, c.positionAlign, c.size, c.align, c.region?.id ?? null, html(c)]);
  }, captions(`REGION
id:low lines:2 width:40%

STYLE
::cue { color: red }

NOTE left out

one
00:00.000 --> 00:01.500 line:10%,end position:20%,line-left size:50% align:start
<b.loud.very>Hi</b> <v Ann Lee>there</v> &amp; <i>so &lt;on</i>

00:02.000 --> 1:00:03.000 vertical:rl line:-2 region:low
<ruby>a<rt>b</ruby><lang sv>hej</lang><00:02.500>later<u>

00:05.000 --> 00:04.000
backwards

bad --> 00:09.000
no time

00:06.000 --> 00:07.000 region:low size:120% align:sideways
`)), [
    ['one', 0, 1.5, '', false, 10, 'end', 20, 'line-left', 50, 'start', null, '<b class="loud very">Hi</b> <span title="Ann Lee">there</span> &amp; <i>so &lt;on</i>'],
    ['', 2, 3603, 'rl', true, -2, 'start', 'auto', 'auto', 100, 'center', null, '<ruby>a<rt>b</rt></ruby><span lang="sv">hej</span><?timestamp 00:00:02.500?>later<u></u>'],
    ['', 5, 4, '', true, 'auto', 'start', 'auto', 'auto', 100, 'center', null, 'backwards'],
    ['', 6, 7, '', true, 'auto', 'start', 'auto', 'auto', 100, 'center', 'low', ''],
  ]);
};

// Cues come and go with the sound, in the order of their times.
export const cueMoments = async ({ page }) => {
  await page.setContent('<!doctype html><body>');
  assert.deepEqual(await page.evaluate(async src => {
    const a = new Audio(src), t = a.addTextTrack('metadata'), seen = [];
    a.muted = true;
    t.mode = 'hidden';
    const cue = (id, from, to) => {
      const c = new VTTCue(from, to, id);
      c.id = id;
      c.onenter = () => seen.push('+' + id);
      c.onexit = () => seen.push('-' + id);
      t.addCue(c);
      return c;
    };
    cue('late', 0.3, 0.5); cue('first', 0, 0.2); cue('long', 0, 0.6); cue('missed', 0.21, 0.22);
    t.oncuechange = () => seen.push([...t.activeCues].map(c => c.id).join());
    const order = [...t.cues].map(c => c.id).join();
    a.play();
    await new Promise(r => a.onended = r);
    const all = seen.filter(x => /[+-]/.test(x));
    // A stop at the end of a cue.
    const stop = cue('stop', 0.1, 0.3);
    stop.pauseOnExit = true;
    a.currentTime = 0;
    a.play();
    await new Promise(r => a.onpause = r);
    const stopped = a.currentTime >= 0.3 && a.currentTime < 0.7;
    t.removeCue(stop);
    let twice; try { t.removeCue(stop); } catch (e) { twice = e.name; }
    t.mode = 'disabled';
    return [order, all.join(' '), stopped, twice, t.cues];
  }, sound(0.8)), ['long,first,missed,late', '+long +first -first +missed -missed +late -late -long', true, 'NotFoundError', null]);
};

// The box and the look of a player, which it only has with controls.
export const soundControls = async ({ page }) => {
  await page.setViewportSize({ width: 340, height: 100 });
  await page.setContent(`<!doctype html><body style="margin:0;background:white"><audio src="${sound(65)}"></audio>`);
  await page.evaluate(() => { const a = document.querySelector('audio'); return a.readyState ? 0 : new Promise(r => a.onloadedmetadata = r); });
  const look = async () => {
    const shot = colors(await page.screenshot(), 340, 100), at = (x, y) => shot.subarray((y * 340 + x) * 3, (y * 340 + x) * 3 + 3);
    let dark = 0;
    for (let y = 0; y < 100; y++) for (let x = 0; x < 340; x++) if (at(x, y)[0] < 128) dark++;
    return { middle: at(150, 5)[0], dark, box: await page.evaluate(() => { const r = document.querySelector('audio').getBoundingClientRect(); return [r.width, r.height]; }) };
  };
  const without = await look();
  assert.deepEqual(without, { middle: 255, dark: 0, box: [0, 0] });
  await page.evaluate(() => { document.querySelector('audio').controls = true; });
  const shown = await look();
  assert.deepEqual(shown.box, [300, 54]);
  assert(shown.middle < 250 && shown.dark > 100, 'the player is drawn');
  // Its button changes while it plays.
  await page.evaluate(() => { const a = document.querySelector('audio'); a.muted = true; return a.play(); });
  assert.notDeepEqual(await look(), shown);
  await page.evaluate(() => { const a = document.querySelector('audio'); a.pause(); a.controls = false; });
  assert.deepEqual(await look(), without);
};

// Far away, a lazy sound waits, and the page's load event doesn't wait for it.
export const lazySounds = async ({ page }) => {
  await page.setContent(`<!doctype html><div style="height:6000px"></div><audio controls loading=lazy src="${sound(0.5)}"></audio>`);
  assert.deepEqual(await page.evaluate(async () => {
    const a = document.querySelector('audio');
    const wait = ms => new Promise(r => setTimeout(r, ms));
    await wait(200);
    const before = [document.readyState, a.readyState, a.loading];
    const loaded = new Promise(r => a.onloadedmetadata = () => r(a.duration));
    a.scrollIntoView();
    return [...before, await loaded];
  }), ['complete', 0, 'lazy', 0.5]);
};

export const mediaDescriptions = async ({ page }, base) => {
  await page.goto(base + '/two');
  assert.deepEqual(await page.evaluate(() => {
    const why = f => { try { f(); return 'fine'; } catch (e) { return e.name; } };
    const s = navigator.mediaSession, m = new MediaMetadata({ title: 1, artwork: [{ src: 'a.png', other: 2 }], chapterInfo: [{ title: 'One', startTime: 3 }] });
    s.metadata = m;
    m.artist = 'Ann';
    return [
      s.metadata === m, m.title, m.artist, m.album, m.artwork[0].src === new URL('a.png', location).href, Object.keys(m.artwork[0]).sort().join(), Object.isFrozen(m.artwork) && Object.isFrozen(m.artwork[0]),
      m.chapterInfo[0].title, m.chapterInfo[0].startTime, m.chapterInfo[0].artwork.length,
      why(() => { s.metadata = {}; }), why(() => { m.artwork = [{}]; }), why(() => new MediaMetadata({ artwork: [{ src: 'http://[' }] })), why(() => new ChapterInformation()),
      why(() => s.setActionHandler('dance', null)), why(() => s.setActionHandler('play', () => {})),
      why(() => s.setPositionState({ duration: 10, position: 11 })), why(() => s.setPositionState({ duration: 10, position: 5 })),
      why(() => { s.metadata = null; }), s.metadata,
    ];
  }), [true, '1', 'Ann', '', true, 'sizes,src,type', true, 'One', 3, 0, 'TypeError', 'TypeError', 'TypeError', 'TypeError', 'TypeError', 'fine', 'TypeError', 'fine', 'fine', null]);
};

// Credentials and names of origins that go with captions from another one.
export const captionOrigins = async ({ page }, base) => {
  const seen = [], here = new URL(base).origin;
  const other = createServer((q, r) => {
    const u = new URL(q.url, 'http://x');
    if (u.pathname === '/cookie') { r.writeHead(200, { 'Set-Cookie': 'far=yes; Path=/', 'Content-Type': 'text/html' }); r.end(); return; }
    seen.push(`${q.headers.origin === here ? 'here' : q.headers.origin ?? '-'}/${/far=yes/.test(q.headers.cookie ?? '') ? 'cookie' : '-'}`);
    const head = { 'Content-Type': 'text/vtt' };
    if (u.searchParams.has('open')) { head['Access-Control-Allow-Origin'] = q.headers.origin ?? '*'; head['Access-Control-Allow-Credentials'] = 'true'; }
    r.writeHead(200, head);
    r.end('WEBVTT\n\n00:00.000 --> 00:09.000\nTest');
  });
  await new Promise(r => other.listen(0, '127.0.0.1', r));
  const far = `http://127.0.0.1:${other.address().port}`;
  try {
    await page.goto(far + '/cookie');
    await page.goto(base + '/two');
    const load = (mode, path) => page.evaluate(([mode, src]) => new Promise(r => {
      const v = document.createElement('video'), t = document.createElement('track');
      if (mode) v.crossOrigin = mode;
      v.append(t); document.body.append(v);
      t.track.mode = 'hidden';
      t.onload = t.onerror = e => r(e.type + t.track.cues.length);
      t.src = src;
    }), [mode, far + path]);
    const out = [];
    for (const mode of [null, 'anonymous', 'use-credentials']) for (const path of ['/t', '/t?open']) { seen.length = 0; out.push([await load(mode, path), ...seen]); }
    assert.deepEqual(out, [['error0'], ['error0'], ['error0', 'here/-'], ['load1', 'here/-'], ['error0', 'here/cookie'], ['load1', 'here/cookie']]);
  } finally { other.closeAllConnections(); other.close(); }
};

// What selectors see changes at once with what scripts see.
export const mediaStates = async ({ page }) => {
  await page.setContent('<!doctype html><style>p{color:red}p:has(:playing){color:green}</style><p><audio muted></audio></p><div></div>');
  assert.deepEqual(await page.evaluate(async src => {
    const a = document.querySelector('audio'), p = document.querySelector('p');
    const states = () => ['playing', 'paused', 'seeking', 'muted'].filter(s => a.matches(':' + s)).join(' ') + ' ' + getComputedStyle(p).color.replace('rgb(255, 0, 0)', 'red').replace('rgb(0, 128, 0)', 'green');
    const out = [states()];
    a.muted = false; out.push(states());
    a.src = src;
    await new Promise(r => a.oncanplay = r);
    a.muted = true;
    a.play().catch(() => {}); out.push(states());
    a.currentTime = 0.5; out.push(states());
    a.pause(); a.load(); out.push(states());
    out.push(document.querySelectorAll('div:paused, div:muted').length, CSS.supports('selector(:stalled)'));
    return out;
  }, sound(1)), ['paused muted red', 'paused red', 'playing muted green', 'playing seeking muted green', 'paused muted red', 0, true]);
};

// Scripts add thousands of cues one by one, and files can be made to be slow.
export const manyCues = async ({ page }, base) => {
  await page.setContent('<!doctype html><body>');
  assert.deepEqual(await page.evaluate(() => {
    const t = document.createElement('video').addTextTrack('metadata'), all = [];
    const sorted = () => all.sort((a, b) => a.startTime - b.startTime || (a.endTime === b.endTime ? 0 : b.endTime - a.endTime));
    const same = () => t.cues.length === all.length && all.every((c, i) => t.cues[i] === c);
    let seed = 7; const some = n => (seed = seed * 48271 % 2147483647) % n;
    for (let i = 0; i < 300; i++) { const c = new VTTCue(some(20), some(9) ? some(30) : Infinity, i); all.push(c); sorted(); t.addCue(c); }
    const out = [same()];
    for (let i = 0; i < 60; i++) {
      const c = all.splice(some(all.length), 1)[0];
      if (i % 3) { i % 2 ? c.startTime = some(20) : c.endTime = some(30); all.push(c); sorted(); } else t.removeCue(c);
      // Those that are equal now may be in another order.
      out[1] = t.cues.length === all.length && all.every((c, i) => t.cues[i].startTime === c.startTime && t.cues[i].endTime === c.endTime);
      all.splice(0, all.length, ...t.cues);
    }
    const start = performance.now(), many = document.createElement('video').addTextTrack('metadata');
    for (let i = 0; i < 4000; i++) many.addCue(new VTTCue(4000 - i, 9999, ''));
    return [...out, many.cues.length, many.cues[0].startTime, performance.now() - start < 8000];
  }), [true, true, 4000, 1, true]);
  assert.deepEqual(await page.evaluate(async () => {
    const out = [], start = performance.now();
    const of = async parts => {
      const a = new Audio(URL.createObjectURL(new Blob(parts)));
      await new Promise(r => a.onerror = a.onloadedmetadata = r);
      return a.error ? a.error.code : a.duration;
    };
    const page = new Uint8Array(27); page.set([79, 103, 103, 83]);
    const pages = new Uint8Array(27 * 200000); for (let i = 0; i < pages.length; i += 27) pages.set(page, i);
    out.push(await of([pages]));
    const text = s => new TextEncoder().encode(s), u32 = n => new Uint8Array(Uint32Array.of(n).buffer);
    out.push(await of(['RIFF', u32(8e6), 'WAVE', new Uint8Array(8e6)]));
    // Parts that nobody knows come before the sound.
    out.push(await of(['RIFF', u32(8060), 'WAVEfmt ', u32(16), Uint8Array.of(1, 0, 1, 0), u32(8000), u32(8000), Uint8Array.of(1, 0, 8, 0), 'odd ', u32(3), text('abc '), 'data', u32(8000), new Uint8Array(8000)]));
    return [...out, performance.now() - start < 8000];
  }), [4, 4, 1, true]);
};

// A request that went to another origin takes no cookies along on its way back,
// whether a client looks at requests or not.
export const cookiesThereAndBack = async ({ page }) => {
  const seen = [];
  const server = to => createServer((q, r) => {
    if (q.url === '/there') { r.writeHead(302, { Location: to() + '/back', 'Access-Control-Allow-Origin': '*' }); r.end(); return; }
    if (q.url === '/back' || q.url === '/own') seen.push(/near=yes/.test(q.headers.cookie ?? ''));
    r.writeHead(200, { 'Set-Cookie': 'near=yes; Path=/', 'Content-Type': 'text/html', 'Access-Control-Allow-Origin': '*' });
    r.end('ok');
  });
  const at = s => `http://127.0.0.1:${s.address().port}`;
  const one = server(() => ''), two = server(() => at(one));
  for (const s of [one, two]) await new Promise(r => s.listen(0, '127.0.0.1', r));
  try {
    await page.goto(at(one) + '/');
    const ask = () => page.evaluate(async far => { await (await fetch('/own')).text(); return (await fetch(far + '/there')).text(); }, at(two));
    assert.equal(await ask(), 'ok');
    await page.route('**/*', r => r.continue());
    assert.equal(await ask(), 'ok');
    assert.deepEqual(seen, [true, false, true, false]);
  } finally { await page.unroute('**/*'); for (const s of [one, two]) { s.closeAllConnections(); s.close(); } }
};
// Methods called on what isn't a sound or a video fail at once, and leave
// nothing behind that fails later.
export const mediaReceivers = async ({ page }) => {
  await page.setContent('<!doctype html><p>');
  const said = await page.evaluate(async () => {
    const out = [], proto = HTMLMediaElement.prototype;
    addEventListener('error', e => out.push('later: ' + e.message));
    for (const on of [{}, document.querySelector('p'), proto, document.createElementNS('x', 'video')]) {
      for (const f of [() => proto.load.call(on), () => proto.pause.call(on), () => Reflect.get(proto, 'paused', on), () => Reflect.set(proto, 'muted', true, on)]) {
        try { f(); out.push('returned'); } catch (e) { out.push(e.name); }
      }
      out.push(await proto.play.call(on).catch(e => 'rejected ' + e.name));
    }
    await new Promise(f => setTimeout(f, 50));
    return out;
  });
  assert.deepEqual(said, Array(4).fill([...Array(4).fill('TypeError'), 'rejected TypeError']).flat());
};

// The cues of a showing track are over the video, where their settings and those before them
// leave room. ::cue and the STYLE blocks of their file say how they look, and nothing else does.
export const cuesOverVideo = async ({ page, reference }) => {
  const width = 400, height = 240, green = '0,128,0', blue = '0,0,255', red = '255,0,0';
  await page.setViewportSize({ width, height });
  await page.setContent(`<!doctype html><style>
    body { margin: 0 } video { display: block; width: 320px; height: 180px; padding: 10px; background: white }
    ::cue { font: 16px/20px monospace; color: rgb(${green}); background: rgb(${green}); padding: 50px; border: 9px solid red }
    ::cue(b) { color: rgb(${blue}); background: rgb(${blue}) } ::cue(.other) { background: rgb(${red}) } div b { background: red }
  </style><video id=v muted></video>`);
  // Where a colour shows: its left, top, right and bottom, in the coordinates of the video's picture.
  const seen = async colour => {
    const shot = colors(await page.screenshot({ clip: { x: 0, y: 0, width, height } }), width, height), box = [Infinity, Infinity, -1, -1];
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 3;
      if ([...shot.subarray(at, at + 3)].join() !== colour) continue;
      box[0] = Math.min(box[0], x - 10); box[1] = Math.min(box[1], y - 10); box[2] = Math.max(box[2], x - 9); box[3] = Math.max(box[3], y - 9);
    }
    return box[2] < 0 ? null : box;
  };
  const show = (...cues) => page.evaluate(async cues => {
    const t = v.textTracks[0];
    while (t.cues.length) t.removeCue(t.cues[0]);
    for (const [text, more] of cues) t.addCue(Object.assign(new VTTCue(0, 60, text), more));
    for (let i = 0; i < 3; i++) await new Promise(r => requestAnimationFrame(r));
  }, cues);
  await page.evaluate(async src => {
    v.addTextTrack('subtitles').mode = 'showing';
    v.src = src;
    await v.play();
    v.pause();
  }, sound(70));
  const near = (got, want, what) => assert(got && got.every((n, i) => want[i] === null || Math.abs(n - want[i]) <= 2), `${what}: ${got} is not near ${want}`);
  await show(['XXXXX']);
  const one = await seen(green), wide = one[2] - one[0];
  near(one, [160 - wide / 2, 160, 160 + wide / 2, 180], 'at the bottom, in the middle');
  // The page sees none of it.
  assert.deepEqual(await page.evaluate(() => [v.childNodes.length, document.elementFromPoint(170, 180).id, document.querySelectorAll('b').length]), [0, 'v', 0]);
  await show(['XXXXX', { line: 0, align: 'left' }], ['XX<b>XX</b>', { line: 0, align: 'left' }]);
  near(await seen(green), [0, 0, wide, 40], 'two from the top');
  near(await seen(blue), [wide * 2 / 5, 20, wide * 4 / 5, 40], 'the second has made room');
  await show(['<c.other>X</c>', { snapToLines: false, line: 50, position: 100, align: 'right' }]);
  near(await seen(red), [320 - wide / 5, 90, 320, 110], 'at its place in percent');
  await page.evaluate(() => { v.textTracks[0].cues[0].line = 0; });
  // Chromium leaves it where it was while the video is paused.
  if (!reference) near(await seen(red), [320 - wide / 5, 0, 320, 20], 'moved by a script');
  // A file says how its own cues look, and no others.
  await show(['XXXXX', { line: 0 }]);
  await page.evaluate(src => new Promise(done => {
    const t = Object.assign(document.createElement('track'), { kind: 'captions', src, onload: done });
    v.append(t);
    t.track.mode = 'showing';
  }), 'data:text/vtt,' + encodeURIComponent(`WEBVTT\n\nSTYLE\n@import "/none.css";\n::cue { background: rgb(${red})\n\nSTYLE\n::cue { color: rgb(${red}) }\nvideo { display: none }\n\n00:00.000 --> 00:60.000\nX\n\n00:00.000 --> 01:00.000\nXXX`));
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  near(await seen(red), [160 - wide * 3 / 10, null, 160 + wide * 3 / 10, 180], 'by its own file');
  near(await seen(green), [160 - wide / 2, 0, 160 + wide / 2, 20], 'not by that of another');
  for (const t of [0, 1]) await page.evaluate(t => { v.textTracks[t].mode = 'hidden'; }, t);
  assert.deepEqual([await seen(red), await seen(green)], [null, null]);
};
