// Playing from a media source: the element gets a view of it each time that
// something changes, and from that its readyState, how far its clock may run
// and the pictures there are. `s.stream` is {source, view, run, reach}.
const STREAM_START = 0.125;   // what may be missing before a range
const mediaSourceAt = url => { const i = url.indexOf('#'); return SOURCES.get(i < 0 ? url : url.slice(0, i)); };
const attachStream = (n, s, source, bad) => {
  const stream = { source, view: { ready: false, live: null, ended: false, duration: NaN, ranges: [], runs: [], w: 0, h: 0, pictures: false }, run: null, reach: 0, tracks: false };
  const link = {
    show(view) { if (s.stream === stream) showStream(n, s, view); },
    fail(why) {
      if (s.stream !== stream) return;
      if (s.ready < 1) { bad(); return; }
      failMedia(n, s, why === 'network' ? 2 : 3, why === 'network' ? 'The media source ended with a network error' : 'The media source ended with a decode error');
    },
    time: () => mediaTime(s),
    broken: () => !!s.error,
  };
  if (!source || !(source.open ? source.open(link) : openSource(source, link))) { bad(); return; }
  s.stream = stream;
  s.clean = true;
  s.movie = { duration: NaN, w: 0, h: 0, times: null };
  letGoMedia(s);
};
// The range that the time is in. Something may be missing before it, and more
// of that where the whole stream begins.
const streamSpan = (s, t) => {
  const { view } = s.stream, { ranges } = view;
  return ranges.findLast(([a, b], i) => t >= a - (i ? STREAM_START : 1) && (t < b || view.ended && i === ranges.length - 1 && t >= b)) || null;
};
const streamSeekable = ({ view }) => {
  const { duration, live, ranges } = view, from = ranges.length ? ranges[0][0] : 0, to = rangesEnd(ranges);
  if (duration !== duration) return [];
  if (duration !== Infinity) return [[0, duration]];
  if (live) return [ranges.length ? [Math.min(live[0], from), Math.max(live[1], to)] : live];
  return ranges.length ? [[0, to]] : [];
};
const nearestIn = (list, t) => {
  let best = null;
  for (const [a, b] of list) {
    const x = Math.max(a, Math.min(b, t));
    if (best === null || Math.abs(x - t) < Math.abs(best - t)) best = x;
  }
  return best;
};
// Where the clock has to stop for now. After the last range of a stream that
// is over it goes on to the end.
const reachOf = (s, t) => {
  const { view } = s.stream, span = streamSpan(s, t);
  return !span ? t : Math.max(t, view.ended && span === view.ranges[view.ranges.length - 1] ? view.duration : span[1]);
};
const showStream = (n, s, view) => {
  const { movie, stream } = s, t = mediaTime(s);
  stream.view = view;
  if (movie.duration !== view.duration && (movie.duration === movie.duration || view.duration === view.duration) || s.ready < 1 && view.ready) {
    movie.duration = view.duration;
    mediaEvent(n, s, 'durationchange');
    if (s.ready && t > view.duration) seekMedia(n, view.duration);
  }
  if (s.ready < 1) {
    if (!view.ready) return;
    s.ready = 1;
    if (view.pictures) {
      [movie.w, movie.h] = [view.w, view.h];
      s.poster = !!$.attr(n, 'poster') && n[imageInfo] && (!n[imageInfo].done || n[imageInfo].ok);
      if (!s.poster || !n[imageInfo].ok) $.natural(n, movie.w, movie.h);
      mediaEvent(n, s, 'resize');
    }
    mediaEvent(n, s, 'loadedmetadata');
    K.whenTracksReady(n, s, () => { stream.tracks = true; if (s.stream === stream && s.ready > 1) syncStream(n, s); });
    if (s.start) { const to = s.start; s.start = 0; seekMedia(n, to); }
    // What it can play is found out after that.
    mediaTask(n, s, () => { stream.begun = true; syncStream(n, s); });
  }
  if (stream.begun) syncStream(n, s);
  startAtEnd(n, s);
};
const syncStream = (n, s) => {
  if (s.error || s.ready < 1) return;
  if (s.seeking) { finishStreamSeek(n, s); return; }
  const { stream } = s, t = mediaTime(s), span = streamSpan(s, t);
  stream.reach = reachOf(s, t);
  const now = !span ? (stream.view.ranges.some(r => Math.abs(r[1] - t) < 1e-3) ? 2 : 1) : stream.view.ended ? 4 : span[1] - t < 1e-3 ? 2 : stream.tracks ? 4 : 2;
  // Its first picture, or another one where it stands.
  if (span && s.clock === null && !showStreamFrame(n, s, t)) { breakMedia(n, s); return; }
  if (s.clock !== null) mediaTick(n, s);
  setStreamReady(n, s, now);
};
const setStreamReady = (n, s, now) => {
  const was = s.ready;
  if (was === now) return;
  if (now < 3 && was > 2 && !s.paused && !s.seeking) {
    freezeMedia(s);
    playingMedia.delete(n);
    s.ready = now;
    mediaEvent(n, s, 'timeupdate');
    mediaEvent(n, s, 'waiting');
  }
  s.ready = now;
  markMedia(n, s);
  if (now > 1 && !s.stream.loaded) { s.stream.loaded = true; mediaEvent(n, s, 'loadeddata'); }
  if (now > 2 && was < 3) {
    mediaEvent(n, s, 'canplay');
    if (!s.paused) notePlaying(n, s);
    else if (s.auto && $.attr(n, 'autoplay') !== null && (!K.frameParent || K.playsHidden() || K.frameRendered())) startPlaying(n, s);
    mediaEvent(n, s, 'canplaythrough');
  }
};
// A seek waits until there is something at its time.
const seekStream = (n, s, token) => {
  s.awaits = token;
  s.stream.source.say?.('time', s.time);
  finishStreamSeek(n, s);
};
const finishStreamSeek = (n, s) => {
  const token = s.awaits;
  if (!token || token !== s.seeking || !streamSpan(s, s.time)) return;
  s.awaits = 0;
  if (!showStreamFrame(n, s, s.time)) { s.seeking = 0; breakMedia(n, s); return; }
  if (s.paused) releaseDecoder(s);
  s.started = true;
  K.posterGone(n);
  mediaTask(n, s, () => {
    if (s.seeking !== token) return;
    s.seeking = 0;
    mediaLook(n, s);
    marchCues(n, s);
    // (What it can play again is told after this.)
    syncStream(n, s);
    fireSimple(n, 'timeupdate');
    fireSimple(n, 'seeked');
    if (s.stream) startAtEnd(n, s);
  });
};
// A run as something that pictures can be shown of.
const playRun = ({ made, frames }) => {
  const { times, order, place } = showOrder(frames.map(f => f.hidden ? null : f.shown));
  const packet = (i, restart) => made.codec !== 3 ? frames[i].data.slice().buffer : annexB(frames[i].data, 0, frames[i].data.length, made.prefix, restart ? made.headers : []);
  return { times, order, place, packet, keys: frames.map(f => f.key && (made.codec !== 3 || startsAnew(f.data, 0, f.data.length, made.prefix))) };
};
// The run of pictures for a time becomes what the element shows frames of.
const showStreamFrame = (n, s, time) => {
  const { stream, movie } = s, { runs } = stream.view, run = runs.findLast(r => r.start <= time) || runs[0], was = stream.run;
  if (!run) {
    releaseDecoder(s);
    stream.run = movie.times = null;
    s.index = -1;
    return true;
  }
  if (was !== run) {
    const film = run.film ??= playRun(run);
    // Where the run only got longer, the decoder can go on with it.
    let same = !!s.decoder && was && was.made === run.made && s.fed < was.frames.length;
    for (let j = 0; same && j <= s.fed; j++) same = was.frames[j] === run.frames[j] && was.film.order[j] === film.order[j];
    if (!same) { releaseDecoder(s); s.fed = -1; }
    const seen = was && s.index >= 0 ? run.frames.indexOf(was.frames[was.film.place[s.index]]) : -1;
    s.index = seen < 0 ? -1 : film.order[seen];
    if (movie.made !== run.made) {
      const { codec, w, h } = run.made, other = movie.w !== w || movie.h !== h;
      movie.made = run.made;
      movie.codec = codec;
      s.pixels = null;
      if (other) {
        [movie.w, movie.h] = [w, h];
        if (!s.poster) $.natural(n, w, h);
        mediaEvent(n, s, 'resize');
      }
    }
    Object.assign(movie, film);
    stream.run = run;
  }
  return showVideoFrame(n, s, time);
};
