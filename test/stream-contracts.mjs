// Page tests about media sources: what a page appends, piece by piece, and what
// an audio or video element plays of it. The films have twelve pictures at ten
// a second, each lighter than the one before (see video-playback.mjs).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const films = Object.fromEntries(await Promise.all(['film.webm', 'film-parts.mp4'].map(async n => [n, (await readFile(new URL('fixtures/' + n, import.meta.url))).toString('base64')])));
const tools = films => {
  const bytes = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const wait = ms => new Promise(r => setTimeout(r, ms)), once = (o, type) => new Promise(r => o.addEventListener(type, r, { once: true }));
  const near = x => Math.round(x * 1000) / 1000;
  const frames = (head, size, n) => { const d = new Uint8Array(size * n); for (let i = 0; i < n; i++) d.set(head, size * i); return d; };
  window.T = {
    wait, once, near, webm: bytes(films['film.webm']), mp4: bytes(films['film-parts.mp4']),
    WEBM: 'video/webm; codecs="vp9"', MP4: 'video/mp4; codecs="avc1.42E01E"',
    // 1,152 samples at 44,100 Hz, and 1,024 at 48,000.
    mp3: n => frames([255, 251, 144, 0], 417, n), aac: n => frames([255, 241, 76, 64, 6, 31, 252], 48, n),
    ranges: t => Array.from({ length: t.length }, (_, i) => near(t.start(i)) + '-' + near(t.end(i))).join(' ') || 'none',
    why: f => { try { const x = f(); return x === undefined ? 'fine' : String(x); } catch (e) { return e.name; } },
    async open(source = new MediaSource()) {
      const v = document.createElement('video');
      v.muted = true;
      document.body.append(v);
      v.src = URL.createObjectURL(source);
      await once(source, 'sourceopen');
      return [v, source];
    },
    async append(b, data) { const done = once(b, 'updateend'); b.appendBuffer(data); await done; },
    async remove(b, from, to) { const done = once(b, 'updateend'); b.remove(from, to); await done; },
    // Which picture there is at a time.
    async picture(v, time) {
      if (time !== undefined) { const done = once(v, 'seeked'); v.currentTime = time; await done; }
      const pen = new OffscreenCanvas(48, 48).getContext('2d', { willReadFrequently: true });
      pen.drawImage(v, 0, 0);
      return Math.round((pen.getImageData(24, 24, 1, 1).data[0] - 20) / 18);
    },
  };
};
const withTools = page => page.evaluate(tools, films);
// Builds can come without decoders for VP9 and H.264.
const hasWebM = page => page.evaluate(() => MediaSource.isTypeSupported(T.WEBM));
const hasMP4 = page => page.evaluate(() => MediaSource.isTypeSupported(T.MP4));

export const mediaSourceStates = async ({ page }) => {
  await withTools(page);
  if (!await hasWebM(page)) return;
  assert.deepEqual(await page.evaluate(async () => {
    const { why, ranges, WEBM, webm, wait, once, append } = T, out = {}, log = [];
    const source = new MediaSource(), hear = (o, name, ...types) => { for (const t of types) o.addEventListener(t, () => log.push(`${name} ${t}`)); };
    out.types = ['video/webm; codecs="vp9"', 'video/webm; codecs="vp9,opus"', 'audio/webm; codecs="vp9"', 'video/webm', 'audio/mpeg', 'audio/aac', 'audio/mpeg; codecs="mp3"', 'audio/mp4; codecs="mp4a.40.2"', 'audio/mp4; codecs="mp3"', 'video/ogg; codecs="opus"', 'audio/wav', ''].map(t => +MediaSource.isTypeSupported(t)).join('');
    out.closed = [why(() => source.addSourceBuffer(WEBM)), why(() => source.addSourceBuffer('')), why(() => source.addSourceBuffer('a/b')), why(() => { source.duration = 1; }), why(() => source.endOfStream()), source.duration, source.readyState, source.sourceBuffers.length].join(' ');
    hear(source, 'source', 'sourceopen', 'sourceended', 'sourceclose');
    hear(source.sourceBuffers, 'all', 'addsourcebuffer', 'removesourcebuffer');
    hear(source.activeSourceBuffers, 'active', 'addsourcebuffer', 'removesourcebuffer');
    const [v] = await T.open(source), b = source.addSourceBuffer(WEBM);
    hear(b, 'buffer', 'updatestart', 'update', 'updateend', 'error', 'abort');
    out.fresh = [b.mode, b.updating, b.timestampOffset, b.appendWindowStart, b.appendWindowEnd, ranges(b.buffered), source.sourceBuffers[0] === b, source.sourceBuffers.length, source.activeSourceBuffers.length].join(' ');
    out.wrong = [why(() => { source.duration = -1; }), why(() => { b.appendWindowStart = -1; }), why(() => { b.appendWindowEnd = 0; }), why(() => { b.timestampOffset = NaN; }), why(() => b.appendBuffer({})), why(() => b.remove(0, 1)), why(() => b.changeType('')), why(() => b.changeType('a/b')), why(() => source.endOfStream('x')), why(() => source.setLiveSeekableRange(2, 1)), why(() => { b.mode = 'x'; return b.mode; })].join(' ');
    b.appendBuffer(webm);
    out.busy = [b.updating, why(() => b.appendBuffer(webm)), why(() => b.remove(0, 1)), why(() => { b.mode = 'sequence'; }), why(() => { b.timestampOffset = 1; }), why(() => source.endOfStream()), why(() => { source.duration = 2; }), why(() => b.abort()), b.updating].join(' ');
    await wait(30);
    out.aborted = ranges(b.buffered);
    await append(b, webm);
    out.held = [ranges(b.buffered), source.duration, source.activeSourceBuffers.length].join(' ');
    source.endOfStream();
    out.ended = [source.readyState, why(() => source.addSourceBuffer(WEBM)), why(() => { source.duration = 1; }), why(() => b.abort())].join(' ');
    b.timestampOffset = 0;
    out.again = source.readyState;
    source.removeSourceBuffer(b);
    out.gone = [why(() => b.buffered.length), why(() => b.appendBuffer(webm)), why(() => b.abort()), b.updating, why(() => source.removeSourceBuffer(b)), source.sourceBuffers.length].join(' ');
    v.removeAttribute('src');
    v.load();
    out.left = [source.readyState, source.duration].join(' ');
    await wait(30);
    out.log = log;
    return out;
  }), {
    aborted: 'none',
    again: 'open',
    busy: 'true InvalidStateError InvalidStateError InvalidStateError InvalidStateError InvalidStateError InvalidStateError fine false',
    closed: 'InvalidStateError TypeError NotSupportedError InvalidStateError InvalidStateError NaN closed 0',
    ended: 'ended InvalidStateError InvalidStateError InvalidStateError',
    fresh: 'segments false 0 0 Infinity none true 1 0',
    gone: 'InvalidStateError InvalidStateError InvalidStateError false NotFoundError 0',
    held: '0-1.2 1.2 1',
    left: 'closed NaN',
    log: [
      'source sourceopen',
      'all addsourcebuffer',
      'buffer updatestart',
      'buffer abort',
      'buffer updateend',
      'buffer updatestart',
      'active addsourcebuffer',
      'buffer update',
      'buffer updateend',
      'source sourceended',
      'source sourceopen',
      'active removesourcebuffer',
      'all removesourcebuffer',
      'active removesourcebuffer',
      'all removesourcebuffer',
      'source sourceclose'
    ],
    types: '110011010000',
    wrong: 'TypeError TypeError TypeError TypeError TypeError TypeError TypeError NotSupportedError TypeError TypeError segments',
  });
};

// How what is appended joins, by time ranges.
export const mediaSourceBuffers = async ({ page }) => {
  await withTools(page);
  if (!await hasWebM(page)) return;
  const run = (data, type) => page.evaluate(async ([data, type]) => {
    const film = T[data], out = [], { append, remove, near } = T;
    const go = async (...steps) => {
      const [, source] = await T.open(), b = source.addSourceBuffer(T[type]), line = [];
      for (const step of steps) {
        const [at, ...rest] = Array.isArray(step) ? step : [step];
        if (typeof at === 'function') { const said = at(b, source); if (said) line.push(said); }
        else if (at === 'cut') await remove(b, ...rest);
        else { if (at !== null) b.timestampOffset = at; await append(b, film); }
        line.push(T.ranges(b.buffered));
      }
      out.push(line.join(' | ') + ' @ ' + near(source.duration));
    };
    await go(null, 3, 1, ['cut', 0.45, 2.1], -0.5);
    await go(0, 1.25, 0.65);
    await go(b => { b.mode = 'sequence'; }, null, null, 0.3, null);
    await go(b => { b.appendWindowStart = 0.15; b.appendWindowEnd = 0.85; }, null, b => { b.appendWindowEnd = 9; }, 1, b => { b.abort(); return `${b.appendWindowStart} ${b.appendWindowEnd}`; });
    // Byte by byte, almost, with a stop on the way.
    const [, source] = await T.open(), b = source.addSourceBuffer(T[type]);
    for (let i = 0; i < film.length; i += 37) await append(b, film.subarray(i, i + 37));
    out.push(T.ranges(b.buffered));
    b.timestampOffset = 2;
    await append(b, film.subarray(0, film.length - 200));
    out.push([T.why(() => { b.timestampOffset = 1; }), T.why(() => { b.mode = 'sequence'; }), T.ranges(b.buffered).split(' ').length].join(' '));
    b.abort();
    b.timestampOffset = 1.2;
    await append(b, film);
    out.push(T.ranges(b.buffered));
    return out;
  }, [data, type]);
  assert.deepEqual(await run('webm', 'WEBM'), [
    '0-1.2 | 0-1.2 3-4.2 | 0-2.2 3-4.2 | 0-0.5 3-4.2 | 0-0.5 3-4.2 @ 4.2',
    '0-1.2 | 0-2.45 | 0-1.85 @ 2.45',
    'none | 0-1.2 | 0-2.4 | 0-1.5 | 0-2.7 @ 2.7',
    'none | none | none | 1-2.2 | 0 Infinity | 1-2.2 @ 2.2',
    '0-1.2',
    'InvalidStateError InvalidStateError 2',
    '0-2.4',
  ]);
  if (await hasMP4(page)) assert.deepEqual(await run('mp4', 'MP4'), [
    '0-1.2 | 0-1.2 3-4.2 | 0-0.7 1-2.2 3-4.2 | 0-0.5 3-4.2 | 0-0.7 3-4.2 @ Infinity',
    '0-1.2 | 0-2.45 | 0-2.45 @ Infinity',
    'none | 0-1.2 | 0-2.4 | 0-2.4 | 0-2.7 @ Infinity',
    'none | 0.6-0.7 | 0.6-0.7 | 0.6-0.7 1-2.2 | 0 Infinity | 0.6-0.7 1-2.2 @ Infinity',
    '0-1.2',
    'InvalidStateError InvalidStateError 2',
    '0-2.7',
  ]);
};

// Sound has no times of its own in MP3 and AAC.
export const mediaSourceSound = async ({ page }) => {
  await withTools(page);
  assert.deepEqual(await page.evaluate(async () => {
    const out = [], { append, ranges, why, near } = T;
    for (const [type, make] of [['audio/mpeg', T.mp3], ['audio/aac', T.aac]]) {
      const [v, source] = await T.open(), b = source.addSourceBuffer(type);
      const line = [b.mode, why(() => { b.mode = 'segments'; })];
      const data = make(50);
      await append(b, data.subarray(0, 1000));
      line.push(ranges(b.buffered));
      await append(b, data.subarray(1000));
      line.push(ranges(b.buffered), near(b.timestampOffset));
      const tag = new Uint8Array(30);
      tag.set([73, 68, 51, 3, 0, 0, 0, 0, 0, 20]);
      await append(b, tag);
      await append(b, make(10));
      line.push(ranges(b.buffered));
      b.timestampOffset = 3;
      await append(b, make(10));
      line.push(ranges(b.buffered), source.duration, v.videoWidth);
      out.push(line.join(' '));
    }
    return out;
  }), [
    'sequence TypeError 0-0.052 0-1.306 1.306 0-1.567 0-1.567 3-3.261 Infinity 0',
    'sequence TypeError 0-0.427 0-1.067 1.067 0-1.28 0-1.28 3-3.213 Infinity 0',
  ]);
};

// The pictures that are there after one film went over another.
export const mediaSourcePictures = async ({ page }) => {
  await withTools(page);
  if (!await hasWebM(page)) return;
  const run = (data, type) => page.evaluate(async ([data, type]) => {
    const [v, source] = await T.open(), b = source.addSourceBuffer(T[type]), film = T[data], out = [];
    const look = async (...times) => { source.endOfStream(); const l = []; for (const t of times) l.push(await T.picture(v, t)); out.push(l.join(' ')); };
    await T.append(b, film);
    await look(0.05, 0.55, 1.15, 0.25, 0.95, 0.35);
    b.timestampOffset = 1.2;
    await T.append(b, film);
    await look(1.25, 0.65, 2.35, 1.15);
    b.timestampOffset = 0.6;
    await T.append(b, film);
    await look(0.55, 0.65, 1.15, 1.75);
    out.push([T.near(v.duration), v.videoWidth, v.videoHeight, T.ranges(v.buffered), T.ranges(v.seekable)].join(' '));
    return out;
  }, [data, type]);
  assert.deepEqual(await run('webm', 'WEBM'), [
    '0 5 11 2 9 3',
    '0 6 11 11',
    '5 0 5 11',
    '1.8 48 48 0-1.8 0-1.8',
  ]);
  if (!await hasMP4(page)) return;
  assert.deepEqual(await run('mp4', 'MP4'), [
    '0 5 11 2 9 3',
    '0 6 11 11',
    '5 0 5 11',
    '2.4 48 48 0-2.4 0-2.4',
  ]);
  // Another codec from where the first one ends.
  assert.deepEqual(await page.evaluate(async () => {
    const [v, source] = await T.open(), b = source.addSourceBuffer(T.WEBM), out = [];
    await T.append(b, T.webm);
    b.changeType(T.MP4);
    b.timestampOffset = 1.2;
    await T.append(b, T.mp4);
    b.changeType(T.WEBM);
    b.timestampOffset = 2.4;
    await T.append(b, T.webm);
    source.endOfStream();
    for (const t of [0.35, 1.55, 2.75, 1.95, 0.75]) out.push(await T.picture(v, t));
    return [T.ranges(b.buffered), out.join(' ')];
  }), [
    '0-3.6',
    '3 3 3 7 7',
  ]);
};

// How many pictures a video has shown.
export const videoQuality = async ({ page }) => {
  await withTools(page);
  if (!await hasWebM(page)) return;
  assert.deepEqual(await page.evaluate(async () => {
    const [v, source] = await T.open(), b = source.addSourceBuffer(T.WEBM), out = [];
    const first = v.getVideoPlaybackQuality();
    out.push(String(first), first.totalVideoFrames, first.droppedVideoFrames, first.corruptedVideoFrames);
    out.push(Math.abs(first.creationTime - performance.now()) < 100);
    await T.append(b, T.webm);
    source.endOfStream();
    const over = T.once(v, 'ended');
    v.muted = true;
    await v.play();
    await over;
    const last = v.getVideoPlaybackQuality();
    out.push(last !== first, last.creationTime > first.creationTime, last.totalVideoFrames > 2 && last.totalVideoFrames < 100);
    out.push(last.totalVideoFrames === v.webkitDecodedFrameCount, first.totalVideoFrames, last.droppedVideoFrames <= last.totalVideoFrames);
    for (const f of [() => new VideoPlaybackQuality(), () => v.getVideoPlaybackQuality.call({})]) try { f(); out.push('fine'); } catch (e) { out.push(/Illegal .*/.exec(e.message)[0]); }
    v.removeAttribute('src');
    v.load();
    return out.concat(v.getVideoPlaybackQuality().totalVideoFrames).join(' ');
  }), '[object VideoPlaybackQuality] 0 0 0 true true true true true 0 true Illegal constructor Illegal invocation 0');
};

export const mediaSourcePlayback = async ({ page }) => {
  await withTools(page);
  if (!await hasWebM(page)) return;
  assert.deepEqual(await page.evaluate(async () => {
    const { wait, once, append, ranges, near } = T, out = {}, log = [];
    const source = new MediaSource(), v = document.createElement('video');
    v.muted = true;
    document.body.append(v);
    for (const t of ['loadstart', 'durationchange', 'resize', 'loadedmetadata', 'loadeddata', 'canplay', 'canplaythrough', 'play', 'playing', 'waiting', 'seeking', 'seeked', 'pause', 'ended', 'emptied', 'error']) v.addEventListener(t, () => log.push(t + v.readyState));
    const said = () => log.splice(0).join(' ');
    v.src = URL.createObjectURL(source);
    out.before = [v.networkState, v.readyState].join(' ');
    await once(source, 'sourceopen');
    const b = source.addSourceBuffer(T.WEBM);
    out.open = [v.networkState, v.duration, ranges(v.buffered), ranges(v.seekable)].join(' ');
    source.duration = 9;
    out.set = v.duration;
    await wait(30);
    b.appendWindowEnd = 0.6;
    await append(b, T.webm);
    await wait(100);
    out.start = said().replace(/\d/g, '');
    // To where nothing is yet.
    v.currentTime = 1;
    await wait(100);
    out.seek = [said(), v.seeking, v.currentTime].join(' ');
    b.appendWindowEnd = Infinity;
    await append(b, T.webm);
    source.duration = 1.2;
    source.endOfStream();
    await wait(100);
    out.found = [said().split(' ').map(x => x.replace(/\d$/, '')).sort().join(' '), v.seeking, await T.picture(v)].join(' ');
    const over = once(v, 'ended');
    await v.play();
    await over;
    await wait(30);
    out.end = [said(), v.ended, v.paused, near(v.currentTime), await T.picture(v)].join(' ');
    out.play = await v.play().then(() => near(v.currentTime) < 0.5);
    v.pause();
    await wait(50);
    log.length = 0;
    b.timestampOffset = 1.2;
    await append(b, T.webm);
    out.longer = [source.readyState, v.duration, ranges(v.buffered)].join(' ');
    source.duration = Infinity;
    source.setLiveSeekableRange(0.5, 40);
    out.live = [v.duration, ranges(v.seekable)].join(' ');
    source.clearLiveSeekableRange();
    out.unlive = ranges(v.seekable);
    source.endOfStream('decode');
    await wait(30);
    out.error = [v.error.code, v.readyState, source.readyState, T.why(() => b.appendBuffer(T.webm))].join(' ');
    v.load();
    out.closed = source.readyState;
    // One source plays in one element, and what isn't media breaks it.
    const [w, other] = await T.open(), bad = other.addSourceBuffer(T.WEBM), second = document.createElement('video');
    second.src = URL.createObjectURL(other);
    await once(second, 'error');
    out.second = second.error.code;
    await append(bad, new Uint8Array(100).fill(1));
    await wait(30);
    out.bad = [w.error.code, w.networkState, other.readyState].join(' ');
    return out;
  }), {
    bad: '4 3 closed',
    before: '3 0',
    closed: 'closed',
    end: 'play4 playing4 pause4 ended4 true true 1.2 11',
    error: '3 4 ended InvalidStateError',
    found: 'canplay canplaythrough durationchange seeked false 10',
    live: 'Infinity 0-40',
    longer: 'open 2.4 0-2.4',
    open: '2 NaN none none',
    play: true,
    second: 4,
    seek: 'seeking1 true 1',
    set: 9,
    start: 'loadstart durationchange durationchange resize loadedmetadata loadeddata canplay canplaythrough',
    unlive: '0-2.4',
  });
};

// Two buffers: the element has only what both have.
export const mediaSourceTwoBuffers = async ({ page }) => {
  await withTools(page);
  if (!await hasWebM(page)) return;
  assert.deepEqual(await page.evaluate(async () => {
    const { wait, once, append, ranges, near } = T, [v, source] = await T.open(), out = [];
    const sound = source.addSourceBuffer('audio/mpeg'), film = source.addSourceBuffer(T.WEBM), all = () => out.push([v.readyState, near(v.duration), ranges(v.buffered), source.activeSourceBuffers.length].join(' '));
    await append(sound, T.mp3(20));
    await wait(50);
    all();
    await append(film, T.webm);
    await wait(50);
    all();
    await append(sound, T.mp3(20));
    await T.remove(film, 1.05, 9);
    all();
    source.endOfStream();
    all();
    source.removeSourceBuffer(film);
    await wait(50);
    all();
    v.currentTime = 0.8;
    await once(v, 'seeked');
    const over = once(v, 'ended');
    v.play();
    await over;
    out.push(near(v.currentTime));
    return out;
  }), [
    '0 NaN 0-0.522 1',
    '4 Infinity 0-0.522 2',
    '4 Infinity 0-1.045 2',
    '4 1.1 0-1.1 2',
    '4 1.1 0-1.045 1',
    1.1,
  ]);
};

// A worker fills the source, and the page plays it through its handle.
export const mediaSourceWorker = async ({ page }, base) => {
  await page.goto(base + '/');
  await withTools(page);
  if (!await hasWebM(page)) return;
  assert.deepEqual(await page.evaluate(async () => {
    const { wait, once, ranges, near, why } = T, out = {};
    const code = `const why = f => { try { const x = f(); return x === undefined ? 'fine' : String(x); } catch (e) { return e.name; } };
      const source = new MediaSource(), { handle } = source, other = new MediaSource();
      postMessage([why(() => postMessage(other.handle)), why(() => postMessage(0, [other.handle, other.handle])), handle === source.handle, handle instanceof MediaSourceHandle, why(() => new MediaSourceHandle()), why(() => URL.createObjectURL(other))].join(' '));
      postMessage(handle, [handle]);
      postMessage(why(() => postMessage(0, [handle])));
      let film, b;
      onmessage = async ({ data }) => {
        if (data.film) { film = data.film; return; }
        const done = data.append || data.remove ? new Promise(r => { b.onupdateend = r; }) : null;
        if (data.append) { if (data.at !== undefined) b.timestampOffset = data.at; b.appendBuffer(film.subarray(...data.append)); }
        if (data.remove) b.remove(...data.remove);
        if (data.end) source.endOfStream();
        await done;
        postMessage([source.readyState, b.buffered.length, source.duration].join(' '));
      };
      for (const t of ['sourceopen', 'sourceended', 'sourceclose']) source.addEventListener(t, () => {
        if (t === 'sourceopen') b = source.addSourceBuffer('video/webm; codecs="vp9"');
        postMessage(t);
      });`;
    const worker = new Worker(URL.createObjectURL(new Blob([code]))), heard = [];
    let wake = null;
    worker.onmessage = e => { heard.push(e.data); wake?.(); };
    const next = async () => { while (!heard.length) await new Promise(r => { wake = r; }); return heard.shift(); };
    const ask = async data => { worker.postMessage(data); return next(); };
    out.made = await next();
    const handle = await next();
    out.sent = await next();
    out.here = [String(handle), 'handle' in MediaSource.prototype, why(() => worker.postMessage(handle)), why(() => structuredClone(handle))].join(' ');
    worker.postMessage({ film: T.webm });
    const v = document.createElement('video'), log = [];
    v.muted = true;
    document.body.append(v);
    for (const t of ['durationchange', 'loadedmetadata', 'loadeddata', 'waiting', 'seeked', 'ended', 'error', 'emptied']) v.addEventListener(t, () => log.push(t));
    out.wrong = why(() => { v.srcObject = {}; });
    v.srcObject = handle;
    out.used = [v.srcObject === handle, why(() => worker.postMessage(0, [handle]))].join(' ');
    out.open = await next();
    out.some = await ask({ append: [0, 500], at: 0 });
    out.all = await ask({ append: [500] });
    await wait(100);
    out.has = [v.readyState, near(v.duration), ranges(v.buffered), await T.picture(v, 0.35)].join(' ');
    out.more = await ask({ append: [0], at: 0.6 });
    out.less = await ask({ remove: [1.5, 9] });
    await wait(50);
    out.now = [ranges(v.buffered), await T.picture(v, 0.55), await T.picture(v, 0.65)].join(' ');
    out.end = [await ask({ end: 1 }), await next()].join(' ');
    await wait(50);
    out.last = await T.picture(v, 1.25);
    const over = once(v, 'ended');
    await v.play();
    await over;
    out.time = near(v.currentTime);
    v.srcObject = null;
    out.close = await next();
    await wait(30);
    out.log = log.join(' ');
    return out;
  }), {
    all: 'open 1 1.2',
    close: 'sourceclose',
    end: 'ended 1 1.5 sourceended',
    has: '4 1.2 0-1.2 3',
    here: '[object MediaSourceHandle] false DataCloneError DataCloneError',
    last: 6,
    less: 'open 1 1.8',
    log: 'durationchange loadedmetadata loadeddata seeked durationchange seeked seeked durationchange seeked ended emptied',
    made: 'DataCloneError DataCloneError true true TypeError ',
    more: 'open 1 1.8',
    now: '0-1.5 5 0',
    open: 'sourceopen',
    sent: 'DataCloneError',
    some: 'open 1 1.2',
    time: 1.5,
    used: 'true DataCloneError',
    wrong: 'TypeError',
  });
};

// Audio is available even when the build has no video decoder.
export const mediaSourceAudioWorker = async ({ page }, base) => {
  await page.goto(base + '/');
  await withTools(page);
  assert.deepEqual(await page.evaluate(async () => {
    const url = URL.createObjectURL(new Blob([`
      const source = new MediaSource();
      source.onsourceopen = () => {
        const buffer = source.addSourceBuffer('audio/mpeg');
        buffer.onupdateend = () => source.endOfStream();
        onmessage = e => buffer.appendBuffer(e.data);
        postMessage('ready');
      };
      source.onsourceclose = () => postMessage('closed');
      postMessage(source.handle, [source.handle]);
    `]));
    const worker = new Worker(url);
    const audio = document.createElement('audio');
    document.body.append(audio);
    const { once, near, ranges } = T;
    try {
      const handle = (await once(worker, 'message')).data;
      const ready = once(worker, 'message');
      audio.srcObject = handle;
      const state = (await ready).data;
      const ended = once(audio, 'ended');
      worker.postMessage(T.mp3(10));
      await audio.play();
      await ended;
      const result = [state, ranges(audio.buffered), near(audio.currentTime)];
      const closed = once(worker, 'message');
      audio.srcObject = null;
      result.push((await closed).data);
      return result;
    } finally {
      worker.terminate();
      URL.revokeObjectURL(url);
    }
  }), ['ready', '0-0.261', 0.261, 'closed']);
};

// Surf's audio quota includes the part of a frame still waiting for input.
export const mediaSourceQuota = async ({ page, reference }) => {
  if (reference) return;
  await withTools(page);
  assert.deepEqual(await page.evaluate(async () => {
    const [, source] = await T.open();
    const b = source.addSourceBuffer('audio/mpeg');
    await T.append(b, T.mp3(1).subarray(0, 3));
    const full = new Uint8Array(12 << 20);
    const before = T.why(() => b.appendBuffer(full));
    b.abort();
    const after = T.why(() => b.appendBuffer(full));
    b.abort();
    return [before, after];
  }), ['QuotaExceededError', 'fine']);
};

// What stays known when the last buffer goes, and where a stream that is over
// still has a gap.
export const mediaSourceGaps = async ({ page }) => {
  await withTools(page);
  assert.deepEqual(await page.evaluate(async () => {
    const { append, near, ranges, wait } = T, out = {}, log = [];
    const [v, source] = await T.open(), b = source.addSourceBuffer('audio/mpeg');
    await append(b, T.mp3(60));
    await T.remove(b, 0.4, 1);
    source.endOfStream();
    for (const t of ['waiting', 'ended']) v.addEventListener(t, () => log.push(t));
    out.held = v.buffered.length;
    await v.play();
    log.length = 0;
    await wait(900);
    out.gap = [log.join(' '), v.readyState, v.paused, v.ended, Math.abs(v.currentTime - v.buffered.end(0)) < 0.1].join(' ');
    const over = T.once(v, 'ended');
    v.currentTime = 1.4;
    await over;
    out.over = [v.ended, near(v.currentTime) === near(v.duration)].join(' ');
    const [w, other] = await T.open(), c = other.addSourceBuffer('audio/mpeg');
    await append(c, T.mp3(60));
    await wait(50);
    let told = 0;
    w.addEventListener('durationchange', () => told++);
    other.removeSourceBuffer(c);
    await wait(50);
    out.gone = [near(w.duration), near(other.duration), ranges(w.seekable), w.readyState > 0, told].join(' ');
    return out;
  }), {
    gap: 'waiting 2 false false true',
    gone: 'Infinity Infinity none true 0',
    held: 2,
    over: 'true true',
  });
};

// A policy about media holds for sources too, and a source plays in another
// frame of the page.
export const mediaSourceReach = async ({ page }, base) => {
  await page.goto(base + '/');
  await withTools(page);
  assert.deepEqual(await page.evaluate(async () => {
    const { wait } = T, out = {}, frame = document.createElement('iframe');
    document.body.append(frame);
    const far = frame.contentWindow, source = new far.MediaSource(), url = far.URL.createObjectURL(source);
    const play = async (url, child) => {
      const v = document.createElement('audio');
      if (child) v.append(Object.assign(document.createElement('source'), { src: url })); else v.src = url;
      document.body.append(v);
      await wait(200);
      return v;
    };
    const v = await play(url);
    out.frame = [source.readyState, v.error?.code];
    const b = source.addSourceBuffer('audio/mpeg');
    await T.append(b, T.mp3(10));
    await wait(50);
    out.frame.push(T.ranges(v.buffered), v.readyState > 0);
    v.removeAttribute('src');
    v.load();
    out.frame.push(source.readyState);
    const revoked = far.URL.createObjectURL(new far.MediaSource());
    far.URL.revokeObjectURL(revoked);
    out.revoked = (await play(revoked)).error?.code;
    const said = [];
    document.addEventListener('securitypolicyviolation', e => said.push(e.effectiveDirective + ' ' + e.blockedURI));
    document.head.append(Object.assign(document.createElement('meta'), { httpEquiv: 'Content-Security-Policy', content: "media-src 'none'" }));
    for (const child of [false, true]) {
      const own = new MediaSource(), v = await play(URL.createObjectURL(own), child);
      out[child ? 'child' : 'own'] = [own.readyState, v.networkState, v.error?.code, said.splice(0).join()].join(' ');
    }
    return out;
  }), {
    child: 'closed 3  media-src blob',
    frame: ['open', undefined, '0-0.261', true, 'closed'],
    own: 'closed 3 4 media-src blob',
    revoked: 4,
  });
};
