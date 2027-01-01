// Media that arrives in pieces, for media sources. A reader takes bytes as
// they come and gives what it found in them: {tracks, duration} for the start
// of a stream, and frames. Times are in seconds, those of a frame are
// {track, shown, decoded, length, key, size, data}. Sound is only timed, so
// its bytes aren't kept. `inside` says whether it stopped within a segment.
const streamError = () => { throw new TypeError('Invalid or unsupported media stream'); };
const joinBytes = (a, b) => {
  if (!a.length) return b;
  const all = new Uint8Array(a.length + b.length);
  all.set(a);
  all.set(b, a.length);
  return all;
};
const codecFamily = c => {
  c = lc(c.trim()).split('.')[0];
  return c === 'vp09' ? 'vp9' : c === 'vp08' ? 'vp8' : c;
};

// Fragmented MP4: a moov, then moofs with their media data.
const MP4_PASSED = new Set(['ftyp', 'styp', 'sidx', 'ssix', 'free', 'skip', 'emsg', 'prft', 'pssh', 'uuid', 'meta', 'mfra', 'udta', 'pdin', 'wide', 'bloc', 'mdat']);
const mp4Stream = () => {
  let rest = new Uint8Array(0), tracks = null, queue = [], at = 0;
  // Where `rest` starts, counted from the last moof, and where its data ends.
  let from = 0, until = 0;
  const start = bytes => {
    const reader = mediaBoxes(bytes), { file, boxes, box, u32 } = reader, moov = box(file, 'moov');
    const long = (b, i) => bytes[b.at] ? u32(i) * 4294967296 + u32(i + 4) : u32(i);
    const header = box(moov, 'mvhd', 20), second = u32(header.at + (bytes[header.at] ? 20 : 12));
    const mvex = boxes(moov, 'mvex')[0], mehd = mvex && boxes(mvex, 'mehd')[0];
    const whole = mehd ? long(mehd, mehd.at + 4) : long(header, header.at + (bytes[header.at] ? 24 : 16));
    tracks = new Map();
    for (const trak of boxes(moov, 'trak')) {
      const mdia = box(trak, 'mdia'), kind = u32(box(mdia, 'hdlr', 12).at + 8);
      if (kind !== 0x76696465 && kind !== 0x736f756e) continue;
      const tkhd = box(trak, 'tkhd', 24), id = u32(tkhd.at + (bytes[tkhd.at] ? 20 : 12)), mdhd = box(mdia, 'mdhd', 20);
      const scale = u32(mdhd.at + (bytes[mdhd.at] ? 20 : 12)), table = box(box(mdia, 'minf'), 'stbl'), desc = box(table, 'stsd', 16);
      if (!scale) streamError();
      let codec = codecFamily(ascii(bytes, desc.at + 12, 4)), made = null;
      if (kind === 0x76696465) made = videoEntry(bytes, reader, table);
      else if (!['mp4a', 'opus', 'flac', 'iamf'].includes(codec)) streamError();
      // An edit list can start the track later, or leave out its beginning.
      let shift = 0;
      const edits = boxes(trak, 'edts').flatMap(b => boxes(b, 'elst'))[0];
      if (edits) {
        const v = bytes[edits.at] === 1, step = v ? 20 : 12;
        for (let i = 0; i < Math.min(u32(edits.at + 4), 4) && edits.at + 8 + step * (i + 1) <= edits.end; i++) {
          const e = edits.at + 8 + step * i, skip = v ? (u32(e + 8) | 0) * 4294967296 + u32(e + 12) : u32(e + 4) | 0;
          if (skip >= 0) { shift -= skip / scale; break; }
          if (second) shift += (v ? u32(e) * 4294967296 + u32(e + 4) : u32(e)) / second;
        }
      }
      const usual = mvex && boxes(mvex, 'trex').find(b => b.at + 24 <= b.end && u32(b.at + 4) === id);
      tracks.set(id, { id, video: !!made, codec, made, scale, shift, clock: 0, usual: [12, 16, 20].map(i => usual ? u32(usual.at + i) : 0) });
    }
    if (!tracks.size) streamError();
    return { tracks: [...tracks.values()], duration: whole && second && whole !== 4294967295 ? whole / second : Infinity };
  };
  const segment = bytes => {
    const { file, boxes, box, u32, check } = mediaBoxes(bytes), moof = box(file, 'moof'), size = bytes.length;
    let budget = 1e5, after = 0;
    queue = [];
    at = 0;
    for (const traf of boxes(moof, 'traf')) {
      const head = box(traf, 'tfhd', 8), said = u32(head.at) & 0xffffff, track = tracks.get(u32(head.at + 4));
      let p = head.at + 8;
      const next = () => { check(p + 4 <= head.end); p += 4; return u32(p - 4); };
      check(!(said & 1)); // places in the whole file
      if (said & 2) next();
      const usually = [8, 16, 32].map((bit, i) => said & bit ? next() : track ? track.usual[i] : 0);
      const base = said & 0x20000 ? 0 : after, when = boxes(traf, 'tfdt')[0];
      if (when && track) {
        check(when.at + (bytes[when.at] ? 12 : 8) <= when.end);
        track.clock = bytes[when.at] ? u32(when.at + 4) * 4294967296 + u32(when.at + 8) : u32(when.at + 4);
      }
      let data = base;
      for (const run of boxes(traf, 'trun')) {
        check(run.at + 8 <= run.end);
        const has = u32(run.at), n = u32(run.at + 4);
        let q = run.at + 8;
        const take = () => { check(q + 4 <= run.end); q += 4; return u32(q - 4); };
        if (has & 1) data = base + (take() | 0);
        const first = has & 4 ? take() : null;
        check((budget -= n) >= 0);
        for (let i = 0; i < n; i++) {
          const length = has & 256 ? take() : usually[0], bytes = has & 512 ? take() : usually[1];
          const flags = has & 1024 ? take() : i === 0 && first !== null ? first : usually[2], later = has & 2048 ? take() | 0 : 0;
          if (track) {
            check(bytes <= 4194304 && data >= size);
            queue.push({ track, at: data, size: bytes, shown: (track.clock + later) / track.scale + track.shift, decoded: track.clock / track.scale + track.shift, length: length / track.scale, key: !track.video || !(flags & 65536) });
            track.clock += length;
          }
          data += bytes;
        }
      }
      after = data;
    }
    queue.sort((a, b) => a.at - b.at);
  };
  const reader = {
    get pending() { return rest.length; },
    get inside() { return at < queue.length || until > from; },
    read(bytes, out) {
      rest = joinBytes(rest, bytes);
      let p = 0;
      const done = () => { rest = rest.slice(p); from += p; };
      for (;;) {
        // What is there of the data that the last moof tells of.
        for (; at < queue.length; at++) {
          const s = queue[at], i = s.at - from, video = s.track.made;
          if (i < p) streamError();
          if (i + s.size > rest.length) break;
          // (The boxes between a moof and its data.)
          if (s.at < until) out.push({ track: s.track, shown: s.shown, decoded: s.decoded, length: s.length, key: s.key, size: s.size, data: video ? rest.slice(i, i + s.size) : null });
          else break;
        }
        if (until > from + p) {
          const end = Math.min(rest.length, until - from), next = at < queue.length ? queue[at].at - from : Infinity;
          p = Math.max(p, Math.min(end, next));
          if (from + p < until) { done(); return; }
        }
        if (p + 8 > rest.length) { done(); return; }
        const view = new DataView(rest.buffer, rest.byteOffset, rest.byteLength), name = ascii(rest, p + 4, 4);
        let size = view.getUint32(p), head = 8;
        if (name !== 'moov' && name !== 'moof' && !MP4_PASSED.has(name)) streamError();
        if (size === 1) {
          if (p + 16 > rest.length) { done(); return; }
          size = view.getUint32(p + 8) * 4294967296 + view.getUint32(p + 12);
          head = 16;
        }
        if (size < head) streamError();
        if (name === 'mdat') {
          until = from + p + size;
          p += head;
          continue;
        }
        if (p + size > rest.length) { if (size > 1 << 26) streamError(); done(); return; }
        if (name === 'moov') { queue = []; at = 0; out.push(start(rest.slice(p, p + size))); }
        else if (name === 'moof') {
          if (!tracks || at < queue.length) streamError();
          segment(rest.slice(p, p + size));
          rest = rest.slice(p);
          p = from = until = 0;
        }
        p += size;
      }
    },
    reset() { rest = new Uint8Array(0); queue = []; at = from = until = 0; },
  };
  return reader;
};

// WebM: its header, then clusters of blocks, whose lengths may be unknown.
const WEBM_CODECS = { V_VP8: 1, V_VP9: 2, V_AV1: 4, A_VORBIS: 0, A_OPUS: 0 };
const webmStream = () => {
  let rest = new Uint8Array(0), at = 0, tracks = null, unit = 1e-3, duration = Infinity, header = false;
  let cluster = null; // {end, time}
  const reset = () => { rest = new Uint8Array(0); at = 0; cluster = null; header = false; if (tracks) for (const t of tracks.values()) t.held = null; };
  // An id or a size, or null while more of it is needed. -1 is unknown.
  const vint = (i, id) => {
    if (i >= rest.length) return null;
    let bit = 128, n = 1;
    if (!rest[i]) streamError();
    while (!(rest[i] & bit)) { bit >>= 1; n++; }
    if (id && n > 4) streamError();
    if (i + n > rest.length) return null;
    let v = id ? rest[i] : rest[i] & (bit - 1), ones = !id && v === bit - 1;
    for (let k = 1; k < n; k++) { v = v * 256 + rest[i + k]; ones &&= rest[i + k] === 255; }
    return [ones ? -1 : v, i + n];
  };
  const uint = e => { let v = 0; if (e.end - e.at > 8) streamError(); for (let i = e.at; i < e.end; i++) v = v * 256 + rest[i]; return v; };
  const kids = e => {
    const list = [];
    for (let p = e.at; p < e.end;) {
      const id = vint(p, true), size = id && vint(id[1], false);
      if (!size || size[0] < 0 || size[1] + size[0] > e.end || list.length > 1e5) streamError();
      list.push({ id: id[0], at: size[1], end: p = size[1] + size[0] });
    }
    return list;
  };
  const find = (list, id) => list.find(e => e.id === id);
  const field = (list, id) => find(list, id) || streamError();
  const float = e => { const v = new DataView(rest.buffer, rest.byteOffset + e.at, e.end - e.at); return e.end - e.at === 4 ? v.getFloat32(0) : e.end - e.at === 8 ? v.getFloat64(0) : streamError(); };
  const start = e => {
    tracks = new Map();
    for (const entry of kids(e)) {
      if (entry.id !== 0xae) continue;
      const list = kids(entry), kind = uint(field(list, 0x83)), id = uint(field(list, 0xd7));
      if (kind !== 1 && kind !== 2) continue;
      const name = ascii(rest, field(list, 0x86).at, field(list, 0x86).end - field(list, 0x86).at).replace(/\0+$/, ''), codec = WEBM_CODECS[name];
      if (!Object.hasOwn(WEBM_CODECS, name) || (kind === 1) !== name.startsWith('V_') || find(list, 0x6d80)) streamError();
      let made = null;
      if (kind === 1) {
        const video = kids(field(list, 0xe0)), w = uint(field(video, 0xb0)), h = uint(field(video, 0xba));
        if (!($.videoCodec() & 1 << codec) || !w || !h || w > 2048 || h > 2048) streamError();
        const head = codec === 4 && find(list, 0x63a2);
        made = { codec, w, h, prefix: 0, headers: head && head.end > head.at + 4 ? [rest.slice(head.at + 4, head.end)] : [] };
      }
      const each = find(list, 0x23e383);
      tracks.set(id, { id, video: kind === 1, codec: lc(name.slice(2)), made, each: each ? Math.floor(uint(each) / 1e9 / unit + 1e-6) * unit : 0, usual: 0, held: null });
    }
    if (!tracks.size) streamError();
    return { tracks: [...tracks.values()], duration };
  };
  const give = (t, length, out) => {
    const f = t.held;
    t.held = null;
    f.length = length;
    t.usual = t.video ? length : Math.max(t.usual, length);
    out.push(f);
  };
  // A block lasts until the next one of its track. The last is as long as the
  // one before it, or for sound as the longest.
  const endCluster = out => {
    for (const t of tracks.values()) if (t.held) give(t, t.each || t.usual || (t.video ? 0.063 : 0.023), out);
    cluster = null;
  };
  const block = (e, group, out) => {
    const id = vint(e.at, false), track = id && id[0] > 0 && tracks.get(id[0]);
    if (cluster.time === null || !id || id[0] <= 0) streamError();
    if (!track) return;
    const p = id[1], flags = rest[p + 2], first = p + 3;
    if (first > e.end || track.video && flags & 6) streamError();
    const time = (cluster.time + ((rest[p] << 8 | rest[p + 1]) << 16 >> 16)) * unit;
    if (track.held) {
      if (time < track.held.shown) streamError();
      give(track, time - track.held.shown, out);
    }
    const frame = { track, shown: time, decoded: time, length: 0, key: !track.video || (group ? !find(group, 0xfb) : !!(flags & 128)), size: e.end - first, hidden: !!(flags & 8), data: track.video ? rest.slice(first, e.end) : null };
    const said = group && find(group, 0x9b);
    track.held = frame;
    if (said || track.each) give(track, said ? uint(said) * unit : track.each, out);
  };
  const read = (bytes, out) => {
    rest = joinBytes(rest.slice(at), bytes);
    // (Places are counted from where `rest` starts now.)
    if (cluster && cluster.end !== Infinity) cluster.end -= at;
    at = 0;
    for (;;) {
      if (cluster && at >= cluster.end) endCluster(out);
      const id = vint(at, true), size = id && vint(id[1], false);
      if (!size) return;
      const e = { id: id[0], at: size[1], end: size[1] + size[0] }, whole = size[0] >= 0;
      if (!header) {
        if (e.id !== 0x1a45dfa3 || !whole) streamError();
      }
      if (cluster && cluster.end === Infinity && e.id >= 0x10000000) endCluster(out);
      if (e.id === 0x18538067) { if (!header) streamError(); at = e.at; continue; }
      if (e.id === 0x1f43b675) {
        if (!tracks || cluster) streamError();
        cluster = { end: whole ? e.end : Infinity, time: null };
        at = e.at;
        continue;
      }
      if (!whole || size[0] > 1 << 26) streamError();
      if (e.end > rest.length) return;
      if (e.id === 0x1a45dfa3) {
        if (cluster || !['webm', 'matroska'].includes(ascii(rest, field(kids(e), 0x4282).at, 8).replace(/[^a-z].*$/s, ''))) streamError();
        header = true;
      } else if (cluster) {
        if (e.id === 0xe7) cluster.time = uint(e);
        else if (e.id === 0xa3) block(e, null, out);
        else if (e.id === 0xa0) { const list = kids(e); block(field(list, 0xa1), list, out); }
        else if (e.id >= 0x10000000) streamError();
      } else if (e.id === 0x1549a966) {
        const list = kids(e), scale = find(list, 0x2ad7b1), long = find(list, 0x4489);
        unit = (scale ? uint(scale) : 1000000) / 1e9;
        // (In whole milliseconds, as Chromium has it.)
        duration = long ? Math.round(float(long) * unit * 1e6) / 1e6 : Infinity;
      } else if (e.id === 0x1654ae6b) out.push(start(e));
      else if (![0x114d9b74, 0xec, 0xbf, 0x1c53bb6b, 0x1254c367, 0x1043a770, 0x1941a469].includes(e.id)) streamError();
      at = e.end;
    }
  };
  return {
    get pending() { return rest.length - at; },
    get inside() { return !!cluster; },
    read, reset,
  };
};

// Sound without a container: each frame follows the one before it.
const frameStream = mp3 => {
  let rest = new Uint8Array(0), said = '';
  const track = { id: 1, video: false, codec: mp3 ? 'mp3' : 'aac', made: null };
  const one = p => {
    if (mp3) { const f = mp3Frame(rest, p); return f && { size: f.size, length: f.samples / f.hz, hz: f.hz, tells: 4 + f.side }; }
    if (rest[p] !== 255 || (rest[p + 1] & 0xf6) !== 0xf0) return null;
    const hz = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350][rest[p + 2] >> 2 & 15];
    const size = (rest[p + 3] & 3) << 11 | rest[p + 4] << 3 | rest[p + 5] >> 5;
    return hz && size >= 7 ? { size, length: ((rest[p + 6] & 3) + 1) * 1024 / hz, hz } : null;
  };
  return {
    get pending() { return rest.length; },
    get inside() { return rest.length > 1 && rest[0] === 255 && (rest[1] & 0xe0) === 0xe0; },
    reset() { rest = new Uint8Array(0); },
    read(bytes, out) {
      rest = joinBytes(rest, bytes);
      let p = 0;
      const left = () => rest.length - p;
      while (left() > 0) {
        const mark = ascii(rest, p, Math.min(4, left()));
        // What isn't sound: tags at the start and the end, and a server's answer.
        if ('ID3'.startsWith(mark.slice(0, 3))) {
          if (left() < 10) break;
          const size = 10 + ((rest[p + 6] & 127) << 21 | (rest[p + 7] & 127) << 14 | (rest[p + 8] & 127) << 7 | rest[p + 9] & 127);
          if (left() < size) break;
          p += size;
          continue;
        }
        if ('TAG'.startsWith(mark.slice(0, 3))) { if (left() < 128) break; p += 128; continue; }
        if ('ICY '.startsWith(mark)) {
          let e = p;
          while (e + 4 <= rest.length && ascii(rest, e, 4) !== '\r\n\r\n') e++;
          if (e - p > 4096) streamError();
          if (e + 4 > rest.length) break;
          p = e + 4;
          continue;
        }
        if (left() < 7) break;
        const f = one(p) || streamError();
        if (left() < f.size) break;
        // A frame that says how many there are has no sound.
        if (f.tells && p + f.tells + 4 <= rest.length && /^(?:Xing|Info)$/.test(ascii(rest, p + f.tells, 4))) { p += f.size; continue; }
        // (The start says what follows. It comes again when that changes.)
        if (said !== String(f.hz)) { said = String(f.hz); out.push({ tracks: [track], duration: Infinity }); }
        out.push({ track, shown: 0, decoded: 0, length: f.length, key: true, size: f.size, data: null });
        p += f.size;
      }
      rest = rest.slice(p);
    },
  };
};

// What a type is read with, and the kinds of codecs it names, or null.
const streamType = type => {
  const mime = parseMime(type);
  if (!mime) return null;
  const e = mime.essence, codecs = (mime.params.get('codecs') || '').split(',').map(c => c.trim());
  if (e === 'audio/mpeg' || e === 'audio/aac') return mime.params.get('codecs') ? null : { reader: () => frameStream(e === 'audio/mpeg'), codecs: null, generates: true };
  const m = /^(audio|video)\/(mp4|webm)$/.exec(e);
  if (!m || !codecs[0]) return null;
  for (const c of codecs) {
    if ((m[2] === 'webm' ? /^(?:opus|vorbis)$/i : /^(?:mp4a\.(?:40\.0?(?:2|5|29|42)|6[67])|opus|flac|iamf\.\d{3}\.\d{3}\.(?:opus|mp4a\.40\.2|flac|ipcm))$/i).test(c)) continue;
    if (m[1] === 'audio') return null;
    const made = m[2] === 'mp4' ? /^avc1\.(?:42|4d|64)[0-9a-f]{4}$/i.test(c) ? 3 : 0 : c === 'vp8' ? 1 : c === 'vp9' ? 2 : 0;
    const kind = made || (/^vp09\.00\.\d{2}\.08(?:\.|$)/.test(c) ? 2 : AV1_FILMS.test(c) ? 4 : 0);
    if (!kind || !$.video() || !($.videoCodec() & 1 << kind)) return null;
  }
  return { reader: m[2] === 'mp4' ? mp4Stream : webmStream, codecs: codecs.map(codecFamily), generates: false };
};
