// What the cues of a video look like (https://w3c.github.io/webvtt/#rendering). They
// are trees of nodes over it, one for each text track, that only the engine and ::cue see:
//   cue tree > cue > cue-back > what the text stands for, or
//   cue tree > cue-region > cue > ...
// ::cue styles both the cue and the box behind its text. The engine gives each what it is for.
const CUE_NS = -15;
const cueShows = new Map(); // video -> the trees of its tracks, the cues in them and where they are
const CUE_LOOK = { b: 'font-weight:bold', i: 'font-style:italic', u: 'text-decoration:underline', ruby: 'display:ruby', rt: 'display:ruby-text;font-size:50%' };
const CUE_WAYS = { '': 'horizontal-tb', rl: 'vertical-rl', lr: 'vertical-lr' };
const cuePart = (name, look, parent) => {
  const n = $.create(1, name, CUE_NS);
  if (look) $.setAttr(n, 'ua', look);
  if (parent) $.insert(parent, n, null);
  return n;
};
// The rules of the STYLE blocks of a file as one sheet. Each is a sheet of its own, which ends what
// it leaves open and can import nothing. Only data: URLs are loaded for them.
const cueSheet = blocks => blocks.map(text => {
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(text);
    return [...sheet.cssRules].map(rule => rule.cssText).join('\n');
  } catch { return ''; }
}).join('\n').replace(/url\((?:"(?!data:)[^"]*"|'(?!data:)[^']*'|(?!["']|data:)[^)]*)\)/gi, 'none');
// The text of a cue in nodes of its own, each with where it begins and ends among them.
const cueParts = (text, back) => {
  const nodes = [], stamps = [];
  let place = 0;
  readCue(text, back, {
    text: t => { const n = $.create(3); $.setData(n, t); return n; },
    stamp: time => { stamps.push({ time, at: place++ }); return null; },
    element(name, classes, note) {
      const n = cuePart(name, CUE_LOOK[name]);
      if (classes) $.setAttr(n, 'class', classes);
      if (name === 'v') $.setAttr(n, 'voice', note);
      if (name === 'lang') $.setAttr(n, 'lang', note);
      nodes.push({ n, from: place++, to: 0 });
      return n;
    },
    over: n => { const x = nodes.findLast(x => x.n === n); if (x) x.to = place++; },
  });
  for (const x of nodes) x.to ||= place;
  return { nodes, stamps };
};
const cueFlag = (n, name, on) => { if (on !== ($.attr(n, name) !== null)) on ? $.setAttr(n, name, '') : $.delAttr(n, name); };
// What is before a timestamp that is over is in the past, and what is after one to come in the future.
const tellCueTime = (show, time) => {
  for (const { nodes, stamps } of show.cues) for (const { n, from, to } of stamps.length ? nodes : []) {
    cueFlag(n, 'past', stamps.some(s => s.at > to && s.time < time));
    cueFlag(n, 'future', stamps.some(s => s.at < from && s.time > time));
  }
};
const cueTracks = n => (n[TRACK]?.[TRACK] || []).filter(t => t.mode === 'showing' && (t.kind === 'subtitles' || t.kind === 'captions'));
// How far along its line a cue is, which side of it is there, and how long it can be at most.
const cuePosition = (c, rtl) => {
  const start = rtl ? 'line-right' : 'line-left', end = rtl ? 'line-left' : 'line-right';
  const position = c.position === 'auto' ? c.align === 'left' ? 0 : c.align === 'right' ? 100 : 50 : c.position;
  const side = c.positionAlign !== 'auto' ? c.positionAlign :
    { left: 'line-left', right: 'line-right', start, end, center: 'center' }[c.align];
  const most = side === 'line-left' ? 100 - position : side === 'line-right' ? position : Math.min(position, 100 - position) * 2;
  const size = Math.min(c.size, most);
  return { size, at: side === 'line-left' ? position : side === 'line-right' ? position - size : position - size / 2 };
};
// Does its first line run from the right? Only letters decide that.
const cueRtl = text => /^\P{L}*[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/u.test(text.replace(/<[^>]*>/g, ''));
const cueSays = cue => {
  const c = cue[TRACK], r = c.region?.[REGION];
  return [c.id, c.text, c.vertical, c.line, c.lineAlign, c.snapToLines, c.position, c.positionAlign, c.size, c.align,
    r && [r.width, r.lines, r.regionAnchorX, r.regionAnchorY, r.viewportAnchorX, r.viewportAnchorY, r.scroll]];
};
const cuesMeet = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
// Puts box b, which has a size, where there is room for it in w by h and next to those
// that are placed. Answers false for one that has no place.
const placeCueLines = (b, c, before, w, h, placed) => {
  const down = !c.vertical, long = down ? h : w;
  let step = b.step;
  if (!(step > 0)) return true;
  let line = Math.floor((c.line === 'auto' ? -before - 1 : c.line) + 0.5);
  if (c.vertical === 'rl') line = -(line + 1);
  let at = step * line;
  if (c.vertical === 'rl') at += step - b.w;
  if (line < 0) { at += long; step = -step; }
  const key = down ? 'y' : 'x', size = down ? b.h : b.w, first = at;
  b[key] = at;
  for (let turned = false; ;) {
    const fits = b[key] >= -0.01 && b[key] + size <= long + 0.01;
    if (fits && !placed.some(p => cuesMeet(b, p))) return true;
    if (step < 0 ? b[key] < 0 : b[key] + b.step > long) {
      if (turned) return false;
      turned = true;
      b[key] = first;
      step = -step;
    }
    b[key] += step;
  }
};
const placeCueAnywhere = (b, c, w, h, placed) => {
  const key = c.vertical ? 'x' : 'y', long = c.vertical ? w : h, size = c.vertical ? b.w : b.h;
  b[key] = long * (c.line === 'auto' || c.line < 0 || c.line > 100 ? 100 : c.line) / 100;
  if (c.lineAlign === 'center') b[key] -= size / 2;
  else if (c.lineAlign === 'end') b[key] -= size;
  const room = p => p.x >= -0.01 && p.y >= -0.01 && p.x + b.w <= w + 0.01 && p.y + b.h <= h + 0.01 && !placed.some(q => cuesMeet(p, q));
  const xs = [b.x, 0, w - b.w], ys = [b.y, 0, h - b.h];
  for (const p of placed) { xs.push(p.x - b.w, p.x + p.w); ys.push(p.y - b.h, p.y + p.h); }
  let best = null, least = Infinity;
  for (const y of ys) for (const x of xs) {
    const p = { ...b, x, y }, far = Math.hypot(x - b.x, y - b.y);
    if ((far < least || far === least && (y < best.y || y === best.y && x < best.x)) && room(p)) { best = p; least = far; }
  }
  if (best) Object.assign(b, best);
};
const cueBox = (parent, c, look, font) => {
  const box = cuePart('cue', `${look};unicode-bidi:plaintext;writing-mode:${CUE_WAYS[c.vertical]};overflow-wrap:break-word;` +
    `text-align:${c.align};font:${font}px sans-serif;color:white;white-space:pre-line;text-shadow:none;letter-spacing:normal;word-spacing:normal;text-indent:0;text-transform:none`, parent);
  const back = cuePart('cue-back', 'background:rgba(0,0,0,.8)', box);
  if (c.id) $.setAttr(box, 'id', c.id);
  return { box, back, ...cueParts(c.text, back) };
};
const buildCues = (n, show, w, h) => {
  const font = Math.min(w, h) * 0.05;
  show.cues = [];
  show.free = [];
  for (const [before, track] of cueTracks(n).entries()) {
    const root = show.trees.get(track), regions = new Map();
    for (let c; (c = $.kids(root, false)[0]);) $.remove(c);
    for (const cue of track[TRACK].active[TRACK]) buildCue(show, cue[TRACK], { root, regions, before, font, w, h });
  }
};
const buildCue = (show, c, { root, regions, before, font, w, h }) => {
  if (c.region) {
    const r = c.region[REGION], line = font * 1.2, high = r.lines * line;
    let box = regions.get(r);
    if (!box) {
      const left = (r.viewportAnchorX * w - r.regionAnchorX * r.width / 100 * w) / 100, top = (r.viewportAnchorY * h - r.regionAnchorY * high) / 100;
      regions.set(r, box = cuePart('cue-region', `position:absolute;left:${left}px;top:${top}px;width:${r.width * w / 100}px;height:${high}px;` +
        `display:flex;flex-flow:column;justify-content:flex-end;overflow:hidden;font:${font}px sans-serif;color:white;text-align:center;writing-mode:horizontal-tb`, root));
    }
    // It is as wide as the region, and only moves by how far its text is along that.
    const { size, at } = cuePosition(c, false);
    show.cues.push(cueBox(box, c, `position:relative;flex:none;width:auto;left:${size < 100 ? at : 0}%`, font));
    return;
  }
  const { size, at } = cuePosition(c, cueRtl(c.text)), long = c.vertical ? h : w;
  const look = `position:absolute;text-wrap-style:balance;${c.vertical ? `height:${size * h / 100}px;top:${at * h / 100}px` : `width:${size * w / 100}px;left:${at * w / 100}px`}`;
  const made = cueBox(root, c, look, font);
  show.cues.push(made);
  show.free.push({ c, before, root, box: made.box, back: made.back, along: at * long / 100, look: $.attr(made.box, 'ua') });
};
// Finds places for the cues without a region. Their sizes come from the page's rules and its
// fonts, which can arrive later. The places change nothing about the sizes.
const placeCues = (show, w, h) => {
  const placed = [], sizes = show.free.map(({ c, root, box, back }) => {
    const [bw, bh] = $.vtBox(box, root) || [0, 0];
    return [bw, bh, new Set($.rects(back).map(r => Math.round(r[c.vertical ? 0 : 1]))).size];
  });
  const found = JSON.stringify(sizes);
  if (found === show.sizes) return;
  show.sizes = found;
  for (const [i, { c, before, box, along, look }] of show.free.entries()) {
    const [bw, bh, lines] = sizes[i];
    const b = { x: c.vertical ? 0 : along, y: c.vertical ? along : 0, w: bw, h: bh, step: (c.vertical ? bw : bh) / Math.max(1, lines) };
    const fits = c.snapToLines ? placeCueLines(b, c, before, w, h, placed) : (placeCueAnywhere(b, c, w, h, placed), true);
    if (fits) placed.push(b);
    $.setAttr(box, 'ua', `${look};${c.vertical ? `left:${b.x}px` : `top:${b.y}px`}${fits ? '' : ';visibility:hidden'}`);
  }
};
// Something about the cues of a video has changed.
const cuesTurned = n => {
  if (!n || $.name(n) !== 'video' || $.ns(n) !== 0) return;
  if (!cueShows.has(n)) {
    if (!cueTracks(n).some(t => t[TRACK].active[TRACK].length)) return;
    cueShows.set(n, { trees: new Map(), cues: [], free: [], says: '', sizes: '' });
  }
  scheduleFrame();
};
const cueTurned = cue => cuesTurned(cue[TRACK].track?.[TRACK].media);
// After a jump to another time the cues are shown anew, and nothing moves from how they looked.
const cuesAnew = n => { const show = cueShows.get(n); if (show) { show.says = ''; scheduleFrame(); } };
// The times within its cues at which a video looks different.
const nextCueStamp = (n, time) => {
  let next = Infinity;
  for (const { stamps } of cueShows.get(n)?.cues || []) for (const s of stamps) if (s.time > time) next = Math.min(next, s.time);
  return next;
};
K.showCues = () => {
  for (const [n, show] of cueShows) {
    const tracks = $.connected(n) ? cueTracks(n) : [], live = tracks.some(t => t[TRACK].active[TRACK].length);
    for (const [track, root] of show.trees) if (!live || !tracks.includes(track)) { $.vtTree(root, null); show.trees.delete(track); }
    if (!live) { cueShows.delete(n); continue; }
    for (const track of tracks) {
      if (show.trees.has(track)) continue;
      const inset = ['top', 'right', 'bottom', 'left'].map(side => $.style(n, `padding-${side}`) || '0').join(' ');
      const root = cuePart('cue tree', `position:absolute;inset:${inset};overflow:hidden;pointer-events:none`);
      $.vtTree(root, n);
      if (track[TRACK].styles) $.adopted(track[TRACK].styles, root);
      show.trees.set(track, root);
    }
    const root = show.trees.get(tracks[0]), box = $.vtBox(root, root), w = box?.[0] || 0, h = box?.[1] || 0;
    const says = JSON.stringify([w, h, tracks.map(t => t[TRACK].active[TRACK].map(cueSays))]);
    if (says !== show.says) { show.says = says; show.sizes = ''; buildCues(n, show, w, h); }
    tellCueTime(show, mediaTime(n[MOVIE]));
    placeCues(show, w, h);
  }
};
