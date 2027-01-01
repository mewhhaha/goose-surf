// Local MP4 with AVC, VP9 or AV1. Keep one compressed copy and
// index samples both by when they are decoded and by when they are shown.
const mediaBoxes = bytes => {
  const view = new DataView(bytes.buffer);
  const u32 = at => view.getUint32(at), u16 = at => view.getUint16(at);
  const check = valid => { if (!valid) throw new TypeError('Invalid or unsupported MP4'); };
  const boxes = (parent, name, skip = 0) => {
    const found = [];
    let i = parent.at + skip;
    for (let count = 0; i < parent.end; count++) {
      check(count < 4096 && i + 8 <= parent.end);
      let size = u32(i), at = i + 8;
      if (size === 1) {
        check(at + 8 <= parent.end && u32(at) === 0);
        size = u32(at+4);
        at += 8;
      } else if (size === 0) size = parent.end-i;
      const end = i + size;
      check(end >= at && end <= parent.end);
      if (String.fromCharCode(bytes[i+4],bytes[i+5],bytes[i+6],bytes[i+7]) === name)
        found.push({at,end,start:i});
      i = end;
    }
    return found;
  };
  const box = (parent,name,min = 0,skip = 0) => {
    const b = boxes(parent,name,skip)[0];
    check(b && b.at + min <= b.end);
    return b;
  };
  const file = {at:0,end:bytes.length};
  return {file,boxes,box,u16,u32,check};
};
// When pictures are shown, from the times of those stored one after another:
// the times in order, and the place of each on the screen and in the file.
// Pictures without a time are never shown.
const showOrder = shown => {
  const n = shown.length;
  const place = [];
  const order = new Array(n);
  let ordered = true, prev = -Infinity;
  for (let i = 0; i < n; i++) {
    order[i] = -1;
    const t = shown[i];
    if (t !== null) {
      if (t < prev) ordered = false;
      prev = t;
      place.push(i);
    }
  }
  if (!ordered) place.sort((a, b) => shown[a] - shown[b] || a - b);
  const m = place.length;
  const times = new Array(m);
  for (let i = 0; i < m; i++) {
    const d = place[i];
    order[d] = i;
    times[i] = shown[d];
  }
  return { times, order, place };
};
// What a track's pictures are made with, from its sample table. H.264 has
// parameter sets apart from the pictures, and lengths before each part. AV1
// films may have their sequence header only there.
const videoEntry = (bytes, {box,u16,u32,check}, table, timingOnly = false) => {
  const desc = box(table,'stsd',8);
  check(u32(desc.at+4) === 1);
  const name = String.fromCharCode(...bytes.subarray(desc.at+12,desc.at+16));
  const codec = name === 'vp09' ? 2 : name === 'av01' ? 4 : name === 'avc1' ? 3 : 0;
  check(codec && (timingOnly || $.videoCodec() & (1<<codec)));
  const sample = box(desc,name,78,8);
  const w = u16(sample.at+24), h = u16(sample.at+26);
  check(w && h && w <= 2048 && h <= 2048);
  const headers = [];
  let prefix = 0;
  if (codec !== 3) {
    const config = box(sample,codec === 2 ? 'vpcC' : 'av1C',4,78);
    if (codec === 4) {
      check(bytes[config.at] === 0x81);
      if (config.end > config.at+4) headers.push(bytes.subarray(config.at+4,config.end));
    }
  } else {
    const config = box(sample,'avcC',7,78);
    check(bytes[config.at] === 1 && [66,77,100].includes(bytes[config.at+1]));
    prefix = 1 + (bytes[config.at+4] & 3);
    let pos = config.at+5;
    for (const mask of [31,255]) {
      check(pos < config.end);
      const count = bytes[pos++] & mask;
      check(count);
      for (let j = 0; j < count; j++) {
        const n = u16(pos);
        pos += 2;
        check(n && pos+n <= config.end);
        headers.push(bytes.subarray(pos,pos+n));
        pos += n;
      }
    }
  }
  return {codec,w,h,prefix,headers};
};
// Whether an H.264 sample starts anew: its first picture data says so.
const startsAnew = (bytes, at, end, prefix) => {
  while (at+prefix < end) {
    let n = 0;
    for (let j = 0; j < prefix; j++) n = n*256 + bytes[at++];
    const kind = bytes[at] & 31;
    if (kind && kind <= 5) return kind === 5;
    at += n;
  }
  return false;
};
// A sample as Annex B, with the parameter sets where the decoder starts,
// including after a backward seek.
const annexB = (bytes, at, end, prefix, headers) => {
  const parts = headers.slice();
  const check = valid => { if (!valid) throw new TypeError('Invalid or unsupported MP4'); };
  while (at < end) {
    check(parts.length < 4096 && at+prefix <= end);
    let n = 0;
    for (let j = 0; j < prefix; j++) n = n*256 + bytes[at++];
    check(n && at+n <= end);
    parts.push(bytes.subarray(at,at+n));
    at += n;
  }
  const size = parts.reduce((n,p) => n+p.length+4,0);
  check(size <= 4194304);
  const data = new Uint8Array(size);
  at = 0;
  for (const part of parts) {
    data[at+3] = 1;
    data.set(part,at+4);
    at += 4+part.length;
  }
  return data.buffer;
};
// What the decoder gets for a picture, `headers` only where it starts.
const filmPacket = (codec, bytes, at, end, prefix, headers) => {
  if (codec === 3) return annexB(bytes,at,end,prefix,headers);
  if (!headers.length) return bytes.slice(at,end).buffer;
  const [head] = headers, data = new Uint8Array(head.length+end-at);
  data.set(head);
  data.set(bytes.subarray(at,end),head.length);
  return data.buffer;
};
const videoMP4 = (bytes, picture = false, timingOnly = false) => {
  const reader = mediaBoxes(bytes), {file,boxes,box,u32,check} = reader;
  const media = boxes(file,'mdat');
  check(media.length && media.length <= 64);
  const tracks = boxes(box(file,'moov'),'trak');
  const trak = tracks.find(t => u32(box(box(t,'mdia'),'hdlr',12).at+8) === (picture ? 0x70696374 : 0x76696465));
  check(trak);
  const mdia = box(trak,'mdia');
  const mdhd = box(mdia,'mdhd',20);
  check(bytes[mdhd.at] === 0);
  const scale = u32(mdhd.at+12);
  const table = box(box(mdia,'minf'),'stbl');
  check(scale);
  const {codec,w,h,prefix,headers} = videoEntry(bytes,reader,table,timingOnly);

  const MOST = 36000;
  const offsets = [], sizes = [], shown = [], keys = [];
  let ticks = 0, until = 0, last = 0;
  // Each run of samples lies in one piece of media data.
  const add = (at,size,time,key) => {
    check(offsets.length < MOST && size > prefix && size <= 4194304 && at+size <= bytes.length);
    offsets.push(at);
    sizes.push(size);
    shown.push(time);
    keys.push(key);
  };
  const inside = (at,end) => check(media.some(b => b.at <= at && end <= b.end));
  const i32 = at => u32(at) | 0;
  const sz = box(table,'stsz',12);
  const fixed = u32(sz.at+4), count = u32(sz.at+8);
  check(count <= MOST && (fixed || sz.at+12+4*count <= sz.end));
  if (count) {
    const rows = (name, stride) => {
      const b = box(table,name,8), n = u32(b.at+4);
      check(n && n <= count && b.at+8+n*stride <= b.end);
      return Array.from({length:n},(_,i) => b.at+8+stride*i);
    };
    // Runs of the same number, for each sample.
    const each = (name, value) => {
      const list = [];
      for (const at of rows(name,8)) {
        const n = u32(at);
        check(n && list.length+n <= count);
        for (let i = 0; i < n; i++) list.push(value(at+4));
      }
      check(list.length === count);
      return list;
    };
    const lengths = each('stts',u32), later = boxes(table,'ctts').length ? each('ctts',i32) : null;
    const sync = boxes(table,'stss').length ? new Set(rows('stss',4).map(u32)) : null;
    const chunks = rows('stco',4), mapping = rows('stsc',12);
    let frame = 0, row = 0;
    check(u32(mapping[0]) === 1);
    for (let i = 0; i < chunks.length; i++) {
      if (row+1 < mapping.length && i+1 === u32(mapping[row+1])) row++;
      const n = u32(mapping[row]+4), from = u32(chunks[i]);
      check(n && frame+n <= count && u32(mapping[row]+8) === 1);
      let at = from;
      for (let j = 0; j < n; j++,frame++) {
        const size = fixed || u32(sz.at+12+4*frame);
        add(at,size,ticks+(later ? later[frame] : 0),!sync || sync.has(frame+1));
        ticks += lengths[frame];
        at += size;
      }
      inside(from,at);
    }
    check(frame === count && row+1 === mapping.length);
  }
  // Films that are written while they are made come in fragments.
  const extends_ = boxes(box(file,'moov'),'mvex')[0];
  if (extends_) {
    const trackId = t => { const b = box(t,'tkhd',24); return u32(b.at+(bytes[b.at] ? 20 : 12)); };
    const own = trackId(trak), scales = new Map(), clocks = new Map([[own,ticks]]);
    for (const t of tracks) {
      const b = box(box(t,'mdia'),'mdhd',24);
      scales.set(trackId(t),u32(b.at+(bytes[b.at] ? 20 : 12)));
    }
    let budget = 1e6;
    for (const moof of boxes(file,'moof')) for (const traf of boxes(moof,'traf')) {
      const head = box(traf,'tfhd',8), said = u32(head.at) & 0xffffff;
      const id = u32(head.at+4), rate = scales.get(id);
      if (!rate) continue;
      const usual = boxes(extends_,'trex').find(b => b.at+24 <= b.end && u32(b.at+4) === id);
      // The other tracks only tell how long the film is.
      let clock = clocks.get(id) ?? 0;
      let p = head.at+8;
      const next = () => { check(p+4 <= head.end); p += 4; return u32(p-4); };
      let base = moof.start;
      if (said & 1) { check(next() === 0); base = next(); }
      if (said & 2) next();
      const usually = [8,16,32].map((bit,i) => said & bit ? next() : usual ? u32(usual.at+12+4*i) : 0);
      const at = boxes(traf,'tfdt')[0];
      if (at) {
        check(at.at+8 <= at.end);
        clock = u32(at.at+4);
        if (bytes[at.at]) { check(at.at+12 <= at.end); clock = clock*2**32+u32(at.at+8); }
      }
      let data = base;
      for (const run of boxes(traf,'trun')) {
        check(run.at+8 <= run.end);
        const has = u32(run.at), n = u32(run.at+4);
        let q = run.at+8;
        const take = () => { check(q+4 <= run.end); q += 4; return u32(q-4); };
        if (has & 1) data = base+(take()|0);
        const first = has & 4 ? take() : null, from = data;
        check((budget -= n) >= 0);
        for (let i = 0; i < n; i++) {
          const length = has & 256 ? take() : usually[0], size = has & 512 ? take() : usually[1];
          const flags = has & 1024 ? take() : i === 0 && first !== null ? first : usually[2];
          const time = clock+(has & 2048 ? take()|0 : 0);
          if (id === own) add(data,size,time,!(flags & 65536));
          clock += length;
          if (id === own) last = Math.max(last,time+length);
          else until = Math.max(until,(time+length)/rate);
          data += size;
        }
        if (n && id === own) inside(from,data);
      }
      clocks.set(id,clock);
    }
  }
  check(offsets.length && keys[0]);
  // Encoders that store pictures out of order start showing them late, and
  // an edit list takes that back.
  let early = 0;
  const header = box(box(file,'moov'),'mvhd',20), second = u32(header.at+12);
  // The film goes on until its last track ends.
  if (!extends_ && second && !bytes[header.at] && u32(header.at+16) !== 0xffffffff) until = u32(header.at+16)/second;
  const edits = boxes(trak,'edts').flatMap(b => boxes(b,'elst'))[0];
  if (edits && edits.at+8 <= edits.end && bytes[edits.at] === 0) {
    for (let i = 0; i < Math.min(u32(edits.at+4),4) && edits.at+20+12*i <= edits.end; i++) {
      const from = i32(edits.at+12+12*i);
      if (from >= 0) { early += from; break; }
      if (second) early -= u32(edits.at+8+12*i)/second*scale;
    }
  }
  if (last) until = Math.max(until,(last-early)/scale);
  // Non-rendered media can run its clock without decoding pixels, when
  // there is no decoder for this film.
  // Validate the container, sample ranges and times before accepting it.
  if (timingOnly && !($.videoCodec() & (1<<codec))) {
    check(shown.length && (until || ticks) > 0);
    return {w,h,times:null,duration:until || ticks/scale};
  }
  const {times,order,place} = showOrder(shown.map(t => (t-early)/scale));
  // Pictures that go on without the ones before are marked as well, but
  // decoding can't start at them.
  if (codec === 3) for (let i = 1; i < keys.length; i++) if (keys[i]) keys[i] = startsAnew(bytes,offsets[i],offsets[i]+sizes[i],prefix);

  const packet = (i,restart) => filmPacket(codec,bytes,offsets[i],offsets[i]+sizes[i],prefix,restart ? headers : []);
  return {w,h,times,order,place,keys,duration:until || ticks/scale,packet,codec};
};

// Seekable WebM with at most one visible picture per block. Keep offsets into
// the response, just as for MP4. Only descend into known containers.
let webmNext = 0;
let webmBudget = 0;
// Each element of a file takes one off. Films of many hours stay below this.
const WEBM_MOST = 1000000;
const WEBM_VINT_UNKNOWN = [0, 0x7f, 0x3fff, 0x1fffff, 0x0fffffff, 0x07ffffffff, 0x03ffffffffff, 0x01ffffffffffff];
const webmCheck = valid => { if (!valid) throw new TypeError('Invalid or unsupported WebM'); };
// EBML IDs retain the leading length bit, sizes and track numbers do not.
// Writes the byte offset after the VINT into webmNext to avoid per-element array allocation.
const webmVint = (bytes, at, end, isId) => {
  if (at >= end) throw new TypeError('Invalid or unsupported WebM');
  const b0 = bytes[at];
  if (b0 === 0) throw new TypeError('Invalid or unsupported WebM');
  if (b0 >= 128) {
    webmNext = at + 1;
    if (isId) return b0;
    const v = b0 & 127;
    return v === 127 ? -1 : v;
  }
  let bit = 64, n = 2;
  while ((b0 & bit) === 0) { bit >>= 1; n++; }
  if ((isId && n > 4) || at + n > end) throw new TypeError('Invalid or unsupported WebM');
  let value = isId ? b0 : (b0 & (bit - 1));
  for (let i = 1; i < n; i++) value = value * 256 + bytes[at + i];
  // The eight-byte sentinel has 56 payload bits. Comparing rounded
  // numbers would mistake nearby finite sizes for an open-ended segment.
  if (n === 8 && value > Number.MAX_SAFE_INTEGER) {
    for (let i = 1; i < n; i++) webmCheck(bytes[at + i] === 255);
    value = -1;
  } else if (!isId && value === WEBM_VINT_UNKNOWN[n]) value = -1;
  if (!Number.isSafeInteger(value)) throw new TypeError('Invalid or unsupported WebM');
  webmNext = at + n;
  return value;
};
const webmChildren = (bytes, start, end) => {
  const list = [];
  for (let p = start; p < end;) {
    if (--webmBudget < 0) throw new TypeError('Invalid or unsupported WebM');
    const id = webmVint(bytes, p, end, true);
    const q = webmNext;
    const size = webmVint(bytes, q, end, false);
    const at = webmNext;
    if (size > end - at) throw new TypeError('Invalid or unsupported WebM');
    p = at + size;
    if (size < 0) {
      // Files written while they are made can leave out how long the
      // segment and its clusters are.
      if (id !== 0x18538067 && id !== 0x1f43b675) throw new TypeError('Invalid or unsupported WebM');
      p = id === 0x18538067 ? end : at;
      while (p < end) {
        if (--webmBudget < 0) throw new TypeError('Invalid or unsupported WebM');
        const inner = webmVint(bytes, p, end, true);
        const sized = webmNext;
        if (inner >= 0x10000000) break;
        const length = webmVint(bytes, sized, end, false);
        const from = webmNext;
        if (length < 0 || length > end - from) throw new TypeError('Invalid or unsupported WebM');
        p = from + length;
      }
    }
    list.push({ id, at, end: p });
  }
  return list;
};
const webmFind = (list, id) => {
  for (let i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
  return undefined;
};
const webmField = (list, id) => {
  const el = webmFind(list, id);
  if (!el) throw new TypeError('Invalid or unsupported WebM');
  return el;
};
const webmUintRange = (bytes, at, end) => {
  if (end - at > 8) throw new TypeError('Invalid or unsupported WebM');
  let n = 0;
  for (let i = at; i < end; i++) n = n * 256 + bytes[i];
  if (!Number.isSafeInteger(n)) throw new TypeError('Invalid or unsupported WebM');
  return n;
};
const webmUint = (bytes, el) => webmUintRange(bytes, el.at, el.end);
const webmLabel = (bytes, el) => {
  if (el.end - el.at > 32) throw new TypeError('Invalid or unsupported WebM');
  let end = el.end;
  while (end > el.at && bytes[end - 1] === 0) end--;
  let s = '';
  for (let i = el.at; i < end; i++) s += String.fromCharCode(bytes[i]);
  return s;
};
// The engine reads plain blocks. What it stops at is read here. It goes by
// these numbers, and writes down four for each picture: when it is shown (NaN
// if never), whether it is a key picture, and where its data starts and ends.
const FILM_AT = 0, FILM_END = 1, FILM_BASE = 2, FILM_COUNT = 4, FILM_LEFT = 5, FILM_LATEST = 8;
const filmState = (track, seconds, duration) => Float64Array.of(0, 0, -1, track, 0, 0, seconds, duration, 0);
const walkBlocks = (bytes, state, table, at, end, base) => {
  state[FILM_AT] = at;
  state[FILM_END] = end;
  state[FILM_BASE] = base;
  state[FILM_LEFT] = webmBudget;
  $.filmBlocks(bytes, state, table);
};
const webmFile = bytes => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  webmBudget = WEBM_MOST;
  const file = webmChildren(bytes, 0, bytes.length);
  const ebml = webmField(file, 0x1a45dfa3);
  webmCheck(webmLabel(bytes, webmField(webmChildren(bytes, ebml.at, ebml.end), 0x4282)) === 'webm');
  const segEl = webmField(file, 0x18538067);
  const segment = webmChildren(bytes, segEl.at, segEl.end);
  const infoEl = webmField(segment, 0x1549a966);
  const info = webmChildren(bytes, infoEl.at, infoEl.end);
  const scale = webmFind(info, 0x2ad7b1);
  const seconds = (scale ? webmUint(bytes, scale) : 1000000) / 1e9;
  const length = webmFind(info, 0x4489);
  let duration = 0;
  if (length) {
    const n = length.end - length.at;
    webmCheck(n === 4 || n === 8);
    duration = (n === 4 ? view.getFloat32(length.at) : view.getFloat64(length.at)) * seconds;
  } else {
    // A recording doesn't know its length. It ends where its last block starts.
    const state = filmState(-1, seconds, 0), none = new Float64Array(0);
    for (let ci = 0; ci < segment.length; ci++) {
      const cluster = segment[ci];
      if (cluster.id !== 0x1f43b675) continue;
      if ($.filmBlocks) {
        walkBlocks(bytes, state, none, cluster.at, cluster.end, -1);
        if (state[FILM_AT] === cluster.end && state[FILM_BASE] >= 0) { webmBudget = state[FILM_LEFT]; continue; }
      }
      const blocks = webmChildren(bytes, cluster.at, cluster.end);
      const base = webmUint(bytes, webmField(blocks, 0xe7));
      for (let bi = 0; bi < blocks.length; bi++) {
        const item = blocks[bi];
        const block = item.id === 0xa0 ? webmField(webmChildren(bytes, item.at, item.end), 0xa1) : item.id === 0xa3 ? item : null;
        if (block) {
          webmVint(bytes, block.at, block.end, false);
          webmCheck(webmNext + 3 <= block.end); // timestamp and flags belong to this block
          duration = Math.max(duration, (base + view.getInt16(webmNext)) * seconds);
        }
      }
    }
    duration = Math.max(duration, state[FILM_LATEST] * seconds);
  }
  webmCheck(Number.isFinite(duration) && duration > 0);
  const tracksEl = webmField(segment, 0x1654ae6b);
  const trackList = webmChildren(bytes, tracksEl.at, tracksEl.end);
  const entries = [];
  for (let i = 0; i < trackList.length; i++) {
    const e = trackList[i];
    if (e.id === 0xae) entries.push(webmChildren(bytes, e.at, e.end));
  }
  return { view, segment, seconds, duration, entries };
};
// The kinds of tracks in a file: 1 is a picture, 2 sound.
const webmTracks = bytes => {
  const { entries, duration } = webmFile(bytes);
  const types = new Array(entries.length);
  for (let i = 0; i < entries.length; i++) types[i] = webmUint(bytes, webmField(entries[i], 0x83));
  return { types, duration };
};
const webmPushBlock = (bytes, at, end, base, film, group) => {
  const number = webmVint(bytes, at, end, false);
  const p = webmNext;
  if (number !== film.track) return;
  const start = p + 3;
  if (start >= end || end - start > 4194304) throw new TypeError('Invalid or unsupported WebM');
  const flags = bytes[p + 2];
  if (flags & 6) throw new TypeError('Invalid or unsupported WebM'); // no lacing
  const relTime = ((bytes[p] << 24) >> 16) | bytes[p + 1];
  const time = (base + relTime) * film.seconds;
  if (!(time >= 0 && time <= film.duration)) throw new TypeError('Invalid or unsupported WebM');
  let { table, state } = film;
  const row = state[FILM_COUNT]++ * 4;
  if (row === table.length) {
    film.table = new Float64Array(row * 2);
    film.table.set(table);
    table = film.table;
  }
  table[row] = flags & 8 ? NaN : time;
  table[row + 1] = (group ? !webmFind(group, 0xfb) : flags & 128) ? 1 : 0;
  table[row + 2] = start;
  table[row + 3] = end;
};
const videoWebM = bytes => {
  const { segment, seconds, duration, entries } = webmFile(bytes);
  const headers = [];
  let track, codec, w, h;
  for (let ei = 0; ei < entries.length; ei++) {
    const fields = entries[ei];
    if (webmUint(bytes, webmField(fields, 0x83)) !== 1) continue;
    webmCheck(!track && !webmFind(fields, 0x6d80));
    track = webmUint(bytes, webmField(fields, 0xd7));
    const name = webmLabel(bytes, webmField(fields, 0x86));
    codec = name === 'V_VP8' ? 1 : name === 'V_VP9' ? 2 : name === 'V_AV1' ? 4 : 0;
    webmCheck(codec && ($.videoCodec() & (1 << codec)));
    const made = codec === 4 && webmFind(fields, 0x63a2);
    if (made && made.end > made.at + 4) headers.push(bytes.subarray(made.at + 4, made.end));
    const videoEl = webmField(fields, 0xe0);
    const video = webmChildren(bytes, videoEl.at, videoEl.end);
    w = webmUint(bytes, webmField(video, 0xb0));
    h = webmUint(bytes, webmField(video, 0xba));
    webmCheck(w && h && w <= 2048 && h <= 2048);
  }
  webmCheck(track);
  const state = filmState(track, seconds, duration);
  const film = { track, seconds, duration, state, table: new Float64Array(4096) };
  for (let ci = 0; ci < segment.length; ci++) {
    const cluster = segment[ci];
    if (cluster.id !== 0x1f43b675) continue;
    // Fast in-place scan avoids allocating per-block {id,at,end} objects when Timecode (0xe7) precedes blocks.
    let p = cluster.at;
    const cend = cluster.end;
    const budgetBefore = webmBudget;
    const framesBefore = state[FILM_COUNT];
    let base = -1, fallback = false;
    while (p < cend) {
      if ($.filmBlocks) {
        walkBlocks(bytes, state, film.table, p, cend, base);
        p = state[FILM_AT];
        base = state[FILM_BASE];
        webmBudget = state[FILM_LEFT];
        if (p === cend) break;
      }
      if (--webmBudget < 0) throw new TypeError('Invalid or unsupported WebM');
      const id = webmVint(bytes, p, cend, true);
      const q = webmNext;
      const size = webmVint(bytes, q, cend, false);
      const at = webmNext;
      if (size < 0) { fallback = true; break; }
      if (size > cend - at) throw new TypeError('Invalid or unsupported WebM');
      const end = at + size;
      p = end;
      if (id === 0xe7) {
        if (base < 0) base = webmUintRange(bytes, at, end);
      } else if (id === 0xa3) {
        if (base < 0) { fallback = true; break; }
        webmPushBlock(bytes, at, end, base, film, null);
      } else if (id === 0xa0) {
        if (base < 0) { fallback = true; break; }
        const group = webmChildren(bytes, at, end);
        const block = webmField(group, 0xa1);
        webmPushBlock(bytes, block.at, block.end, base, film, group);
      }
    }
    if (fallback) {
      webmBudget = budgetBefore;
      state[FILM_COUNT] = framesBefore;
      const blocks = webmChildren(bytes, cluster.at, cend);
      base = webmUint(bytes, webmField(blocks, 0xe7));
      for (let bi = 0; bi < blocks.length; bi++) {
        const item = blocks[bi];
        if (item.id !== 0xa3 && item.id !== 0xa0) continue;
        const group = item.id === 0xa0 ? webmChildren(bytes, item.at, item.end) : null;
        const block = group ? webmField(group, 0xa1) : item;
        webmPushBlock(bytes, block.at, block.end, base, film, group);
      }
    } else if (base < 0) {
      throw new TypeError('Invalid or unsupported WebM');
    }
  }
  const { table } = film, count = state[FILM_COUNT];
  const packet = (i, restart) => filmPacket(codec, bytes, table[i * 4 + 2], table[i * 4 + 3], 0, restart ? headers : []);
  webmCheck(count && table[1]);
  if ($.filmTimes) {
    const times = new Float64Array(count), place = new Int32Array(count), keys = new Uint8Array(count);
    if ($.filmTimes(table, times, place, keys)) return { w, h, times, order: place, place, keys, duration, codec, packet };
  }
  const shown = [], keys = [];
  for (let i = 0; i < count; i++) {
    const time = table[i * 4];
    shown.push(time === time ? time : null);
    keys.push(!!table[i * 4 + 1]);
  }
  const { times, order, place } = showOrder(shown);
  webmCheck(times.length);
  return { w, h, times, order, place, keys, duration, codec, packet };
};

const MOVIE = $.symbol('media state');
// Any profile, with 8 or 10 bits, or 12 in the last one.
const AV1_FILMS = /^av01\.(?:[01]\.\d{2}[MH]\.(?:08|10)|2\.\d{2}[MH]\.(?:08|10|12))(?:\.[01]\.\d{3}(?:\.\d{2}\.\d{2}\.\d{2}\.[01])?)?$/;
const videoCanPlay = type => {
  const mime = parseMime(type);
  if (!mime || !$.video()) return '';
  const codecs = mime.params.get('codecs');
  const mask = $.videoCodec();
  if (mime.essence === 'video/webm') {
    if (!codecs) return mask & 22 ? 'maybe' : '';
    const name = codecs.trim();
    if ((name === 'vp8' || name === 'vp8.0') && (mask & 2)) return 'probably';
    if ((name === 'vp9' || name === 'vp9.0' || /^vp09\.00\.\d{2}\.08$/.test(name)) && (mask & 4)) return 'probably';
    if (AV1_FILMS.test(name) && (mask & 16)) return 'probably';
    return '';
  }
  if (mime.essence !== 'video/mp4') return '';
  if (!codecs) return mask & 28 ? 'maybe' : '';
  const label = codecs.trim();
  if (/^avc1\.(?:42|4[dD]|64)[0-9a-fA-F]{4}$/.test(label) && (mask & 8)) return 'probably';
  if (/^vp09\.00\.\d{2}\.08$/.test(label) && (mask & 4)) return 'probably';
  if (AV1_FILMS.test(label) && (mask & 16)) return 'probably';
  return '';
};
if (K._prejit) K._prejit.push(showOrder, webmCheck, webmVint, webmChildren, webmFind, webmField, webmUintRange, webmUint, webmLabel, filmState, walkBlocks, webmPushBlock, webmFile, webmTracks, videoWebM, videoMP4, videoCanPlay);
