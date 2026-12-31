// Audio and video elements: which resource they have, how much of it, and the
// clock it plays by. Sound is timed but never heard.
//
// network and ready are the numbers of networkState and readyState. `run` goes
// up with each load, so that what an earlier one still had queued is dropped.
const mediaState = n => n[MOVIE] || hide(ofMedia(n), MOVIE, {
  run: 0, network: 0, ready: 0, error: null, url: '', object: null, movie: null, clean: true,
  paused: true, auto: true, time: 0, start: 0, clock: null, seeking: 0, started: false, attached: false, update: 0,
  rate: 1, baseRate: 1, pitch: true, volume: 1, muted: null, pending: [], taken: [], played: [],
  index: -1, presented: 0, decoder: 0, pixels: null, place: null, waiting: false, go: null, request: 0,
});
// A page can call the methods on anything.
const ofMedia = n => {
  if ($.ns(n) !== 0 || $.name(n) !== 'audio' && $.name(n) !== 'video') throw new TypeError('Illegal invocation');
  return n;
};
const MEDIA_MOST = 1 << 24;   // the largest file that is read into memory
const mediaTime = s => !s ? 0 : s.clock === null ? s.time :
  Math.max(0, Math.min(s.stream ? s.stream.reach : s.movie.duration, s.time + Math.max(0, K.now() - s.clock) / 1000 * s.rate));
const mediaTask = (n, s, f) => { const run = s.run; queueTask(() => { if (s.run === run) f(); }); };
// What selectors ask about the element, in its state. :muted is the attribute
// until a script says something else.
const MEDIA_MUTED = 1, MUTED_SAID = 2, MEDIA_WAITS = 4, MEDIA_PLAYS = 2048, MEDIA_SEEKS = 4096;
const markMedia = (n, s) => {
  const was = $.state(n);
  const now = was & ~(MEDIA_MUTED | MUTED_SAID | MEDIA_WAITS | MEDIA_PLAYS | MEDIA_SEEKS) | (s.muted ? MEDIA_MUTED : 0) | (s.muted === undefined ? 0 : MUTED_SAID) |
    (s.paused ? 0 : MEDIA_PLAYS | (s.network === 2 && s.ready < 3 ? MEDIA_WAITS : 0)) | (s.seeking ? MEDIA_SEEKS : 0);
  if (now !== was) $.setState(n, now);
};
K.mutedChanged = n => { if (mediaState(n).muted === undefined) $.setState(n, $.state(n)); };
const LOOKS = new Set(['loadedmetadata', 'play', 'emptied', 'timeupdate', 'error', 'durationchange']);
const mediaEvent = (n, s, type) => { if (LOOKS.has(type)) mediaLook(n, s); mediaTask(n, s, () => fireSimple(n, type)); };
// The promises of play() so far are settled in a task, or at once if a load
// comes before it.
const takePlays = s => {
  const list = s.pending.splice(0), take = { list, how: null };
  if (list.length) s.taken.push(take);
  return how => {
    const at = s.taken.indexOf(take);
    if (at >= 0) s.taken.splice(at, 1);
    settlePlays(list, how);
  };
};
const settlePlays = (list, how) => {
  for (const p of list.splice(0)) if (how) p.reject(new DOMException(how === 'AbortError' ? 'The play() request was interrupted.' : 'The element has no supported sources.', how)); else p.resolve();
};
const releaseDecoder = s => {
  if (s.decoder) $.videoCodec([-s.movie.codec, s.decoder], null);
  s.decoder = 0;
};
// The film that was sought last keeps its decoder while it is paused, so that
// a seek further on goes on from there. Only one does: a decoder holds several
// pictures, and WebCodecs has to share the few there are. This is its number
// and codec, not the film, which may be gone by then.
let restingDecoder = 0, restingCodec = 0;
const restDecoder = s => {
  if (restingDecoder && restingDecoder !== s.decoder) $.videoCodec([-restingCodec, restingDecoder], null);
  restingDecoder = s.decoder;
  restingCodec = s.movie.codec;
};
// Delaying the page's load event. A server can keep a response open for ever.
const holdMedia = (n, s) => {
  if (K.loaded || s.blocking || mediaLazy(n)) return;
  s.blocking = true;
  K.pending++;
  s.deadline = setTimeout(() => letGoMedia(s), 5000);
};
const letGoMedia = s => {
  clearTimeout(s.deadline);
  if (s.blocking) { s.blocking = false; K.settle(); }
};
const mediaMuted = n => { const s = mediaState(n); return s.muted ?? $.attr(n, 'muted') !== null; };
const mediaEnded = (n, s) => s.ready >= 1 && s.rate >= 0 && $.attr(n, 'loop') === null && mediaTime(s) >= s.movie.duration && (!s.stream || s.stream.view.ended);

// ------------------------------------------------------------------ the clock
const playingMedia = new Set();
const freezeMedia = s => {
  clearTimeout(s.timer);
  if (s.clock === null) return;
  const t = mediaTime(s), from = Math.min(s.time, t), to = Math.max(s.time, t);
  s.time = t;
  s.clock = null;
  if (to > from) s.played.push([from, to]);
};
// The clock runs while the element is playing and has what it plays.
const runMedia = (n, s) => {
  if (s.clock !== null || s.paused || s.ready < 3 || s.seeking || s.error || mediaEnded(n, s)) return;
  if (s.stream) s.stream.reach = reachOf(s, s.time);
  s.started = true;
  K.posterGone(n);
  s.attached = $.connected(n);
  s.update = s.clock = K.now();
  playingMedia.add(n);
  if (s.decoder === restingDecoder) restingDecoder = 0;
  marchCues(n, s);
  mediaTick(n, s);
};
const mediaTick = (n, s) => {
  clearTimeout(s.timer);
  if (s.clock === null || s.rate === 0) return;
  const t = mediaTime(s), { times } = s.movie, end = s.stream ? s.stream.reach : s.movie.duration;
  let next = s.rate > 0 ? end : 0;
  if (times && s.rate > 0) next = Math.min(next, times[s.index + 1] ?? end);
  if (s.stream) for (const r of s.stream.view.runs) if (r.start > t) next = Math.min(next, r.start);
  if (s.rate > 0) next = Math.min(next, nextCueChange(n, t));
  s.timer = setTimeout(() => mediaMarch(n, s), Math.max(1, Math.min(250, Math.ceil((next - t) / s.rate * 1000))));
};
const mediaMarch = (n, s) => {
  if (s.clock === null) return;
  if (s.attached && !$.connected(n) && PIP.el !== n) { K.pauseMedia(n); return; }
  const t = mediaTime(s), { duration, times } = s.movie;
  if (s.stream ? !showStreamFrame(n, s, t) : times && !showVideoFrame(n, s, t)) { breakMedia(n, s); return; }
  marchCues(n, s, true);
  if (s.clock === null) return;
  const over = s.end !== undefined && t >= s.end;
  if (over) { s.end = undefined; K.pauseMedia(n); return; }
  // Here a stream has no more yet, or it is over and has a gap.
  if (s.stream && t >= s.stream.reach && (!s.stream.view.ended || s.stream.reach < duration)) { syncStream(n, s); return; }
  if (s.rate > 0 && t >= duration) {
    if ($.attr(n, 'loop') !== null) { seekMedia(n, 0); return; }
    freezeMedia(s);
    mediaLook(n, s);
    playingMedia.delete(n);
    if (s.decoder) releaseDecoder(s);
    mediaTask(n, s, () => {
      fireSimple(n, 'timeupdate');
      if (!s.paused && mediaEnded(n, s)) {
        s.paused = true;
        mediaLook(n, s);
        fireSimple(n, 'pause');
        settlePlays(s.pending, 'AbortError');
      }
      fireSimple(n, 'ended');
    });
    return;
  }
  if (s.rate < 0 && t <= 0) { freezeMedia(s); mediaEvent(n, s, 'timeupdate'); return; }
  if (K.now() - s.update >= 250) { s.update = K.now(); s.stream?.source.say?.('time', t); mediaEvent(n, s, 'timeupdate'); }
  mediaTick(n, s);
};
// Elements that were taken out of the document stop.
K.mediaRemoved = () => {
  if (playingMedia.size) queueMicrotask(() => { for (const n of [...playingMedia]) if (n[MOVIE].attached && !$.connected(n) && PIP.el !== n) K.pauseMedia(n); });
};
const breakMedia = (n, s) => failMedia(n, s, 3, 'Video decode failed');
const failMedia = (n, s, code, why) => {
  freezeMedia(s);
  releaseDecoder(s);
  playingMedia.delete(n);
  s.error = mediaError(code, why);
  s.stream?.source.say?.('broken');
  s.network = 1;
  settlePlays(s.pending, 'NotSupportedError');
  mediaEvent(n, s, 'error');
};

// ------------------------------------------------------------------ pictures
// Registrations belong to the element and survive resource selection.
// Present only the most recent decoded picture before animation callbacks.
const VIDEO_CALLBACKS = $.symbol('video callbacks');
let videoCallbackId = 0;
const videoPresentations = new Map();
const presentVideos = () => {
  const batch = [...videoPresentations];
  videoPresentations.clear();
  for (const [n,s] of batch) {
    if (!s.movie || s.ready < 1) continue;
    const callbacks = n[VIDEO_CALLBACKS], now = K.now();
    const meta = {width:s.movie.w,height:s.movie.h,mediaTime:s.movie.times[s.index],
      presentationTime:s.presentedAt,expectedDisplayTime:now,presentedFrames:s.presented,
      processingDuration:s.processing};
    for (const [id,callback] of [...callbacks]) {
      if (!callbacks.delete(id)) continue;
      try { callback(now,{...meta}); } catch (e) { reportOf(callback, e); }
      $.checkpoint();
    }
  }
};
const showVideoFrame = (n,s,time) => {
  const {w,h,times,order,place,keys,packet,codec} = s.movie;
  let i = 0, end = times.length;
  while (i+1 < end) {
    const mid = (i+end) >> 1;
    if (times[mid] <= time) i = mid;
    else end = mid;
  }
  if (s.index === i) return true;
  const started = K.now();
  // Seek from a sync sample, decoding what is between without painting it.
  // A paused or evicted decoder can be reconstructed from the same index.
  let start = place[i];
  while (start && !(keys[start] && order[start] <= i)) start--;
  if (!s.decoder || i < s.index || start > s.fed+1) { releaseDecoder(s); s.fed = start-1; }
  // H.264 decoders put pictures in order themselves, so one can come some
  // packets later, or after the last packet.
  const last = place[i]+(codec === 3 ? 32 : 0);
  if (last-s.fed > 640) return false;
  try {
    while (s.fed < last) {
      const j = ++s.fed;
      const result = $.video(j < order.length ? packet(j,!s.decoder) : undefined,s.decoder,w,h,s.pixels?.[0] ?? -1,codec,order[j]+1,i+1);
      if (result === -1 && s.decoder) { s.decoder = 0; return showVideoFrame(n,s,time); }
      if (!result || result === -1) { s.decoder = 0; return false; }
      if (typeof result === 'number') { s.decoder = result; continue; }
      s.decoder = result[1];
      if (result[0] < 0) {
        // The decoder is past it, so it starts again.
        releaseDecoder(s);
        s.pixels = null;
        [,,s.movie.w,s.movie.h] = result;
        if (!s.poster) $.natural(n,s.movie.w,s.movie.h);
        if (s.ready) mediaEvent(n,s,'resize');
        return showVideoFrame(n,s,time);
      }
      s.pixels = result;
      if (!s.poster) { $.showImage(n,result[0]); K.lookAgain?.(n); }
      s.presented++;
      s.presentedAt = K.now();
      s.processing = (s.presentedAt-started)/1000;
      if (n[VIDEO_CALLBACKS]?.size) {
        videoPresentations.set(n,s);
        scheduleFrame();
      }
      s.index = i;
      return true;
    }
  } catch { return false; }
  // A film can leave a picture out. The one before stays.
  s.index = i;
  return !!s.pixels;
};

// ------------------------------------------------------------------ play, pause and seek
const seekMedia = (n, time) => {
  const s = mediaState(n);
  if (s.ready < 1) { s.start = time; return; }
  if (s.stream) {
    time = nearestIn(streamSeekable(s.stream), time);
    if (time === null) return;
  }
  freezeMedia(s);
  s.time = Math.max(0, Math.min(time, s.movie.duration));
  const token = s.seeking = (s.seekId = (s.seekId || 0) + 1), waits = s.stream && s.ready > 2 && !s.paused;
  if (s.stream) s.ready = 1;
  markMedia(n, s);
  mediaTask(n, s, () => {
    fireSimple(n, 'seeking');
    if (s.seeking !== token || !s.movie) return;
    if (s.stream) {
      if (waits) mediaEvent(n, s, 'waiting');
      seekStream(n, s, token);
      return;
    }
    if (s.movie.times && !showVideoFrame(n, s, s.time)) { s.seeking = 0; markMedia(n, s); breakMedia(n, s); return; }
    if (s.paused) restDecoder(s);
    s.started = true;
    K.posterGone(n);
    mediaTask(n, s, () => {
      if (s.seeking !== token) return;
      s.seeking = 0;
      mediaLook(n, s);
      marchCues(n, s);
      fireSimple(n, 'timeupdate');
      fireSimple(n, 'seeked');
      runMedia(n, s);
      startAtEnd(n, s);
    });
  });
};
// Playing at the end is over at once.
const startAtEnd = (n, s) => { if (!s.paused && s.clock === null && s.ready >= 3 && !s.seeking && mediaEnded(n, s)) { s.clock = K.now(); mediaMarch(n, s); } };
// What the element's controls show.
const mediaLook = (n, s) => {
  markMedia(n, s);
  if ($.attr(n, 'controls') !== null) $.mediaLook(n, mediaTime(s), s.movie?.duration < Infinity ? s.movie.duration : -1, (s.ready ? 1 : 0) | (mediaMuted(n) ? 2 : 0) | (s.paused ? 0 : 4));
};
K.controlsShown = n => mediaLook(n, mediaState(n));
// The poster gives way to the video.
K.posterGone = n => {
  const s = n[MOVIE];
  if (!s?.poster) return;
  s.poster = false;
  $.showImage(n, s.pixels[0]);
  K.lookAgain?.(n);
  $.natural(n, s.movie.w, s.movie.h);
};
// What play() asked for has begun.
const notePlaying = (n, s) => {
  const settle = takePlays(s);
  mediaTask(n, s, () => {
    settle(null);
    fireSimple(n, 'playing');
  });
  runMedia(n, s);
};
// A frame's allow attribute can say that nothing plays in it while it isn't
// rendered. That counts for the frames in it as well.
K.playsHidden = () => {
  if (K.stillHidden === undefined) {
    const el = K.frameParent && K.frameParent.elementAt(K.framePlace), allow = el && $.attr(el, 'allow');
    K.stillHidden = !!K.frameParent && (!K.frameParent.playsHidden() || /(?:^|;)\s*media-playback-while-not-visible\s+'none'\s*(?:;|$)/i.test(allow || ''));
  }
  return !K.stillHidden;
};
K.frameRendered = () => {
  const p = K.frameParent, el = p && p.elementAt(K.framePlace);
  // A remote frame has no local embedding element. Its document has
  // no layout boxes while the host suspends rendering.
  if (!el) return !K.inFrame || !!$.rects(document.documentElement).length;
  const size = $.rects(el).length ? $.metrics(el, 1) : null;
  return !!size && size[2] > 0 && size[3] > 0 && $.style(el, 'visibility') === 'visible' && p.frameRendered();
};
K.stillFrames = () => {
  for (const k of K.childFrames()) { k.stillMedia?.(); k.stillFrames?.(); }
};
K.stillMedia = () => {
  if (playingMedia.size && !K.playsHidden() && !K.frameRendered()) for (const n of [...playingMedia]) K.pauseMedia(n);
};
const startPlaying = (n, s) => {
  s.paused = false;
  mediaEvent(n, s, 'play');
  if (s.ready < 3) mediaEvent(n, s, 'waiting');
  else notePlaying(n, s);
};
K.playMedia = n => {
  const s = mediaState(n);
  if (s.error?.code === 4) return Promise.reject(new DOMException(s.error.message, 'NotSupportedError'));
  if (!K.playsHidden() && !K.frameRendered()) return Promise.reject(new DOMException('The frame that this is in does not play while it is hidden.', 'NotAllowedError'));
  const promise = new Promise((resolve, reject) => s.pending.push({ resolve, reject }));
  if (s.network === 0) selectMedia(n);
  s.go?.();
  if (s.ready && mediaEnded(n, s)) seekMedia(n, 0);
  if (s.paused) startPlaying(n, s);
  else if (s.ready >= 3) { const settle = takePlays(s); mediaTask(n, s, () => settle(null)); }
  s.auto = false;
  return promise;
};
K.pauseMedia = n => {
  const s = mediaState(n);
  if (s.network === 0) selectMedia(n);
  s.auto = false;
  if (s.paused) return;
  freezeMedia(s);
  playingMedia.delete(n);
  releaseDecoder(s);
  s.paused = true;
  mediaLook(n, s);
  const settle = takePlays(s);
  mediaTask(n, s, () => {
    fireSimple(n, 'timeupdate');
    fireSimple(n, 'pause');
    settle('AbortError');
  });
};
const setMediaRate = (n, key, v) => {
  const s = mediaState(n);
  if (v !== 0 && (Math.abs(v) < 0.0625 || Math.abs(v) > 16 || v < 0)) fail('NotSupportedError', `The provided playback rate (${v}) is not in the supported playback range.`);
  if (s[key] === v) return;
  if (key === 'rate' && s.clock !== null) { freezeMedia(s); s.rate = v; runMedia(n, s); }
  else s[key] = v;
  mediaEvent(n, s, 'ratechange');
};
const setMediaVolume = (n, key, v) => {
  const s = mediaState(n);
  if ((key === 'muted' ? mediaMuted(n) : s[key]) === v) { s[key] = v; markMedia(n, s); return; }
  s[key] = v;
  mediaLook(n, s);
  queueTask(() => fireSimple(n, 'volumechange'));
};

// ------------------------------------------------------------------ loading
// Selection uses the same range request and cancellation path as other page
// resources.
const forgetMovie = (n, s) => {
  cancelLoad(s.request);
  s.request = 0;
  s.go = null;
  freezeMedia(s);
  releaseDecoder(s);
  playingMedia.delete(n);
  videoPresentations.delete(n);
  if (s.pixels) {
    $.showImage(n, -1);
    $.natural(n, null);
    if ($.attr(n, 'poster')) K.image(n, true);
  }
  const source = s.stream?.source;
  s.movie = s.pixels = s.stream = null;
  s.presented = 0;
  source?.close();
  s.poster = false;
  s.later = null;
  s.index = -1;
  s.ready = s.seeking = 0;
  s.end = undefined;
  s.played = [];
  s.started = false;
};
K.loadMedia = n => {
  const s = mediaState(n), was = s.network;
  s.run++;
  s.selecting = null;
  s.waiting = false;
  for (const { list, how } of s.taken.splice(0)) settlePlays(list, how);
  if (was === 1 || was === 2) mediaEvent(n, s, 'abort');
  if (was) {
    const time = mediaTime(s);
    forgetMovie(n, s);
    mediaEvent(n, s, 'emptied');
    marchCues(n, s);
    if (!s.paused) { s.paused = true; settlePlays(s.pending, 'AbortError'); }
    s.time = 0;
    markMedia(n, s);
    if (time) mediaEvent(n, s, 'timeupdate');
  }
  if (s.rate !== s.baseRate) { s.rate = s.baseRate; mediaEvent(n, s, 'ratechange'); }
  s.error = null;
  s.auto = true;
  selectMedia(n);
};
// With loading=lazy an element and its poster wait until it is near to what is
// shown, and then don't delay the page's load event.
const mediaLazy = n => lc($.attr(n, 'loading') || '') === 'lazy' && K.may('scripts');
let mediaWatch = null;
K.mediaDeferred = n => {
  if (!mediaLazy(n) || mediaState(n).near) return false;
  mediaWatch ??= new IntersectionObserver(l => { for (const e of l) if (e.isIntersecting) { mediaState(e.target).near = true; K.mediaDue(e.target); } }, { rootMargin: '1250px', scrollMargin: '1250px' });
  mediaWatch.observe(n);
  return true;
};
K.mediaDue = n => {
  const s = n[MOVIE];
  if (!s || mediaLazy(n) && !s.near) return;
  mediaWatch?.unobserve(n);
  if ($.attr(n, 'poster')) K.image(n);
  const go = s.later;
  s.later = null;
  go?.();
};
const sourcesOf = n => $.kids(n, true).some(c => $.name(c) === 'source' && $.ns(c) === 0);
// An element came into a document, with what its parser gave it.
K.media = n => {
  if (docOf(n) !== document) return;
  if ($.first(n) && $.kids(n, true).some(c => $.name(c) === 'track')) K.syncTextTracks(n);
  const s = n[MOVIE];
  if (s && $.connected(n) && !s.paused) s.attached = true;
  if (s?.network || $.attr(n, 'src') === null && !sourcesOf(n)) return;
  selectMedia(n);
};
// A source was put into the element.
K.mediaSource = n => {
  const s = mediaState(n);
  if ($.attr(n, 'src') !== null || s.object) return;
  if (s.network === 0) { selectMedia(n); return; }
  if (!s.waiting) return;
  s.waiting = false;
  holdMedia(n, s);
  s.network = 2;
  nextSource(n, s);
};
const selectMedia = n => {
  const s = mediaState(n), token = s.selecting = {}, run = s.run;
  // (Its URL can be revoked right after this.)
  const said = !s.object && $.attr(n, 'src'), source = said ? mediaSourceAt(mediaURL(said, n) || '') : null;
  s.network = 3;
  holdMedia(n, s);
  queueMicrotask(() => {
    if (s.selecting !== token || s.run !== run) return;
    s.selecting = null;
    const src = $.attr(n, 'src');
    if (!s.object && src === null && !sourcesOf(n)) { s.network = 0; letGoMedia(s); return; }
    if (K.mediaDeferred(n)) {
      letGoMedia(s);
      s.later = () => begin();
      return;
    }
    begin();
  });
  const begin = () => {
    const src = $.attr(n, 'src');
    s.network = 2;
    markMedia(n, s);
    mediaTask(n, s, () => { K.honorTracks(n); fireSimple(n, 'loadstart'); });
    const none = () => mediaTask(n, s, () => {
      s.network = 3;
      s.error = mediaError(4, 'MEDIA_ELEMENT_ERROR: ' + (src === '' ? 'Empty src attribute' : 'Format error'));
      forgetMovie(n, s);
      const list = s.pending.splice(0);
      fireSimple(n, 'error');
      settlePlays(list, 'NotSupportedError');
      letGoMedia(s);
    });
    if (s.object?.[HANDLE]) { s.url = ''; attachStream(n, s, farSource(s.object), none); return; }
    if (s.object) { s.url = ''; fetchMedia(n, s, URL.createObjectURL(s.object), none, true); return; }
    if (src === null) {
      s.place = new G.Range();
      s.place.setStart(n, 0);
      nextSource(n, s);
      return;
    }
    const url = src === '' ? null : mediaURL(src, n);
    if (!url) { s.network = 3; none(); return; }
    s.url = url;
    if (source) { if (allowed(n, 'media', url)) attachStream(n, s, source, none); else none(); return; }
    s.dangling = dangles(src);
    // Data that holds no media is known at once.
    if (/^data:(?:text\/|,|;)/i.test(url)) s.network = 3;
    fetchMedia(n, s, url, none);
  };
};
const mediaURL = (src, n) => { const u = resolveURL(src, n); return u ? hrefOf(u) : null; };
// Tries the source after the last one, wherever those before it went.
const nextSource = (n, s) => {
  const run = s.run, kids = $.kids(n, false);
  let c = null;
  for (let i = s.place.startOffset; i < kids.length && !c; i++) if ($.kind(kids[i]) === 1 && $.name(kids[i]) === 'source' && $.ns(kids[i]) === 0) c = kids[i];
  if (!c) { s.network = 3; s.waiting = true; letGoMedia(s); return; }
  s.place.setStartAfter(c);
  s.place.collapse(false);
  const next = () => {
    if ($.parent(c) === n) mediaTask(n, s, () => fireSimple(c, 'error'));
    queueMicrotask(() => { if (s.run === run) nextSource(n, s); });
  };
  const src = $.attr(c, 'src'), type = $.attr(c, 'type'), media = $.attr(c, 'media');
  const url = src ? mediaURL(src, c) : null;
  if (!url || type && !mediaCanPlay(type) || media && !$.media(media)) { next(); return; }
  s.url = url;
  const source = mediaSourceAt(url);
  if (source) { if (allowed(n, 'media', url)) attachStream(n, s, source, next); else next(); return; }
  s.dangling = dangles(src);
  fetchMedia(n, s, url, next);
};
// Where a URL's fragment says to start and stop.
const mediaSpan = url => {
  const plain = t => { try { return decodeURIComponent(t); } catch { return ''; } };
  const m = new URL(url).hash.slice(1).split('&').map(p => /^t=(?:npt:)?([\d:.]*)(?:,([\d:.]+))?$/.exec(plain(p))).findLast(Boolean);
  const time = x => { const v = x ? x.split(':').reduce((t, p) => t * 60 + Number(p), 0) : NaN; return v >= 0 ? v : undefined; };
  const [from, to] = m ? [time(m[1]), time(m[2])] : [];
  return to <= (from ?? 0) ? [] : [from, to];
};
// The bytes of a file that came in parts, without a string of all of it.
const unpackAll = (parts, size) => {
  const all = new Uint8Array(size);
  let at = 0;
  for (const part of parts) { $.unlatin1(part, all.buffer, at); at += part.length; }
  return all;
};
const fetchMedia = (n, s, url, bad, own = false) => {
  const run = s.run;
  const cross = $.attr(n, 'crossorigin');
  const mode = cross === null ? 'no-cors' : 'cors';
  const credentials = cross && lc(cross) === 'use-credentials' ? 'include' : 'same-origin';
  const go = () => {
    s.go = null;
    s.network = 2;
    if (!own && (!allowed(n, 'media', url) || s.dangling && /^http/.test(url))) { bad(); return; }
    const pictures = $.name(n) === 'video', decode = pictures && $.video(), parts = [];
    s.clean = mode === 'cors' || own || url.startsWith('data:') || (K.originHere() !== 'null' && new URL(url).origin === K.originHere());
    let size = 0, total = 0, known = false, tried = 0;
    const stop = () => { cancelLoad(s.request); s.request = 0; };
    s.request = loadURL({ kind: 'media', initiator: $.name(n), url, method: 'GET', headers: [['Range', 'bytes=0-']], body: null, mode, credentials, stream: true, by: n, checked: true }, r => {
      if (s.run !== run || !s.request && known) return;
      if (r.error || r.status >= 400) { known = true; stop(); bad(); return; }
      if ((mode !== 'cors' && r.crossed) || r.opaque) s.clean = false;
      if (r.headers) {
        const said = k => r.headers.find(h => lc(h[0]) === k)?.[1];
        total = Number(/\/(\d+)$/.exec(said('content-range') || '')?.[1] || (r.status === 200 && !said('content-encoding') && said('content-length')) || 0);
      }
      const chunk = r.chunk ?? r.body, whole = r.end || r.body !== undefined;
      if (chunk !== undefined && chunk.length) {
        if (!size) mediaEvent(n, s, 'progress');
        size += chunk.length;
        parts.push(chunk);
      }
      // The start of a sound can say how long it is.
      const early = !whole && total > size && size >= 2 * tried && size > 4096;
      if (!whole && !early && size <= MEDIA_MOST) return;
      let movie = null;
      try {
        tried = size;
        const timingOnly = pictures && $.connected(n) && !$.rects(n).length && K.playsHidden();
        if (early && !decode && pictures && !timingOnly && mayHavePictures(unpack(parts[0]))) throw new TypeError('No decoder');
        if (whole || early && size < 1 << 17) {
          const bytes = unpackAll(parts, size);
          if (timingOnly && whole && mediaKind(bytes) === 'mp4' && !($.videoCodec() & 28) && hasPictures(bytes, 'mp4'))
            movie = videoMP4(bytes, false, true);
          else movie = openMedia(bytes, whole ? 0 : total, pictures);
        }
        if (!movie && size > MEDIA_MOST) throw new TypeError('Too large');
      } catch { known = true; stop(); bad(); return; }
      if (!movie) return;
      known = true;
      if (!whole) stop();
      s.request = 0;
      const [from, to] = mediaSpan(url);
      if (from !== undefined && !s.start) s.start = from;
      s.end = to > (from || 0) ? to : undefined;
      gotMedia(n, s, movie, bad);
    });
  };
  if ($.attr(n, 'preload') !== null && lc($.attr(n, 'preload')) === 'none' && s.paused && $.attr(n, 'autoplay') === null && !(url.startsWith('blob:') && !blobs.has(url))) {
    s.go = go;
    s.network = 1;
    mediaEvent(n, s, 'suspend');
    letGoMedia(s);
  } else go();
};
const gotMedia = (n, s, movie, bad) => {
  s.movie = movie;
  s.time = 0;
  const start = Math.min(s.start, movie.duration);
  if (movie.times) {
    s.poster = !!$.attr(n, 'poster') && n[imageInfo] && (!n[imageInfo].done || n[imageInfo].ok);
    if (!showVideoFrame(n, s, start)) { releaseDecoder(s); s.movie = null; bad(); return; }
    if (s.paused) releaseDecoder(s);
    if (!s.poster || !n[imageInfo].ok) $.natural(n, movie.w, movie.h);
  }
  s.ready = 1;
  mediaEvent(n, s, 'durationchange');
  if (movie.w) mediaEvent(n, s, 'resize');
  mediaEvent(n, s, 'loadedmetadata');
  mediaTask(n, s, () => {
    if (s.start) { seekMedia(n, s.start); s.start = 0; }
    s.ready = 2;
    mediaEvent(n, s, 'loadeddata');
    letGoMedia(s);
    mediaEvent(n, s, 'progress');
    mediaTask(n, s, () => { s.network = 1; fireSimple(n, 'suspend'); });
    K.whenTracksReady(n, s, () => {
      s.ready = 4;
      markMedia(n, s);
      mediaEvent(n, s, 'canplay');
      if (!s.paused) notePlaying(n, s);
      else if (s.auto && $.attr(n, 'autoplay') !== null && (K.playsHidden() || K.frameRendered())) startPlaying(n, s);
      mediaEvent(n, s, 'canplaythrough');
    });
  });
};

// ------------------------------------------------------------------ types
const MEDIA_HOLDS = {
  webm: /^(?:opus|vorbis)$/i, ogg: /^(?:opus|vorbis|flac)$/i, mp4: /^(?:mp4a\.(?:40\.(?:0?[25]|29|42)|6[79b]|69)|mp3|opus|flac)$/i,
  mpeg: /^mp3$/i, mp3: /^mp3$/i, wav: /^1$/, 'x-wav': /^1$/, flac: /^flac$/i, aac: /^$/,
};
// Sound is only timed, so all of it that has a length here will do.
const mediaCanPlay = type => {
  const mime = parseMime(type);
  if (!mime) return '';
  let [kind, form] = mime.essence.split('/');
  if (form === 'x-m4a') form = 'mp4';
  if (kind === 'application' && form === 'ogg') kind = 'audio';
  const holds = kind === 'audio' || kind === 'video' ? MEDIA_HOLDS[form] : undefined;
  if (!holds || kind === 'video' && !['webm', 'mp4', 'ogg'].includes(form)) return '';
  const codecs = mime.params.get('codecs');
  if (!codecs) {
    if (kind === 'video') return form === 'ogg' ? '' : videoCanPlay(mime.essence);
    return ['mpeg', 'mp3', 'flac', 'aac'].includes(form) ? 'probably' : 'maybe';
  }
  let answer = 'probably';
  for (const c of codecs.split(',').map(c => c.trim())) {
    if (holds.test(c)) continue;
    const said = kind === 'video' && form !== 'ogg' ? videoCanPlay(`${mime.essence}; codecs="${c.replace(/["\\]/g, '')}"`) : '';
    if (!said) return '';
    if (said === 'maybe') answer = said;
  }
  return answer;
};

// ------------------------------------------------------------------ what a page sees
const RANGES = $.symbol('time ranges');
class TimeRanges {
  constructor() { illegal(); }
  get length() { return rangesOf(this).length; }
  start(i) { need(1, arguments, "'start' on 'TimeRanges'"); return rangeAt(this, i, 'start')[0]; }
  end(i) { need(1, arguments, "'end' on 'TimeRanges'"); return rangeAt(this, i, 'end')[1]; }
}
tag(TimeRanges, 'TimeRanges');
const rangesOf = t => { if (!t || !t[RANGES]) throw new TypeError('Illegal invocation'); return t[RANGES]; };
const rangeAt = (t, i, what) => {
  const list = rangesOf(t);
  i = toULong(i);
  if (i >= list.length) fail('IndexSizeError', `Failed to execute '${what}' on 'TimeRanges': The index provided (${i}) is greater than or equal to the maximum bound (${list.length}).`);
  return list[i];
};
const timeRanges = list => {
  const joined = [];
  for (const [a, b] of list.slice().sort((x, y) => x[0] - y[0])) {
    const last = joined[joined.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b); else joined.push([a, b]);
  }
  const t = Object.create(TimeRanges.prototype);
  hide(t, RANGES, joined);
  return t;
};
const MEDIA_ERROR = $.symbol('media error');
class MediaError {
  constructor() { illegal(); }
  get code() { if (!this[MEDIA_ERROR]) throw new TypeError('Illegal invocation'); return this[MEDIA_ERROR].code; }
  get message() { if (!this[MEDIA_ERROR]) throw new TypeError('Illegal invocation'); return this[MEDIA_ERROR].message; }
}
tag(MediaError, 'MediaError');
const mediaError = (code, message) => { const e = Object.create(MediaError.prototype); hide(e, MEDIA_ERROR, { code, message }); return e; };
numberConstants(MediaError, ['MEDIA_ERR_ABORTED', 'MEDIA_ERR_NETWORK', 'MEDIA_ERR_DECODE', 'MEDIA_ERR_SRC_NOT_SUPPORTED'], 1);
