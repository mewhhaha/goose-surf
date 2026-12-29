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
  const place = [...shown.keys()].filter(i => shown[i] !== null).sort((a,b) => shown[a]-shown[b] || a-b);
  const order = shown.map(() => -1);
  place.forEach((d,i) => { order[d] = i; });
  return {times:place.map(d => shown[d]), order, place};
};
// What a track's pictures are made with, from its sample table. H.264 has
// parameter sets apart from the pictures, and lengths before each part.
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
    if (codec === 4) check(bytes[config.at] === 0x81);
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
  // Non-rendered media can run its clock without decoding pixels.
  // Validate the container, sample ranges and times before accepting it.
  if (timingOnly) {
    check(shown.length && (until || ticks) > 0);
    return {w,h,times:null,duration:until || ticks/scale};
  }
  const {times,order,place} = showOrder(shown.map(t => (t-early)/scale));
  // Pictures that go on without the ones before are marked as well, but
  // decoding can't start at them.
  if (codec === 3) for (let i = 1; i < keys.length; i++) if (keys[i]) keys[i] = startsAnew(bytes,offsets[i],offsets[i]+sizes[i],prefix);

  const packet = (i,restart) => codec !== 3 ? bytes.slice(offsets[i],offsets[i]+sizes[i]).buffer :
    annexB(bytes,offsets[i],offsets[i]+sizes[i],prefix,restart ? headers : []);
  return {w,h,times,order,place,keys,duration:until || ticks/scale,packet,codec};
};

// Seekable WebM with at most one visible picture per block. Keep offsets into
// the response, just as for MP4. Only descend into known containers.
const webmFile = bytes => {
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const check = valid => { if (!valid) throw new TypeError('Invalid or unsupported WebM'); };
  let budget = 100000;
  // EBML IDs retain the leading length bit, sizes and track numbers do not.
  const vint = (at,end,id = false) => {
    check(at < end && bytes[at]);
    let bit = 128, n = 1;
    while (!(bytes[at] & bit)) { bit >>= 1; n++; }
    check((!id || n <= 4) && at+n <= end);
    let value = id ? bytes[at] : bytes[at] & (bit-1);
    for (let i=1;i<n;i++) value = value*256+bytes[at+i];
    if (!id && value === 2**(7*n)-1) value = -1;
    check(Number.isSafeInteger(value));
    return [value,at+n];
  };
  const children = parent => {
    const list = [];
    for (let p = parent.at; p < parent.end;) {
      check(--budget >= 0);
      const [id,q] = vint(p,parent.end,true);
      const [size,at] = vint(q,parent.end);
      check(size <= parent.end-at);
      p = at+size;
      if (size < 0) {
        // Files written while they are made can leave out how long the
        // segment and its clusters are.
        check(id === 0x18538067 || id === 0x1f43b675);
        p = id === 0x18538067 ? parent.end : at;
        while (p < parent.end) {
          check(--budget >= 0);
          const [inner,sized] = vint(p,parent.end,true);
          if (inner >= 0x10000000) break;
          const [length,from] = vint(sized,parent.end);
          check(length >= 0 && length <= parent.end-from);
          p = from+length;
        }
      }
      list.push({id,at,end:p});
    }
    return list;
  };
  const find = (list,id) => list.find(e => e.id === id);
  const field = (list,id) => { const el = find(list,id); check(el); return el; };
  const uint = el => {
    check(el.end-el.at <= 8);
    let n=0;
    for (let i=el.at;i<el.end;i++) n = n*256+bytes[i];
    check(Number.isSafeInteger(n));
    return n;
  };
  const label = el => {
    check(el.end-el.at <= 32);
    return String.fromCharCode(...bytes.subarray(el.at,el.end)).replace(/\0+$/,'');
  };
  const file = children({at:0,end:bytes.length});
  check(label(field(children(field(file,0x1a45dfa3)),0x4282)) === 'webm');
  const segment = children(field(file,0x18538067));
  const info = children(field(segment,0x1549a966));
  const scale = find(info,0x2ad7b1);
  const seconds = (scale ? uint(scale) : 1000000)/1e9;
  const length = find(info,0x4489);
  let duration = 0;
  if (length) {
    const n = length.end-length.at;
    check(n === 4 || n === 8);
    duration = (n === 4 ? view.getFloat32(length.at) : view.getFloat64(length.at))*seconds;
  } else {
    // A recording doesn't know its length. It ends where its last block starts.
    for (const cluster of segment) {
      if (cluster.id !== 0x1f43b675) continue;
      const blocks = children(cluster), base = uint(field(blocks,0xe7));
      for (const item of blocks) {
        const block = item.id === 0xa0 ? field(children(item),0xa1) : item.id === 0xa3 ? item : null;
        if (block) duration = Math.max(duration,(base+view.getInt16(vint(block.at,block.end)[1]))*seconds);
      }
    }
  }
  check(Number.isFinite(duration) && duration > 0);
  return {view,check,vint,children,find,field,uint,label,segment,seconds,duration,entries:children(field(segment,0x1654ae6b)).filter(e => e.id === 0xae).map(children)};
};
// The kinds of tracks in a file: 1 is a picture, 2 sound.
const webmTracks = bytes => {
  const {entries,uint,field,duration} = webmFile(bytes);
  return {types:entries.map(t => uint(field(t,0x83))),duration};
};
const videoWebM = bytes => {
  const {view,check,vint,children,find,field,uint,label,segment,seconds,duration,entries} = webmFile(bytes);
  let track, codec, w, h;
  for (const fields of entries) {
    if (uint(field(fields,0x83)) !== 1) continue;
    check(!track && !find(fields,0x6d80));
    track = uint(field(fields,0xd7));
    const name = label(field(fields,0x86));
    codec = name === 'V_VP8' ? 1 : name === 'V_VP9' ? 2 : 0;
    check(codec && ($.videoCodec() & (1<<codec)));
    const video = children(field(fields,0xe0));
    w = uint(field(video,0xb0));
    h = uint(field(video,0xba));
    check(w && h && w <= 2048 && h <= 2048);
  }
  check(track);
  const shown = [], keys = [], offsets = [], ends = [];
  for (const cluster of segment) {
    if (cluster.id !== 0x1f43b675) continue;
    const blocks = children(cluster);
    const base = uint(field(blocks,0xe7));
    for (const item of blocks) {
      if (item.id !== 0xa3 && item.id !== 0xa0) continue;
      const group = item.id === 0xa0 ? children(item) : null;
      const block = group ? field(group,0xa1) : item;
      const [number,p] = vint(block.at,block.end);
      if (number !== track) continue;
      const start = p+3;
      check(start < block.end && block.end-start <= 4194304 && shown.length < 36000);
      const flags = bytes[p+2];
      check(!(flags & 6)); // no lacing
      const time = (base+view.getInt16(p))*seconds;
      check(time >= 0 && time <= duration);
      shown.push(flags & 8 ? null : time);
      keys.push(group ? !find(group,0xfb) : !!(flags & 128));
      offsets.push(start);
      ends.push(block.end);
    }
  }
  const {times,order,place} = showOrder(shown);
  check(keys[0] && times.length);
  return {w,h,times,order,place,keys,duration,codec,packet:i => bytes.slice(offsets[i],ends[i]).buffer};
};

const MOVIE = $.symbol('media state');
const videoCanPlay = type => {
  const mime = parseMime(type);
  if (!mime || !$.video()) return '';
  const codecs = mime.params.get('codecs');
  const mask = $.videoCodec();
  if (mime.essence === 'video/webm') {
    if (!codecs) return mask & 6 ? 'maybe' : '';
    const name = codecs.trim();
    if ((name === 'vp8' || name === 'vp8.0') && (mask & 2)) return 'probably';
    if ((name === 'vp9' || name === 'vp9.0' || /^vp09\.00\.\d{2}\.08$/.test(name)) && (mask & 4)) return 'probably';
    return '';
  }
  if (mime.essence !== 'video/mp4') return '';
  if (!codecs) return mask & 28 ? 'maybe' : '';
  const label = codecs.trim();
  if (/^avc1\.(?:42|4[dD]|64)[0-9a-fA-F]{4}$/.test(label) && (mask & 8)) return 'probably';
  if (/^vp09\.00\.\d{2}\.08$/.test(label) && (mask & 4)) return 'probably';
  if (/^av01\.[01]\.\d{2}M\.08$/.test(label) && (mask & 16)) return 'probably';
  return '';
};
