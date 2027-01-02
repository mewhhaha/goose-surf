// -------------------------------------------------------------- scrolling
// Coordinates in a client-side image map are relative to the image's
// content box. A shared map can be rendered by more than one image.
// What comes after the # in a usemap attribute, whatever is before it.
const mapNamed = ref => (ref && ref.includes('#') ? ref.slice(ref.indexOf('#') + 1) : '');
// The numbers of an area. What isn't one is skipped, up to a digit in it.
const areaNumbers = text => {
  const list = [];
  for (const part of text.split(/[\t\n\f\r ,;]+/)) {
    const m = /[-.\d].*$/s.exec(part);
    if (m) list.push(parseFloat(m[0]) || 0);
  }
  return list;
};
const mappedArea = (img, ref, x, y) => {
  const name = mapNamed(ref);
  if (!name) return;
  const map = $.query($.root(img), 'map', true).find(n => $.attr(n,'name') === name || $.attr(n,'id') === name);
  if (!map) return;
  const point = $.framePoints(img, [x,y], true);
  if (!point) return;
  const [u,v] = point;
  for (const area of $.query(map, 'area', true)) {
    const shape = lc($.attr(area,'shape') || 'rect');
    if (shape === 'default') return area;
    const c = areaNumbers($.attr(area,'coords') || '');
    if (shape === 'circle' || shape === 'circ') {
      if (c.length >= 3 && c[2] > 0 && (u-c[0])**2 + (v-c[1])**2 <= c[2]**2) return area;
    } else if (shape === 'poly' || shape === 'polygon') {
      let inside = false;
      for (let i=0, j=c.length-(c.length%2)-2; i+1<c.length; j=i,i+=2) {
        // Its edges are part of it.
        if ((c[j]-c[i])*(v-c[i+1]) === (c[j+1]-c[i+1])*(u-c[i]) && (u-c[i])*(u-c[j]) <= 0 && (v-c[i+1])*(v-c[j+1]) <= 0) { inside = true; break; }
        if ((c[i+1]>v) !== (c[j+1]>v) && u < (c[j]-c[i])*(v-c[i+1])/(c[j+1]-c[i+1])+c[i]) inside = !inside;
      }
      if (inside) return area;
    } else if (c.length >= 4 && u >= Math.min(c[0],c[2]) && u <= Math.max(c[0],c[2]) &&
               v >= Math.min(c[1],c[3]) && v <= Math.max(c[1],c[3])) return area;
  }
};
K.hitTest = (x, y, pseudo = false) => {
  const size = $.viewport(true, 0);
  if (x < 0 || y < 0 || x >= size[0] || y >= size[1]) return null;
  const hit = $.hit(+x,+y,pseudo);
  if (hit && !Array.isArray(hit) && $.name(hit) === 'img') return mappedArea(hit,$.attr(hit,'usemap'),x,y) || hit;
  return hit;
};
// All the elements at a place, from the top down. The root always takes part.
K.hitAll = (x, y) => {
  const size = $.viewport(true, 0), root = document.documentElement;
  if (x < 0 || y < 0 || x >= size[0] || y >= size[1]) return [];
  // An inline element can be hit by itself and by what is in it.
  // The list has the number of the box's own node after each: a
  // pseudo-element counts apart from its element.
  const all = [], list = $.hitList(x, y), seen = new Set();
  for (let i = 0; i < list.length; i += 2) {
    if (seen.has(list[i + 1])) continue;
    seen.add(list[i + 1]);
    const n = list[i], e = $.name(n) === 'img' && mappedArea(n, $.attr(n, 'usemap'), x, y) || n;
    if (e !== all[all.length - 1]) all.push(e);
  }
  if (root && all[all.length - 1] !== root) all.push(root);
  return all;
};
const scrollPending = new Set();
// Turns of the wheel over something that snaps: it comes to rest after the last.
let wheeling = null;
const gestureHas = n => K.touching?.scrolled.has(n) || wheeling?.scrolled.has(n);
// One outstanding motion per scrolling box. The root element and window
// share a viewport, including when a later scroll interrupts the first.
const scrollMotions = new Map();
// What has been scrolled, with the place where its page last knew it to be.
// Scroll anchoring only follows the axis along which blocks are stacked.
const scrolledAway = new Map();
const applyScroll = (t,x,y,gesture,by) => {
  if (!$.scrollTo(t,x,y)) return false;
  scrolledAway.set(t,null);
  if (by) $.scrolled(t);
  if (t === document) K.navigationScroll?.();
  if (gesture && !gesture.scrolled.has(t)) { gesture.scrolled.add(t); $.snapHold(t, true); }
  scrollNotice(t);
  partsSeen = -1;
  K.anchoring = true; $.stir();
  return true;
};
const finishScroll = (t,interrupted) => {
  const job = scrollMotions.get(t);
  if (!job) return;
  scrollMotions.delete(t);
  $.snapHold(t, false);
  job.resolve({interrupted});
};
K.cancelScrolls = () => {
  for (const t of scrollMotions.keys()) finishScroll(t,true);
};
let scrollCurve;
K.advanceScrolls = time => {
  if (!scrollMotions.size) return;
  scrollCurve ||= bezier(0.4,0,0,1);
  for (const [t,job] of scrollMotions) {
    if (t !== document && (!$.connected(t) || docOf(t) !== document)) {
      finishScroll(t,true);
      continue;
    }
    const progress = (time - (job.start ??= time)) / job.duration;
    job.seen = time;
    if (progress <= 0) continue;
    const k = scrollCurve(progress);
    const x = progress >= 1 ? job.x : Math.round(job.left + job.dx * k);
    const y = progress >= 1 ? job.y : Math.round(job.top + job.dy * k);
    const moved = applyScroll(t,x,y);
    if (progress >= 1 || (x === job.x && y === job.y)) {
      finishScroll(t,false);
      // Rounding can put the last change a frame before the deadline.
      if (!moved && job.moved && !scrollPending.has(t)) fireSimple(t,'scrollend',t === document);
    } else if (moved) job.moved = true;
  }
  if (scrollMotions.size) scheduleFrame();
};
// `way` tells what kind of scroll it is, `axes` has 1 for x and 2 for y, and
// `by` whether it was asked for as a distance.
K.scroll = (n, x, y, gesture, behavior = 'instant', way = SNAP_TO, axes = 3, by = way === SNAP_BY) => {
  const isDoc = $.kind(n) === 9 || n === document.scrollingElement;
  const t = isDoc ? document : n;
  const el = isDoc ? document.documentElement : n;
  const active = scrollMotions.get(t);
  scrollAims.delete(el);
  partsSeen = -1;
  x = +x || 0;
  y = +y || 0;
  if (!gesture && el && $.connected(el)) {
    const css = getComputedStyle(el);
    if ($.hasScrollSnap()) [x,y] = $.snapTo(el,x,y,way,axes) || [x,y];
    if (behavior === 'smooth' || (behavior === 'auto' && css.scrollBehavior === 'smooth')) {
      // Resolve snapping and clamp the destination once. Snapping each
      // intermediate offset would jump between snap points.
      const m = $.metrics(el,'scrollport');
      const left = m[7], top = m[6];
      const minX = m[10] || 0, minY = m[11] || 0;
      x = Math.max(minX,Math.min(x,minX + m[4]-m[0]));
      y = Math.max(minY,Math.min(y,minY + m[5]-m[1]));
      const dx = x-left, dy = y-top;
      const distance = Math.max(Math.abs(dx),Math.abs(dy));
      if (active) finishScroll(t,true);
      if (!distance) return;
      if (by) $.scrolled(t,dx,dy);
      // Repeating the destination replaces the promise but keeps the
      // animation clock running, even if requests arrive every frame.
      // Measured at 60 Hz, a 1000px move takes about 32 frames.
      // Another one takes over where the last frame left the old one, or
      // a new destination in every frame would never get anywhere. What a
      // busy page missed since then is not made up for.
      const job = active && active.x === x && active.y === y ? active :
        {left,top,x,y,dx,dy,duration:Math.min(1500,Math.sqrt(distance)*1000/60),
          start:active?.seen && Math.max(active.seen,K.now()-1000/60)};
      job.promise = new Promise(resolve => { job.resolve = resolve; });
      scrollMotions.set(t,job);
      $.snapHold(t, true);
      scheduleFrame();
      return job;
    }
  }
  if (active) finishScroll(t,true);
  // The parts of a drag don't add up to whole pixels exactly.
  if (gesture) { x = Math.round(x*1024)/1024; y = Math.round(y*1024)/1024; }
  applyScroll(t,x,y,gesture,by);
};
// Explicit scrolling and anchor adjustments share a single pending event.
const scrollNotice = ev => {
  if (isPicker(ev)) return;
  K.scrollTimelineChanged?.();
  if (ev === document) { scrollDirty = true; $.stir(); }
  if (scrollPending.has(ev)) return;
  scrollPending.add(ev);
  setTimeout(() => {
    scrollPending.delete(ev);
    // A group of scroll markers tells the element that it belongs to.
    const isDoc = ev === document, to = !isDoc && $.partInfo(ev) ? $.parent(ev) : ev;
    fireSimple(to,'scroll',isDoc);
    K.tellSnaps();
    // A scroll listener can move the same box again. That movement
    // has its own pending scroll event and must finish before scrollend.
    if (!scrollPending.has(ev) && !scrollMotions.has(ev) && !gestureHas(ev))
      fireSimple(to,'scrollend',isDoc);
    K.frame();
  },0);
};
// Less content can leave a box scrolled less far on either axis. Tells of that,
// and whether anything is still away from where it starts.
K.followScrolls = () => {
  for (const [t, was] of scrolledAway) {
    if (t !== document && (!$.connected(t) || docOf(t) !== document)) { scrolledAway.delete(t); continue; }
    const m = t === document ? null : $.metrics(t);
    if (t !== document && !m) continue;
    const at = m ? [m[7],m[6]] : [G.scrollX,G.scrollY];
    if (was && (was[0] !== at[0] || was[1] !== at[1])) scrollNotice(t);
    if (at[0] || at[1]) scrolledAway.set(t,at); else scrolledAway.delete(t);
  }
  return scrolledAway.size > 0;
};
const alignTo = (mode, lo, hi, vlo, vhi) => {
  const size = hi - lo, view = vhi - vlo;
  if (mode === 'start') return lo - vlo;
  if (mode === 'end') return hi - vhi;
  if (mode === 'center') return lo + size / 2 - (vlo + view / 2);
  if (lo >= vlo && hi <= vhi) return 0;
  if (lo < vlo && hi > vhi) return 0;
  return (lo < vlo) === (size <= view) ? lo - vlo : hi - vhi;
};
// Scroll-padding percentages resolve against the scrollport, not the content.
const usedScrollPadding = (style, side, size) => {
  const v = style.getPropertyValue('scroll-padding-' + side);
  const c = /^calc\((-?[\d.]+)% ([-+]) ([\d.]+)px\)$/.exec(v);
  if (c) return Math.max(0, +c[1] * size / 100 + (c[2] === '-' ? -c[3] : +c[3]));
  return Math.max(0, (parseFloat(v) || 0) * (v.endsWith('%') ? size / 100 : 1));
};
// How a scroll says where it goes, for containers that snap: to a place, by a
// distance, a step that way, or by what is in sight. See src/ks_snap.goose.
const SNAP_TO = 0, SNAP_BY = 1, SNAP_STEP = 2, SNAP_PAGE = 4, SNAP_LOOK = 5;
// What each container was last said to snap to when it comes to rest.
const snapSaid = new WeakMap();
const tellSnap = (type, el, block, inline) => {
  const page = el === document || el === document.documentElement;
  // What is in a shadow tree is not for others to see.
  const seen = n => { while (n) { const r = $.root(n); if (page ? $.kind(r) !== 11 : r === $.root(el)) return n; n = $.kind(r) === 11 ? $.hostOf(r) : null; } return n; };
  fire(page ? document : el, new SnapEvent(type, { bubbles: page, snapTargetBlock: seen(block), snapTargetInline: seen(inline) }));
};
const snapsNext = (el, [block, inline, blockPart, inlinePart]) => {
  const said = snapSaid.get(el);
  if (said ? said[0] === blockPart && said[1] === inlinePart : !block && !inline) return;
  snapSaid.set(el, [blockPart, inlinePart]);
  tellSnap('scrollsnapchanging', el, block, inline);
};
K.tellSnaps = () => {
  if (!G.document || !document.documentElement || !$.hasScrollSnap()) return;
  K.anchoring = true; $.stir();
  const look = (t, x, y) => {
    const el = t === document ? document.documentElement : t, to = $.connected(el) && $.snapTo(el, x, y, SNAP_LOOK, 3);
    if (to) snapsNext(t, to.slice(2));
  };
  for (const t of [...K.touching?.scrolled || [], ...wheeling?.scrolled || []]) { const m = t === document ? null : $.metrics(t); look(t, m ? m[7] : G.scrollX, m ? m[6] : G.scrollY); }
  for (const [t, job] of scrollMotions) look(t, job.x, job.y);
  const asks = $.snapAsks();
  for (let i = 0; i < asks.length; i += 3) K.scroll(asks[i], asks[i + 1], asks[i + 2], null, 'smooth');
  const news = $.snapNews();
  for (let i = 0; news && i < news.length; i += 5) {
    const [t, block, inline, ...parts] = news.slice(i, i + 5);
    if (t !== document && !$.connected(t)) continue;
    // Where it is to begin with was not to be expected from anything.
    if (snapSaid.has(t)) snapsNext(t, [block, inline, ...parts]); else snapSaid.set(t, parts);
    tellSnap('scrollsnapchange', t, block, inline);
  }
};
// Does the body scroll by itself? Its overflow is the page's, unless the root
// has some of its own or either of them is contained.
const ownScroll = body => {
  const root = document.documentElement;
  return !/visible/.test($.style(root, 'overflow-y')) || [root, body].some(e => $.style(e, 'contain') !== 'none' || $.style(e, 'content-visibility') !== 'visible');
};
K.reveal = (n, o, area) => {
  // An element scrolls the window it is in, not the one that made it.
  const home = K.realms ? homeOf(n) : K;
  if (home && home !== K) return home.reveal(n, o, area);
  if (o === false) o = { block: 'end' };
  o = typeof o === 'object' && o ? o : {};
  $.revealContents(n);
  // What is hidden with its contents can't show, but where it is can.
  if ($.locked(n, false)) return;
  // A real zero-size box can scroll into view; an element without a box cannot.
  if (!o.ifNeeded && (!$.connected(n) || !$.rects(n).length)) return;
  // Start and end follow the element's writing mode. From here on `block` is
  // where it goes up or down, and `inline` sideways.
  let block = o.block || (o.ifNeeded ? 'nearest' : 'start'), inline = o.inline || 'nearest';
  if (!o.physical && (/start|end/).test(block + inline)) {
    const mode = $.style(n, 'writing-mode'), flip = a => (a === 'start' ? 'end' : a === 'end' ? 'start' : a);
    if (($.style(n, 'direction') === 'rtl') !== (mode === 'sideways-lr')) inline = flip(inline);
    if (mode !== 'horizontal-tb') [block, inline] = [inline, mode.endsWith('-rl') ? flip(block) : block];
  }
  // The target's scroll margin expands its alignment bounds, not its layout.
  const focus = o.focus && !area;
  const margin = side => o.ifNeeded && !focus ? 0 : parseFloat($.style(n, 'scroll-margin-' + side)) || 0;
  const mt = margin('top'), mr = margin('right'), mb = margin('bottom'), ml = margin('left');
  const behavior = o.behavior ?? (o.ifNeeded ? 'instant' : 'auto');
  let shiftX = 0, shiftY = 0;
  const pending = [], ports = [];
  // A picker is around the options that it shows, and in front of the page.
  const up = c => (openPickers.size && isPicker(c) ? null : flatUp(c));
  let p = area || n === document.scrollingElement ? n : up(n);
  // Scrolling a box only moves what it is a containing block of.
  let around = null;
  const moves = box => {
    if (!around) { around = new Set(); for (let b = $.metrics(n, 3); b && !around.has(b); b = $.metrics(b, 3)) around.add(b); }
    return !around.size || around.has(box);
  };
  for (; p; p = up(p)) {
    const isRoot = p === document.documentElement;
    if ($.kind(p) !== 1) continue;
    if (!isRoot && !(area && p === n && isEditable(p)) && (p === document.body && !ownScroll(p) || !/auto|scroll|hidden/.test($.style(p, 'overflow-y') + $.style(p, 'overflow-x')))) continue;
    if (!isRoot && p !== n && !openPickers.size && !moves(p)) continue;
    const m = $.metrics(p, 'scrollport'), r = area ? area() : $.rect(n), stuck = $.offset(n, isRoot ? null : p, true);
    if (!r) return;
    r[0] -= stuck[0] + shiftX; r[1] -= stuck[1] + shiftY;
    if (o.focus && !area && n.isContentEditable) {
      // Focusing an editor reveals the insertion line, even when the
      // editable block spans many viewports.
      const css = getComputedStyle(n);
      const h = parseFloat(css.lineHeight) || parseFloat(css.fontSize)*1.2;
      if (h > 0) r[3] = Math.min(r[3],h);
    }
    // What an inner scroller cuts off is nothing to show further out.
    for (const [q, sx, sy] of ports) {
      const [w, h, top, left] = $.metrics(q, 'scrollport'), b = $.rect(q);
      const l = b[0] + left - shiftX + sx, t = b[1] + top - shiftY + sy, cut = (v, lo, hi) => Math.max(lo, Math.min(v, hi));
      const x1 = cut(r[0] + r[2], l, l + w), y1 = cut(r[1] + r[3], t, t + h);
      r[0] = cut(r[0], l, l + w); r[1] = cut(r[1], t, t + h);
      r[2] = x1 - r[0]; r[3] = y1 - r[1];
    }
    let vx, vy;
    if (isRoot) { vx = m[3]; vy = m[2]; } else { const b = $.rect(p); vx = b[0] + m[3]; vy = b[1] + m[2]; }
    let w = m[0], h = m[1];
    const pinched = isRoot && visual.scale > 1;
    if (pinched) { vx += visual.x; vy += visual.y; w /= visual.scale; h /= visual.scale; }
    if (o.ifNeeded && !focus && r[0] >= vx && r[1] >= vy && r[0] + r[2] <= vx + w && r[1] + r[3] <= vy + h) {
      if (o.container === 'nearest') break;
      continue;
    }
    const css = o.ifNeeded && !area && !focus ? null : getComputedStyle(p);
    const pad = (side, size) => {
      if (!css) return 0;
      if ((side === 'top' || side === 'bottom') && stuck[3] !== 0) return 0;
      if ((side === 'left' || side === 'right') && stuck[2] !== 0) return 0;
      return usedScrollPadding(css, side, size);
    };
    const x0 = vx + pad('left', w), x1 = vx + w - pad('right', w), y0 = vy + pad('top', h), y1 = vy + h - pad('bottom', h);
    // Focus brings what is out of sight to the middle. What shows in part is
    // completed up or down, but stays where it is sideways.
    // scrollIntoViewIfNeeded does the same, but completes it in both directions.
    const seek = o.ifNeeded && !focus && o.block === 'center';
    const offX = (focus || seek) && (r[0] >= x1 || r[0] + r[2] <= x0), offY = (focus || seek) && (r[1] >= y1 || r[1] + r[3] <= y0);
    let dx = focus && !offX ? 0 : alignTo(offX ? 'center' : seek ? 'nearest' : inline, r[0] - ml, r[0] + r[2] + mr, x0, x1);
    let dy = alignTo(offY ? 'center' : seek ? 'nearest' : block, r[1] - mt, r[1] + r[3] + mb, y0, y1);
    if (area || seek) {
      const scale = G.devicePixelRatio || 1;
      dy = Math.round(dy * scale) / scale;
      if (seek) dx = Math.round(dx * scale) / scale;
    }
    // A page that is zoomed in moves within what it shows first.
    if (pinched) {
      const nx = Math.max(0, Math.min(m[0] - w, visual.x + dx)), ny = Math.max(0, Math.min(m[1] - h, visual.y + dy));
      if (nx !== visual.x || ny !== visual.y) {
        dx -= nx - visual.x; dy -= ny - visual.y;
        visual.x = nx; visual.y = ny;
        setTimeout(() => fireSimple(G.visualViewport, 'scroll'), 0);
      }
    }
    if (!dx && !dy) { if (!o.ifNeeded) scrollAims.set(p, { node: n, column: o.column }); }
    else {
      const job = K.scroll(isRoot ? document : p,m[7]+dx,m[6]+dy,null,behavior);
      if (!o.ifNeeded) scrollAims.set(p, { node: n, column: o.column });
      if (job) {
        // Outer scrollports must see the final inner position, even
        // though the inner box hasn't moved on screen yet.
        shiftX += job.x - m[7];
        shiftY += job.y - m[6];
        pending.push(job.promise);
      }
    }
    ports.push([p, shiftX, shiftY]);
    // Nearest stops at the first scrollport even if alignment is already satisfied.
    if (o.container === 'nearest' || p === o.until) break;
  }
  if (o.until) return pending[0];
  if (K.frameParent && !K.left && o.container !== 'nearest' && !o.ifNeeded) {
    const r = area ? area() : $.rect(n);
    if (!r) return;
    const job = K.frameParent.revealChild(K.framePlace, [r[0] - shiftX, r[1] - shiftY, r[2], r[3]], {block, inline, behavior, physical:true});
    if (job) pending.push(job);
  }
  if (pending.length === 1) return pending[0];
  if (pending.length) return new Promise(resolve => {
    let remaining = pending.length;
    for (const promise of pending) promise.then(result => {
      if (result.interrupted || !--remaining) resolve(result);
    });
  });
};
// Scroll the embedder to what was revealed in a same-origin frame. Project
// all four corners because the frame itself can be rotated or reflected.
K.revealChild = (place, [x,y,w,h], options) => {
  const el = K.elementAt(place);
  if (!el) return;
  return K.reveal(el, options, () => {
    const p = $.framePoints(el, [x,y, x+w,y, x+w,y+h, x,y+h], false);
    if (!p) return;
    const l = Math.min(p[0],p[2],p[4],p[6]), t = Math.min(p[1],p[3],p[5],p[7]);
    return [l,t,Math.max(p[0],p[2],p[4],p[6])-l,Math.max(p[1],p[3],p[5],p[7])-t];
  });
};

// ------------------------------------------------------------------ focus
const isFirstSummary = n => {
  if ($.ns(n) !== 0 || $.name(n) !== 'summary') return false;
  const p = $.parent(n);
  if (!p || $.kind(p) !== 1 || $.ns(p) !== 0 || $.name(p) !== 'details') return false;
  for (let c = $.first(p); c; c = $.next(c)) if ($.kind(c) === 1 && $.ns(c) === 0 && $.name(c) === 'summary') return c === n;
  return false;
};
// A details element without a summary shows one of its own. Pages can't reach
// it: what happens to it happens to the details element, and `HIT_LABEL` says
// that it was there. It takes the focus unless the details element does.
const HIT_LABEL = $.symbol('hit label');
const ownSummary = n => {
  if ($.kind(n) !== 1 || $.name(n) !== 'details' || $.ns(n) !== 0) return false;
  for (let c = $.first(n); c; c = $.next(c)) if ($.kind(c) === 1 && $.ns(c) === 0 && $.name(c) === 'summary') return false;
  return true;
};
const labelStop = n => ownSummary(n) && $.attr(n, 'tabindex') === null && $.attr(n, 'contenteditable') === null;
K.defaultTabIndex = n => {
  const ns = $.ns(n), t = $.name(n);
  if (ns === 1 || ns === 2) return t === 'a' ? 0 : -1;
  if (ns !== 0) return -1;
  if (['a', 'area', 'button', 'frame', 'iframe', 'input', 'object', 'select', 'textarea', 'video', 'audio'].includes(t) || isFirstSummary(n) || isPermissionTag(t)) return 0;
  return -1;
};
K.naturallyFocusable = n => {
  const ns = $.ns(n), t = $.name(n);
  if (ns === 1 || ns === 2) return t === 'a' && ($.attr(n, 'href') !== null || (ns === 1 && $.attr(n, 'xlink:href') !== null));
  if (ns !== 0) return false;
  if (t === 'input') return lc($.attr(n, 'type') || '') !== 'hidden';
  if (t === 'a' || t === 'area') return $.attr(n, 'href') !== null;
  if (t === 'summary') return isFirstSummary(n);
  if (t === 'option') { const s = selectOf(n); return !!s && looksBase(s); }
  if (t === 'select') return !(isList(n) && looksBase(n));
  if (t === 'button') { const s = $.parent(n); return !(s && $.name(s) === 'select' && ownButton(s) === n); }
  return isPermissionTag(t) || hasControls(n) || ['textarea', 'iframe'].includes(t) || ($.attr(n, 'contenteditable') !== null && $.attr(n, 'contenteditable') !== 'false');
};
// Does it have a box, or, if its display is contents, does what it's in?
const focusShown = n => {
  // Image map areas use the box of their associated rendered image.
  if ($.name(n)==='area') {
    const map=$.closest(n,'map'), name=map && ($.attr(map,'name') || $.attr(map,'id'));
    return !!name && $.query(docOf(n),'img[usemap],object[usemap]',true).some(img =>
      mapNamed($.attr(img,'usemap'))===name && $.rects(img).length>0 && $.style(img,'visibility')==='visible');
  }
  while ($.style(n, 'display') === 'contents') { const p = $.parent(n); if (!p) return true; n = $.kind(p) === 11 ? $.hostOf(p) : p; if (!n || $.kind(n) !== 1) return true; }
  if ($.rects(n).length > 0) return true;
  // What a canvas shows instead of itself takes the keyboard though it has no box.
  const canvas = $.closest(n, 'canvas');
  if (!canvas || canvas === n || !$.rects(canvas).length) return false;
  for (let p = n; p && p !== canvas; p = $.parent(p)) if ($.style(p, 'display') === 'none') return false;
  return true;
};
const scrollFocusable = n => n !== document.documentElement && n !== document.body &&
  ((/auto|scroll/.test($.style(n, 'overflow-y')) && $.metrics(n)[5] > $.metrics(n)[1]) ||
   (/auto|scroll/.test($.style(n, 'overflow-x')) && $.metrics(n)[4] > $.metrics(n)[0]));
const focusable = (n, allowScroll = false) => $.kind(n) === 1 && $.connected(n) && !$.disabled(n) && !blocked(n) && !$.locked(n, false) && (K.naturallyFocusable(n) || labelStop(n) || ($.ns(n) === 1 && $.name(n) === 'svg' && n === docOf(n).documentElement) || (isDialog(n) && (opened(n) || popShows(n))) || !Number.isNaN(parseInt($.attr(n, 'tabindex'))) || (allowScroll && scrollFocusable(n))) && focusShown(n) && $.style(n, 'visibility') === 'visible';
const isEditable = n => ($.name(n) === 'input' && TYPED.includes(n.type)) || $.name(n) === 'textarea';
const commitChange = n => { if (isEditable(n) && n[EDITED]) { syncControl(n, true); hide(n, EDITED, false); if (n.value !== n[FOCUSV]) { hide(n, FOCUSV, n.value); fireSimple(n, 'change', true); } } };
const EDITED = $.symbol('edited by the user');
const isRadio = n => $.name(n) === 'input' && n.type === 'radio';
// Autofocus is decided at a rendering opportunity, in insertion order.
// A later insertion of the same element moves it to the end of the queue.
let autofocusQueue, autofocusDone = false;
K.offerAutofocus = (element, owner = K) => {
  if (autofocusDone || !K.may('scripts') || !K.may('same-origin') || K.left) return;
  if (K.frameParent) { K.frameParent.offerAutofocus(element,owner); return; }
  if (!autofocusQueue) {
    autofocusQueue = new Map();
    G.requestAnimationFrame(() => {});
  }
  autofocusQueue.delete(element);
  autofocusQueue.set(element,owner);
};
K.tryAutofocus = element => {
  if (K.left || !$.connected(element) || docOf(element)!==document) return false;
  if (K.sheets) return null;
  if (K.fragmentTarget) return false;
  if ($.closest(element, 'dialog,[popover]')) return false;
  const target=delegates(element) ? focusDelegate(element,false) : element;
  if (!target || !focusable(target)) return false;
  K.focus(target);
  return true;
};
K.flushAutofocus = () => {
  if (!autofocusQueue) return;
  if ($.focus() || K.focusOwner.current !== K || K.fragmentTarget) autofocusDone=true;
  if (!autofocusDone) for (const [el,owner] of autofocusQueue) {
    const focused=owner.tryAutofocus(el);
    if (focused===null) { G.requestAnimationFrame(() => {}); return; }
    autofocusQueue.delete(el);
    if (focused) { autofocusDone=true; break; }
  }
  autofocusQueue=null;
};
// Before a frame is shown, the focus leaves what can't have it any more.
let focusFixedAt = -1, focusTimer = false;
K.fixFocus = () => {
  const n = $.focus();
  if (!n || focusFixedAt === $.renderVersion() || $.partAt(3)) return;
  if (!focusable(n, true)) K.focus(null);
  focusFixedAt = $.renderVersion();
};
K.fixFocusSoon = () => {
  if (focusTimer || K.rafOn || !$.focus() || focusFixedAt === $.renderVersion()) return;
  focusTimer = true;
  setTimeout(() => { focusTimer = false; if (!K.rafOn) K.fixFocus(); }, 16);
};
const radioFocusHistory = new WeakMap();
let radioFocusSerial = 0;
// Once a script takes the choice away, a group starts from its first button again.
const forgetRadios = n => { for (const r of radioGroup(n)) radioFocusHistory.delete(r); };
K.focus = (n, o) => {
  // Was what was pressed last something that takes the focus? Then scripts that
  // move the focus go on with that.
  if (o && o.mouse) K.pointed = !!n;
  let old = $.focus();
  if (n && delegates(n)) { if (old && flatHas(n, old)) return; n = blocked(n) ? null : focusDelegate(n, false); if (!n) return; }
  const switchWindow = (n || o?.mouse) && K.realms && K.focusOwner.current !== K;
  // Repeating focus on the active element needs no geometry read.
  if (n && old === n && !switchWindow && !K.frameKey(n) && !$.partAt(3)) return;
  if (n && !focusable(n, true)) {
    // A label that can't have the focus itself passes it on.
    const c = !o?.mouse && $.name(n) === 'label' && $.ns(n) === 0 && labelControl(n);
    if (c && focusable(c, true)) K.focus(c, o);
    return;
  }
  if (n && old === n && K.frameKey(n)) { K.focusFrame(n); return; }
  if (switchWindow) {
    K.focusWindow();
    if (K.focusOwner.current !== K) return;
    old = $.focus();
  }
  const part = $.partAt(3), was = part ? $.parent(part) : old;
  if (old === n && !part) return;
  if (K.navigationFocus) K.navigationFocus();
  // shown to have it, unless it was a mouse that gave it to what isn't typed in
  const seen = !!n && (o && o.focusVisible !== undefined ? !!o.focusVisible : isEditable(n) || n.isContentEditable || !!K.keyed || (!(o && o.mouse) && !K.pointed));
  if (old) {
    keyReleased();
    if (composing?.n === old) endComposition();
    const history = treeState.undoStacks.get(old);
    if (history) history.group = null;
    commitChange(old);
    $.focus(null);
    $.partAt(3, null);
    if ($.name(old) === 'input' && isEditable(old) && $.connected(old) && (old.scrollLeft || old.scrollTop)) K.scroll(old,0,0);
    if (!K.tabBlurred) {
      const init = { view: G, composed: true, relatedTarget: o?.next || n, [HIT_PSEUDO]: partPseudo(part) };
      fire(was, new FocusEvent('blur', init));
      fire(was, new FocusEvent('focusout', { ...init, bubbles: true }));
    }
    if ($.focus() !== null && $.focus() !== n) return;
  }
  if (!n) return;
  $.focus(n, seen);
  tabStartsAt(n);
  K.caretSince = K.now();
  if (isRadio(n)) radioFocusHistory.set(n, ++radioFocusSerial);
  rememberItem(n);
  if (K.frameKey(n)) K.focusFrame(n);
  else if (!switchWindow && (K.inFrame || K.frameCount())) $.post('focus', '{}');
  if (isEditable(n)) {
    if (selecting) {
      selecting = null;
      const p = $.parent(n);
      if (p && $.root(p) === document) {
        const idx = $.kids(p, false).indexOf(n);
        if (idx >= 0) selectFrom(theSelection, p, idx, p, idx);
      }
    }
  }
  else if (!o?.mouse && richHost(n)) {
    const cur = selRange0();
    if (!cur || !$.contains(n, cur.startContainer)) placeCaretStart(n);
  }
  // What was pressed is in sight, but the whole of a select has to be to open.
  if (!(o && (o.preventScroll || o.mouse && $.name(n) !== 'select'))) {
    if (isEditable(n)) {
      const r = editRange(n);
      revealCaret(n, r.dir === 'backward' ? r.start : r.end, true);
    }
    K.reveal(n, { ifNeeded: true, focus: true });
  }
  if (K.tabBlurred) return;
  fire(n, new FocusEvent('focus', { view: G, composed: true, relatedTarget: was }));
  if ($.focus() === n) fire(n, new FocusEvent('focusin', { view: G, bubbles: true, composed: true, relatedTarget: was }));
};
hide(Document.prototype, K.FOCUS_IN, (n, o) => K.focus(n, o));
K.focusFragment = n => {
  if (focusable(n, true) || (delegates(n) && !blocked(n) && !!focusDelegate(n, false))) {
    K.focus(n, { preventScroll: true });
  } else {
    K.focus(null);
    tabStartsAt(n);
  }
};
hide(Document.prototype, K.BLUR_IN, n => {
  const now = $.focus();
  if (now && (now === n || (delegates(n) && !$.contains(n, now) && n.matches(':focus')))) K.focus(null);
});
// Whether a press on what is in an element gives the focus to it, or to what it chooses.
const takesClick = n => focusable(n) || (delegates(n) && !blocked(n) && (flatHas(n, $.focus()) || !!focusDelegate(n, false)));
// A local frame occupies one place in its parent's tab order, but
// keyboard focus goes straight to the first or last control inside it.
// At the outer boundary the headless shell clears focus for one step.
K.advanceTab = (current, backward, entering = false) => {
  const next = entering || current !== $.focus() ? nextTabFocus(current, backward) : tabStop(backward);
  if (next) {
    const child = K.frameInner(next);
    if (child) return child.advanceTab(null, backward, true);
    if (frameOf(next)?.remote) { $.post('tabOn', JSON.stringify({ key: K.frameKey(next), backward })); return; }
    focusStop(next);
    return;
  }
  if (!entering && K.frameParent) {
    const frame = K.frameParent.elementAt(K.framePlace);
    if (frame) return K.frameParent.advanceTab(frame, backward);
  }
  if (!entering && !K.frameParent && K.inFrame) { $.post('tabOn', JSON.stringify({ backward })); return; }
  tabStartsAt(null);
  if (K.focusOwner.current !== K) K.focusWindow();
  else K.focus(null);
};

// ------------------------------------------------------- click activation
const hasActivation = n => {
  const t = $.name(n);
  if ($.ns(n) === 1) return t === 'a' && ($.attr(n,'href') !== null || $.attr(n,'xlink:href') !== null);
  if ($.ns(n) !== 0) return false;
  if (t === 'input') return n.type === 'checkbox' || n.type === 'radio' || n.type === 'submit' || n.type === 'image' || n.type === 'reset' || n.type === 'file' || $.attr(n, 'popovertarget') !== null;
  if (t === 'button') return n.type === 'submit' || n.type === 'reset' || $.attr(n, 'popovertarget') !== null || $.attr(n, 'commandfor') !== null;
  if (t === 'a' || t === 'area') return $.attr(n, 'href') !== null;
  if (t === 'label' || isPermissionTag(t)) return true;
  if (t === 'summary') { const d = $.parent(n); return !!d && $.name(d) === 'details' && $.ns(d) === 0 && $.kids(d, true).find(c => $.name(c) === 'summary' && $.ns(c) === 0) === n; }
  return false;
};
const ACTIVE_TAGS = new Set(['a', 'area', 'button', 'input', 'label', 'summary']);
const FORWARDED = ['pointerId', 'pointerType', 'isPrimary', 'clientX', 'clientY', 'screenX', 'screenY', 'button', 'buttons', 'altKey', 'ctrlKey', 'metaKey', 'shiftKey'];
const isInteractive = n => { if ($.ns(n) !== 0) return $.ns(n) === 1 && $.name(n) === 'a' && ($.attr(n, 'href') ?? $.attr(n, 'xlink:href')) !== null; const t = $.name(n); return ['button', 'details', 'embed', 'iframe', 'label', 'select', 'textarea'].includes(t) || (t === 'input' && n.type !== 'hidden') || (t === 'a' && $.attr(n, 'href') !== null) || ((t === 'audio' || t === 'video') && $.attr(n, 'controls') !== null) || (t === 'img' && $.attr(n, 'usemap') !== null); };
// What a user changes goes straight to the control. A page can watch a control
// with an accessor of its own on the element, as React does, and must find there
// that the state is no longer what it last saw.
const settersOf = proto => { const own = k => Object.getOwnPropertyDescriptor(proto, k)?.set; return { value: own('value'), checked: own('checked'), indeterminate: own('indeterminate') }; };
const INPUT_SET = settersOf(HTMLInputElement.prototype), AREA_SET = settersOf(HTMLTextAreaElement.prototype);
const userSets = (n, k, v) => { Reflect.apply(($.name(n) === 'textarea' ? AREA_SET : INPUT_SET)[k], n, [v]); };
const toggleInput = (n, trusted = true) => { syncControl(n, trusted); fire(n, new Event('input', { bubbles: true, composed: true })); fireSimple(n, 'change', true); };
// CDP can commit a value without synthesizing keystrokes or a click.
// Validate the whole selection before changing any option.
const changeControl = (n, value) => {
  const tag = $.name(n), input = tag === 'input', type = input ? n.type : '';
  if ($.ns(n) !== 0 || (!input && tag !== 'textarea' && tag !== 'select') ||
      ['hidden','file','button','image','reset','submit'].includes(type)) return 'not a form control a user can set';
  if ($.disabled(n)) return 'control is disabled';
  if (type === 'checkbox' || type === 'radio') {
    const checked = type === 'checkbox' ? value === true : n.value === str(value);
    if (n.checked === checked) return false;
    userSets(n, 'checked', checked);
  } else if (tag === 'select') {
    const many = n.multiple && Array.isArray(value);
    const requested = many ? value.map(str) : [value == null ? '' : str(value)];
    const options = optionsOf(n);
    const offered = options.filter(o => !$.disabled(o));
    if (requested.some(v => !offered.some(o => o.value === v))) return 'no such option';
    if (many) {
      const changes = options.filter(o => o.selected !== (offered.includes(o) && requested.includes(o.value)));
      if (!changes.length) return false;
      for (const o of changes) o.selected = !o.selected;
    } else {
      const chosen = offered.find(o => o.value === requested[0]);
      if (chosen.selected && selectedOptions(n).length === 1) return false;
      pickOption(n, chosen);
    }
  } else {
    if (n.readOnly) return 'control is read-only';
    const want = value == null ? '' : str(value);
    if (n.value === want) return false;
    userSets(n, 'value', want);
  }
  fire(n, new InputEvent('input', { bubbles:true, composed:true }));
  fireSimple(n, 'change', true);
  return true;
};
K.setControlValue = (n, value) => {
  if (!n) return {changed:false, error:'no such node'};
  const change = changeControl(n, value);
  let current = '';
  try { current = str(n.value ?? ''); } catch {}
  return {changed:change === true, value:current, error:typeof change === 'string' ? change : undefined};
};
K.click = (target, ev, trusted, onLabel = false) => {
  if (onLabel) {
    if (!fire(target, ev)) return false;
    if (ownSummary(target)) target.open = !target.open;
    return true;
  }
  // Use dispatch's path after retargeting and disabled-control truncation.
  // Listeners can move a slotted target before the label forwards its click.
  const path = [];
  let a, type, before, undo;
  const prepare = (entries, plain) => {
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      let n = entry;
      if (!plain) n = entry.at;
      if (!$.isNode(n) || $.kind(n) !== 1) continue;
      if (!ev[EV].bubbles && i && (plain || !entry.target)) continue;
      path.push(n);
      if (!a && hasActivation(n) && ($.name(n) !== 'label' || labelControl(n))) a = n;
    }
    if (!a || $.name(a) !== 'input' || $.ns(a) !== 0) return;
    type = a.type;
    if (type !== 'checkbox' && type !== 'radio') return;
    before = a.checked;
    const ind = a.indeterminate;
    let prev;
    if (type === 'checkbox') {
      userSets(a, 'checked', !before);
      userSets(a, 'indeterminate', false);
    } else {
      prev = chosenRadios(a)[0];
      userSets(a, 'checked', true);
    }
    undo = () => { userSets(a, 'checked', before); userSets(a, 'indeterminate', ind); if (prev) userSets(prev, 'checked', true); };
  };
  let accepted;
  if (trusted) accepted = fire(target, ev, prepare);
  else accepted = dispatch(target, ev, undefined, prepare);
  if (!accepted) {
    if (undo) undo();
    return false;
  }
  if (undo) {
    if (a.type !== type) clickWorks(a, target, ev, trusted, path);
    else if (a.checked !== before && $.connected(a)) toggleInput(a, trusted);
    return true;
  }
  for (const n of path) {
    const name = $.name(n);
    if ((ACTIVE_TAGS.has(name) || isPermissionTag(name)) && clickWorks(n, target, ev, trusted, path)) break;
  }
  return true;
};
// https://html.spec.whatwg.org/multipage/links.html#hyperlink-auditing
const tellPing = (a, href) => {
  if (!/^https?:/.test(href)) return;
  for (const word of $.attr(a, 'ping').split(/[ \t\n\f\r]+/)) {
    const url = word && resolved(word);
    if (!url || !/^https?:/.test(url)) continue;
    const own = new URL(url).origin === K.originHere(), headers = [['ping-to', href], ['content-type', 'text/ping']];
    if (own || !/^https:/.test(K.url)) headers.push(['ping-from', K.url]);
    loadURL({ kind: 'fetch', initiator: 'ping', stream: true, url, method: 'POST', headers, body: 'PING', mode: 'no-cors', credentials: 'include', policy: 'no-referrer', keepalive: true }, () => {});
  }
};
// What a click does at one of the elements it went through, now that all have heard
// of it. False if it does nothing there, or leaves the click to what the element is in.
const clickWorks = (a, target, ev, trusted, path) => {
  if ($.ns(a) !== 0 && !($.ns(a) === 1 && $.name(a) === 'a')) return false;
  const t = $.name(a) === 'input' || $.name(a) === 'button' ? a.type : '';
  switch ($.name(a)) {
    case 'geolocation': case 'usermedia':
      if (trusted) K.requestFeature(a);
      return true;
    case 'a': case 'area': {
      const link = $.attr(a, 'href') ?? $.attr(a, 'xlink:href');
      if (link === null) return false;
      if (richHost(a)) return true;
      const href = resolved(link);
      if (href === null) return true;
      if ($.attr(a, 'ping')) tellPing(a, href);
      const to = targetOf(a, $.attr(a, 'target'));
      const name = $.attr(a, 'download');
      if (name !== null) {
        const download = {url:href,name};
        if (K.navigate) K.navigate({url:href,type:'push',source:a,user:trusted,download});
        else $.post('download',JSON.stringify(download));
        return true;
      }
      // The target drops pending forms only once navigation is accepted.
      const low = lc(to);
      if (low === '_top' || low === '_parent') openWindow(href, low, undefined, a, null, trusted);
      else if (to && low !== '_self' && low !== '_blank' && goNear(to, k => k.navigateTarget(href, null, a, trusted), k => k.frameNamed(to, href, null, a, trusted))) return true;
      else if (to && low !== '_self') openWindow(href, to, undefined, a, null, trusted);
      else goTo(href, false, a, trusted);
      return true;
    }
    case 'input': case 'button':
      if ($.disabled(a)) return true;
      if ($.name(a) === 'button' && $.attr(a, 'commandfor') !== null && !(formOf(a) && lc($.attr(a, 'type') || '') !== 'button')) { K.buttonWorks(a, target); return false; }
      if (t === 'submit' || t === 'image') {
        const f = formOf(a);
        if (f) {
          if ($.connected(f)) {
            // Only a click at a place chooses a coordinate: one of a pointing
            // device or an event the page made, but no key and not click().
            if (t === 'image') hide(a, CLICKED, a === target && !(ev.pointerId < 0) && (!trusted || ev.detail > 0) ? [ev.offsetX, ev.offsetY] : [0, 0]);
            K.requestSubmit(f, a, trusted);
          }
          return true;
        }
      }
      if (t === 'reset') {
        const form = formOf(a);
        if (form) { resetForm(form, true); return true; }
      }
      if ($.attr(a, 'popovertarget') !== null) K.buttonWorks(a, target);
      if (t !== 'file' || $.name(a) !== 'input') return false;
      $.fileChooser(a, $.attr(a, 'multiple') !== null);
      return true;
    case 'label': {
      const c = labelControl(a);
      // A label for nothing leaves the click to what it is in.
      if (!c) return false;
      for (const n of path) {
        if (n === a) break;
        if (n === c || isInteractive(n)) return true;
      }
      if ($.disabled(c)) return true;
      if (trusted) { K.focus(c); if ($.name(c) === 'select' && !isList(c)) openSelect(c); }
      K.click(c, new PointerEvent('click', { bubbles: true, cancelable: true, composed: true, view: G, detail: ev.detail, ...FORWARDED.reduce((o, k) => ({ ...o, [k]: ev[k] }), {}) }), trusted);
      return true;
    }
    case 'summary': {
      if (!hasActivation(a)) return false;
      for (let n = target; n && n !== a; n = flatUp(n)) if ($.kind(n) === 1 && isInteractive(n)) return false;
      const d = $.parent(a);
      d.open = !d.open;
      return true;
    }
  }
  return false;
};

// ------------------------------------------------------------------ forms
const isSubmitButton = n => {
  if ($.ns(n) !== 0) return false;
  const tag = $.name(n);
  if (tag === 'button') return n.type === 'submit';
  if (tag === 'input') { const type = n.type; return type === 'submit' || type === 'image'; }
  return false;
};
const BUILDING = $.symbol('building'), CLICKED = $.symbol('clicked');
// A textarea's value with the lines it is shown in, if it asks for that.
const hardWrapped = n => {
  const v = n.value;
  if (lc($.attr(n, 'wrap') || '') !== 'hard' || !v || !$.connected(n)) return v;
  let out = '', from = 0;
  for (const at of $.rangeRect(n, -1, 0)) { out += v.slice(from, at) + '\n'; from = at; }
  return out + v.slice(from);
};
// The names and values a form sends; null while it is already at it.
K.formEntries = (form, submitter, encoding = 'UTF-8') => {
  if (form[BUILDING]) return null;
  hide(form, BUILDING, true);
  try {
    const list = [], add = (n, v) => list.push([n.toWellFormed(), typeof v === 'string' ? v.toWellFormed() : v]);
    for (const c of formControls(form)) {
      const t = $.name(c), type = t === 'input' || t === 'button' ? c.type : '';
      if ($.disabled(c) || $.closest(c, 'datalist') || ((t === 'button' || (t === 'input' && /^(submit|image|reset|button)$/.test(type))) && c !== submitter)) continue;
      if (t === 'input' && (type === 'checkbox' || type === 'radio') && !c.checked) continue;
      const name = $.attr(c, 'name') || '';
      if (t === 'input' && type === 'image') { const at = c[CLICKED] || [0, 0], p = name ? name + '.' : ''; add(p + 'x', String(Math.max(0, Math.trunc(at[0])))); add(p + 'y', String(Math.max(0, Math.trunc(at[1])))); continue; }
      const state = c[FORMVALUE];
      if (state !== undefined) { if (state instanceof FormData) for (const [k, v] of state._l) add(k, v); else if (state !== null && name) add(name, state); continue; }
      if (!name || t === 'fieldset' || t === 'output' || t === 'object' || t === 'img' || customs.has(t)) continue;
      if (t === 'select') { for (const o of selectedOptions(c)) if (!$.disabled(o)) add(name, o.value); }
      else if (type === 'checkbox' || type === 'radio') add(name, $.attr(c, 'value') ?? 'on');
      else if (type === 'file') { const fs = filesOf(c); if (!fs || !fs.length) add(name, makeFile('', '', 'application/octet-stream')); else for (let i = 0; i < fs.length; i++) add(name, fs[i]); }
      else if (type === 'hidden' && lc(name) === '_charset_') add(name, encoding);
      else add(name, t === 'textarea' ? hardWrapped(c) : c.value);
      const dir = $.attr(c, 'dirname');
      if (dir && (t === 'textarea' || /^(hidden|text|search|tel|url|email|password|submit|reset|button)$/.test(type))) add(dir, $.matches(c, ':dir(rtl)') ? 'rtl' : 'ltr');
    }
    const data = new FormData();
    data._l = list;
    fire(form, new G.FormDataEvent('formdata', { bubbles: true, formData: data }));
    return data._l.slice();
  } finally { hide(form, BUILDING, false); }
};
const FORMVALUE = $.symbol('form value');
// Names and values as application/x-www-form-urlencoded, in an encoding.
const urlencoded = (list, encoding) => {
  const one = s => (encoding === 'UTF-8' || !/[^\0-\x7f]/.test(s) ? encodeForm(s) : encodedText(s, encoding).replace(/[^*\-.0-9A-Z_a-z ]/g, c => hexByte(c.charCodeAt(0))).replace(/ /g, '+'));
  return list.map(([k, v]) => one(crlf(k)) + '=' + one(crlf(isWebBlob(v) ? v.name : v))).join('&');
};
// The name of the window a link or form opens in, its own or the document's base's.
const targetOf = (n, name) => {
  if (name === null) name = $.attr($.query(docOf(n), 'base[target]', false) ?? n, 'target');
  return !name ? '' : /[\t\n\r]/.test(name) && name.includes('<') ? '_blank' : name;
};
// The keeper of the window whose document a node is in now, if there is one.
const homeOf = n => {
  const d = docOf(n);
  if (d === G.document) return K;
  let top = K;
  while (top.frameParent && !top.frameParent.left) top = top.frameParent;
  // Or a window that this one opened.
  return top.homeOf(d) || keeperOf(d.defaultView) || null;
};
// Only the latest planned submission to a given browsing context runs.
const plannedForms = new Map(), PLANNED = $.symbol('planned submission');
K.submitForm = (form, btn, user = false, asked = false) => {
  const home = homeOf(form);
  if (home !== K) { home?.submitForm(form, btn, user, asked); return; }
  if (!$.connected(form) || !K.may('forms')) return;
  K.formSent(form);
  const at = (n, d) => (btn && $.attr(btn, 'form' + n) !== null ? $.attr(btn, 'form' + n) : $.attr(form, n)) ?? d;
  let encoding = outEncoding();
  const accept = $.attr(form, 'accept-charset');
  if (accept !== null) { encoding = 'UTF-8'; for (const l of accept.split(/[\t\n\f\r ]+/)) { const e = l && encodingNamed(l); if (e) { encoding = e.startsWith('UTF-16') || e === 'replacement' ? 'UTF-8' : e; break; } } }
  const list = K.formEntries(form, btn, encoding);
  if (list === null || !$.connected(form)) return;
  // The HTML submission algorithm reads these after firing formdata.
  const method = lc(at('method', 'get'));
  if (method === 'dialog') { const d = $.closest(form, 'dialog'); if (d && $.attr(d, 'open') !== null) closeDialog(d, btn ? (btn[CLICKED] && btn.type === 'image' ? btn[CLICKED].join() : $.attr(btn, 'value')) : '', null); return; }
  let u = resolveURL(at('action', '') || K.url);
  if (!u) return;
  const target = targetOf(form, at('target', null)), go = o => {
    const to = lc(target), url = hrefOf(u), source = btn || form;
    const self = !to || to === '_self' || !K.inFrame && (to === '_top' || to === '_parent');
    const key = self ? G : to === '_blank' ? o : target;
    if (policies.length) { if (!mayLoad('form-action', url)) return; o.form = true; }
    if (self && !user && !K.loadComplete && !plannedForms.has(key)) o.replace = true;
    // What submit() planned while the page heard of the click or the submission never comes.
    if (asked) for (const [k, was] of plannedForms) if (was === form[PLANNED]) plannedForms.delete(k);
    plannedForms.set(key,o);
    const cancel = () => { if (plannedForms.get(key) === o) plannedForms.delete(key); };
    const release = planTargetForm(target, cancel, url.startsWith('javascript:'));
    hide(form, PLANNED, o);
    // The request bytes are fixed. The target's navigate event, in
    // contrast, observes a fresh entry list when its task runs.
    const entries = method === 'post' && u.scheme !== 'javascript' ? () => K.formEntries(form,btn,encoding) : null;
    queueTask(() => {
      release?.();
      if (plannedForms.get(key) !== o) return;
      plannedForms.delete(key);
      if (!K.left) formTo(target,url,o,form,source,user,entries);
    });
  };
  if (u.scheme === 'javascript') { go({}); return; }
  if (method !== 'post') {
    if (u.scheme !== 'mailto' && u.scheme !== 'data') {
      // The action may be shared or already have a serialized href.
      u = cloneURL(u);
      u.query = urlencoded(list, encoding);
    }
    go({});
    return;
  }
  const enc = lc(at('enctype', ''));
  if (enc === 'multipart/form-data') { const [b, type] = multipart(list, encoding); go({ method: 'POST', body: b, contentType: type }); }
  else if (enc === 'text/plain') go({ method: 'POST', body: encodedText(list.map(([k, v]) => `${crlf(k)}=${crlf(isWebBlob(v) ? v.name : v)}\r\n`).join(''), encoding), contentType: 'text/plain' });
  else go({ method: 'POST', body: urlencoded(list, encoding), contentType: 'application/x-www-form-urlencoded' });
};
// The policy that a link or form has of its own for what the next document
// may know of this one.
const linkPolicy = n => /(?:^|\s)noreferrer(?:\s|$)/i.test($.attr(n, 'rel') || '') ? 'no-referrer' : referrerPolicy($.attr(n, 'referrerpolicy'));
// The window with a name among this one and those around it.
const windowNear = name => {
  if (!name || name[0] === '_') return null;
  if (G.name === name) return K;
  if (!K.sandbox) for (let k = K.frameParent; k && !k.left; k = k.frameParent) if (k.window().name === name) return k;
  return null;
};
// Sends a link or form to the window with a name: this one, one around it,
// a frame in this one or a frame of one around it.
const goNear = (name, go, inside) => {
  const near = windowNear(name);
  if (near) { go(near); return true; }
  if (inside(K)) return true;
  if (!K.sandbox) for (let k = K.frameParent; k && !k.left; k = k.frameParent) if (inside(k)) return true;
  return false;
};
// Resolve in the same order as formTo. Release the target's reference
// even when another submission wins or the source document goes away.
const planTargetForm = (target, cancel, script) => {
  const t = lc(target);
  if (!t || t === '_self') return K.planForm(cancel, script);
  if (t === '_blank') return;
  if (t === '_parent' || t === '_top') {
    if (!K.inFrame) return K.planForm(cancel, script);
    return localAncestor(t)?.planForm(cancel, script);
  }
  let release;
  if (goNear(target, k => { release = k.planForm(cancel, script); }, k => {
    release = k.planFrameForm(target, cancel, script);
    return !!release;
  })) return release;
  if (openedAs(target)) return popupKeeper(named.get(target))?.planForm(cancel, script);
};
// Navigates the window a form or link names.
K.navigateTarget = (url,o,source,user,entries) => {
  if (!entries) return goTo(url,!!o?.replace,source,user,true);
  checkLocationNavigation();
  let data = null;
  if (K.navigate) { data = new FormData(); data._l = entries() || []; }
  navigate(url,o,source,user,data,true);
};
const formTo = (target, url, o, n, source, user, entries) => {
  const to = lc(target);
  if (to === '' || to === '_self') { K.navigateTarget(url,o,source,user,entries); return; }
  if (to === '_top' || to === '_parent') { openWindow(url, to, undefined, source, o, user, entries); return; }
  if (to !== '_blank' && goNear(target, k => k.navigateTarget(url, o, source, user, entries), k => k.frameNamed(target, url, o, source, user, entries))) return;
  openWindow(url, target, undefined, n, o, user, entries);
};
K.requestSubmit = (form, btn, user = false) => {
  if (!$.connected(form) || form[SUBMITTING]) return;
  hide(form, SUBMITTING, true);
  try {
    const controls = formControls(form);
    for (const c of controls) {
      const tag = $.name(c);
      if (tag === 'input' || tag === 'textarea' || tag === 'select') syncControl(c, true);
    }
    if ($.attr(form, 'novalidate') === null && !(btn && $.attr(btn, 'formnovalidate') !== null) &&
        !validateControls(controls, true)) return;
    const run = K.formRuns(form);
    if (fire(form, new SubmitEvent('submit', { bubbles: true, cancelable: true, composed: true, submitter: btn, agentInvoked: !!run })) && $.connected(form)) K.submitForm(form, btn, user, true);
    if (run && K.formRuns(form) === run) run.settle();
  } finally { hide(form, SUBMITTING, false); }
};
const SUBMITTING = $.symbol('submitting');
const implicitSubmit = n => {
  const f = formOf(n);
  if (!f) return;
  const all = formControls(f);
  const b = all.find(isSubmitButton);
  if (b) { if (!$.disabled(b)) K.click(b, new PointerEvent('click', { bubbles: true, cancelable: true, composed: true, view: G, pointerId: -1 }), true); return; }
  if (all.filter(c => $.name(c) === 'input' && TYPED.includes(c.type)).length <= 1) K.requestSubmit(f, null);
};

// ----------------------------------------------------------- text editing
const editRange = n => { const len = rawValue(n).length; let r = n[SELR]; if (!r) r = hide(n, SELR, { start: 0, end: 0, dir: 'none' }); r.start = Math.min(r.start, len); r.end = Math.min(r.end, len); return r; };
const richHost = n => { let h = null; for (; n && $.kind(n) === 1; n = $.parent(n)) { const v = lc($.attr(n, 'contenteditable') ?? 'inherit'); if (v === 'false') break; if (v === '' || v === 'true' || v === 'plaintext-only') h = n; } return h; };
K.richHost = n => richHost($.kind(n) === 1 ? n : $.parent(n));
const caret = (n, s, e = s) => { hide(n, SELR, { start: s, end: e, dir: 'none' }); $.touch(n); };
// Follow the moving end of a keyboard selection. Re-read the caret
// after each inner scroll before deciding whether its parent must move.
const revealCaret = (host, at, inside = false) => {
  if (!host || !$.connected(host)) return;
  if (at !== undefined) {
    if (inside) {
      // Focus scrolls the field itself separately from its ancestors.
      const m = $.metrics(host);
      if (m[0] >= m[4] && m[1] >= m[5]) return;
      if (at === 0 || at === host.value.length) {
        const end = at !== 0;
        const rtl = $.style(host,'direction') === 'rtl';
        const mode = $.style(host,'writing-mode');
        if ($.name(host) === 'input' && mode !== 'horizontal-tb') {
          const reverse = rtl !== (mode === 'sideways-lr');
          K.scroll(host, 0, end ? (reverse ? -1 : 1) * Math.round(m[5]-m[1]) : 0);
        } else {
          K.scroll(host, end ? (rtl ? -1 : 1) * Math.round(m[4]-m[0]) : 0, end ? m[5]-m[1] : 0);
        }
        return;
      }
    }
    K.reveal(host, { ifNeeded: true, container: inside ? 'nearest' : 'all' }, () => $.rangeRect(host,at,at)[0]);
    return;
  }
  const n = theSelection.focusNode, o = theSelection.focusOffset;
  if (!n || !$.contains(host,n)) return;
  K.reveal($.kind(n) === 3 ? $.parent(n) : n, { ifNeeded: true }, () => caretPlace(n,o));
};
const placeCaretStart = host => {
  // Find the first rendered insertion point in tree order. Inline
  // wrappers and collapsed whitespace need not occupy a caret position.
  let node = host, off = 0;
  for (let c = $.first(host); c;) {
    if ($.kind(c) === 3 && $.style($.parent(c), 'visibility') === 'visible') {
      const text = $.data(c);
      const ws = $.style($.parent(c), 'white-space');
      const i = ws === 'normal' || ws === 'nowrap' ? text.search(/[^\t\n\f\r ]/) : 0;
      if (i >= 0 && text.length) { node = c; off = i; break; }
    } else if ($.kind(c) === 1 && $.style(c, 'display') !== 'none') {
      if (lc($.attr(c, 'contenteditable') || '') === 'false') {
        node = $.parent(c);
        while (node !== host && $.style(node, 'display') === 'inline') node = $.parent(node);
        break;
      }
      if (['br', 'hr', 'img', 'input', 'textarea', 'select'].includes($.name(c))) {
        node = $.parent(c);
        off = indexOf(c);
        break;
      }
      if ($.first(c)) { c = $.first(c); continue; }
    }
    while (c !== host && !$.next(c)) c = $.parent(c);
    if (c === host) break;
    c = $.next(c);
  }
  const r = new Range();
  r.setStart(node, off);
  r.setEnd(node, off);
  selected(theSelection, r);
  return r;
};
// A borrowed setter can invalidate a field's history from another frame.
const historyOf = el => {
  let h = treeState.undoStacks.get(el);
  if (h?.document !== document) {
    h = { document, undo: [], redo: [], group: null };
    treeState.undoStacks.set(el, h);
  }
  return h;
};
K.clearControlUndo = el => {
  const h = treeState.undoStacks.get(el);
  if (h) { h.undo.length = 0; h.redo.length = 0; h.group = null; }
};
// History holds the nodes and changed spans of an edit. Serializing the
// host would lose listeners and overwrite later mutations by the page.
const editSelection = host => {
  const r = selRange0();
  if (!r || !$.contains(host, r.startContainer) || !$.contains(host, r.endContainer)) return null;
  return { sc: r.startContainer, so: r.startOffset, ec: r.endContainer, eo: r.endOffset, back: theSelection[SEL].back };
};
const restoreEditSelection = (host, point) => {
  if (!point || !$.contains(host, point.sc) || !$.contains(host, point.ec)) return;
  const {sc, ec, back} = point, so = Math.min(point.so, nodeLen(sc)), eo = Math.min(point.eo, nodeLen(ec));
  if (cmpPoint(sc, so, ec, eo) <= 0) selected(theSelection, newRange(sc, so, ec, eo), back);
};
// A deletion can be a supported command even when there is nothing to
// remove. Keep that distinct from failure and from an actual edit.
const unchangedDeletion = {};
const logEdit = log => { treeState.editLog = log; for (const w of watches.doms) w[4] = !!log; };
const recordEdit = (host, inputType, act, compositionGroup = null) => {
  if (!host || treeState.editLog) return act();
  const h = historyOf(host), start = editSelection(host);
  const changes = [];
  logEdit({ host, changes, removed: new Set() });
  let result;
  try { result = act(); } finally { logEdit(null); }
  if (!changes.length) {
    // Committing the last provisional value can move only the selection.
    // Redo must restore the committed caret.
    if (compositionGroup && h.group === compositionGroup && h.undo.length)
      h.undo[h.undo.length - 1].end = editSelection(host);
    if (result === false || !inputType.startsWith('delete')) return result;
    // At the host boundary a backwards search may finish at an ancestor
    // of the original text. Keep the caret in its original formatting.
    // A newly selected object (e.g. a table) is an intentional selection.
    const r = selRange0();
    if (r?.collapsed && start && start.sc === start.ec && start.so === start.eo &&
        (r.startContainer !== start.sc || r.startOffset !== start.so)) restoreEditSelection(host, start);
    return unchangedDeletion;
  }
  const end = editSelection(host), prev = h.undo[h.undo.length - 1];
  const typing = inputType === 'insertText';
  // Provisional IME replacements share one undo entry even when the
  // IME selects a subrange between updates. Never combine two sessions.
  const continuation = typing && h.group === inputType && prev?.end && start &&
    start.sc === start.ec && start.so === start.eo && start.sc === prev.end.sc && start.so === prev.end.so;
  if (continuation || (compositionGroup && h.group === compositionGroup && prev)) {
    // Bound the cost of joining a long typing run. Undo rewrites a
    // span at a time instead of copying the entire text node per key.
    for (const change of changes) {
      const last = prev.changes[prev.changes.length - 1];
      if (compositionGroup && change.offset !== undefined && last.target === change.target &&
          last.offset === change.offset && !last.split && !change.split && last.value === change.old)
        last.value = change.value;
      else if (last.offset !== undefined && change.offset !== undefined && last.target === change.target &&
          last.old === '' && change.old === '' && last.offset + last.value.length === change.offset &&
          last.value.length + change.value.length <= 256) last.value += change.value;
      else prev.changes.push(change);
    }
    prev.end = end;
  } else {
    h.undo.push({ start, end, changes });
    if (h.undo.length > 100) h.undo.shift();
  }
  h.redo.length = 0;
  h.group = typing ? inputType : compositionGroup;
  return result;
};
const replayEdit = (host, entry, redo) => {
  const {changes} = entry;
  // Wrapping and splitting can move content into temporarily detached
  // nodes. Only follow those subtrees within the transaction.
  const detached = new Set();
  for (const change of changes) {
    if (change.child && change.add === redo && !$.parent(change.child)) detached.add(change.child);
  }
  for (let i = redo ? 0 : changes.length - 1; i >= 0 && i < changes.length; i += redo ? 1 : -1) {
    const change = changes[i], {target, child} = change;
    if (!$.contains(host, target) && !detached.has($.root(target))) continue;
    if (child) {
      if (change.add === redo) {
        if ($.parent(child) || $.contains(child, target)) continue;
        const next = change.next;
        insertNode(target, child, next && $.parent(next) === target ? next : null);
      } else if ($.parent(child) === target) {
        removeNode(child);
        detached.add(child);
      }
      continue;
    }
    const from = redo ? change.old : change.value, to = redo ? change.value : change.old;
    if (change.name) {
      if ($.attr(target, change.name) !== from) continue;
      if (to === null) dropAttr(target, findAttr(target, change.name));
      else setStringAttribute(target, change.name, to);
    } else {
      const offset = change.offset, data = $.data(target);
      if (offset > data.length || data.slice(offset, offset + from.length) !== from) continue;
      // Re-split the live suffix, including text added after undo.
      const suffix = change.split;
      if (suffix && $.parent(suffix) === $.parent(target) && $.next(target) === suffix) {
        if (redo) {
          if ($.data(suffix) !== data.slice(offset)) replaceData(suffix, 0, $.data(suffix).length, data.slice(offset));
          replaceData(target, offset, data.length - offset, '');
        } else {
          replaceData(target, offset, 0, $.data(suffix));
        }
      } else replaceData(target, offset, from.length, to);
    }
  }
  restoreEditSelection(host, redo ? entry.end : entry.start);
};
const recordControlUndo = (n, inputType) => {
  const h = historyOf(n);
  const r = editRange(n);
  if (inputType === 'insertText' && h.group === 'insertText' && h.undo.length &&
      r.start === r.end && r.start === h.caret) return;
  h.undo.push({ value: rawValue(n), start: r.start, end: r.end });
  if (h.undo.length > 100) h.undo.shift();
  h.redo.length = 0;
  h.group = inputType === 'insertText' ? 'insertText' : null;
};
const editTargets = r => r ? [new G.StaticRange({
  startContainer: r.startContainer, startOffset: r.startOffset,
  endContainer: r.endContainer, endOffset: r.endOffset
})] : [];
const finishControlEdit = (n, start, end) => {
  syncControl(n);
  caret(n, start, end);
  revealCaret(n, end);
  const inLight = $.root(n) === document;
  queueTask(() => { fire(inLight ? n : document, new Event('selectionchange', { bubbles: inLight })); });
};
const runHistory = (n, redo, fromExec = false) => {
  const inputType = redo ? 'historyRedo' : 'historyUndo';
  if (isEditable(n)) {
    if (!writableControl(n)) return false;
    const h = historyOf(n);
    const from = redo ? h.redo : h.undo, to = redo ? h.undo : h.redo;
    const snap = from.at(-1);
    if (!snap) return false;
    if (!fromExec && !fire(n, new InputEvent('beforeinput', { bubbles: true, cancelable: true, composed: true, data: null, inputType }))) return false;
    if (!writableControl(n) || from.at(-1) !== snap) return false;
    h.group = null;
    const r = editRange(n);
    to.push({ value: rawValue(n), start: r.start, end: r.end });
    from.pop();
    userEdits(n);
    editValueRanges(n, 0, Infinity, 0);
    $.setValue(n, snap.value);
    finishControlEdit(n, snap.start, snap.end);
    fire(n, new InputEvent('input', { bubbles: true, composed: true, data: null, inputType }));
    return true;
  }
  const host = richHost(n);
  if (!host || !takesEdits(host)) return false;
  const h = historyOf(host);
  const from = redo ? h.redo : h.undo, to = redo ? h.undo : h.redo;
  if (fromExec && !from.length) return false;
  // History operations restore a selection but have no target ranges.
  if (!fromExec && !fire(host, new InputEvent('beforeinput', { bubbles: true, cancelable: true, composed: true, data: null, inputType }))) return false;
  if (!takesEdits(host)) return false;
  h.group = null;
  if (from.length) {
    const entry = from.pop();
    replayEdit(host, entry, redo);
    to.push(entry);
    revealCaret(host);
  }
  fire(host, new InputEvent('input', { bubbles: true, composed: true, data: null, inputType }));
  return true;
};
// Several spaces, tabs and source line breaks can render as one unit.
// beforeinput targets its visible character. The edit removes the
// collapsed characters alongside it, staying within the text node.
const collapsibleBlank = ch => ch === ' ' || ch === '\t' || ch === '\n';
const richDeleteRange = (node, offset, forward, target = false, text = $.data(node)) => {
  const edge = characterEdge(text, offset, forward, true);
  const step = forward ? 1 : -1;
  let i = forward ? offset : offset - 1;
  if (edge === offset + step && collapsibleBlank(text[i])) {
    const ws = $.style(node.parentNode, 'white-space');
    if (ws === 'normal' || ws === 'nowrap' || ws === 'pre-line') {
      // pre-line preserves each hard break and collapses adjacent blanks.
      let newline = -1;
      for (; i >= 0 && i < text.length && collapsibleBlank(text[i]); i += step) {
        if (ws === 'pre-line' && text[i] === '\n') {
          if (newline >= 0) break;
          newline = i;
        }
      }
      const start = forward ? offset : i + 1;
      if (!target) return [start, forward ? i : offset];
      const visible = newline < 0 ? start : newline;
      return [visible, visible + 1];
    }
  }
  return forward ? [offset, edge] : [edge, offset];
};
// Element offsets around selected blocks describe the same visible text as
// the innermost editable endpoints. Keep the enclosing paragraph or list
// item so deleting its contents leaves somewhere to type.
const deletionEdge = (node, offset, end) => {
  while ($.kind(node) === 1) {
    const child = !end && !offset ? $.first(node)
      : end && offset === nodeLen(node) ? $.last(node) : $.kids(node, false)[end ? offset - 1 : offset];
    if (!child || isAtomicEditChild(child)) break;
    // A following block puts its paragraph separator inside the selection.
    if (end && $.next(child) && $.kind(child) === 1 && /^(block|list-item)$/.test($.style(child, 'display'))) break;
    if ($.kind(child) === 3) {
      const text = $.data(child);
      let i = end ? text.length : 0;
      if ((end ? !$.next(child) : !$.prev(child)) && /^(normal|nowrap)$/.test($.style(node, 'white-space'))) {
        while (collapsibleBlank(text[end ? i - 1 : i])) i += end ? -1 : 1;
      }
      if (end ? !i : i === text.length) break;
      return [child, i];
    }
    if ($.kind(child) !== 1 || !$.first(child) || /^(none|table)/.test($.style(child, 'display'))) break;
    node = child;
    offset = end ? nodeLen(node) : 0;
  }
  return [node, offset];
};
// A placeholder break gives an empty item a caret position before the
// break. A selection across such items still spans paragraph boundaries.
const emptyListItem = n => !!n && $.kind(n) === 1 && $.name(n) === 'li' && nodeLen(n) === 1 && $.name($.first(n)) === 'br';
const listElement = n => !!n && ($.name(n) === 'ol' || $.name(n) === 'ul');
// A definition term is flush with the containing block, whereas
// descriptions and ordered or unordered lists add an indentation level.
const listIndent = (host, node) => {
  let level = 0;
  for (; node && node !== host; node = $.parent(node))
    if (/^(ol|ul|dd)$/.test($.name(node))) level++;
  return level;
};
const deletionSelection = r => {
  if ($.kind(r.startContainer) === 3 && $.kind(r.endContainer) === 3) return r;
  const [sc, so] = deletionEdge(r.startContainer, r.startOffset, false);
  const [ec, eo] = deletionEdge(r.endContainer, r.endOffset, true);
  // Explicit editability boundaries split the legacy command into
  // separate hosts. A selected list still leaves just one editable marker.
  if (r.startContainer === r.endContainer && r.endOffset === r.startOffset + 1 &&
      $.kind(r.startContainer) === 1) {
    const list = $.kids(r.startContainer, false)[r.startOffset];
    if (listElement(list) && !isAtomicEditChild(list) &&
        $.first(list) && $.name($.first(list)) === 'li' && $.name($.last(list)) === 'li' &&
        $.kids(list, false).some(child => $.name(child) === 'li' && $.attr(child, 'contenteditable') !== null)) {
      return { startContainer: emptyListItem(sc) ? $.first(sc) : sc, startOffset: so,
        endContainer: ec, endOffset: eo, selectedList: list };
    }
  }
  // Across separate lists, deleting the contents of a deeper item
  // brings in the first line from the shallower list. Inside one list
  // the endpoint stays between items.
  if (!so && !eo && $.kind(sc) === 3 && !$.prev(sc) && $.name(ec) === 'li' &&
      $.first(ec) && $.kind($.first(ec)) === 3) {
    const left = $.parent(sc), host = richHost(left);
    if (host && $.name(left) === 'li' && richHost(ec) === host && !$.contains($.parent(ec), left) &&
        listIndent(host, left) > listIndent(host, ec)) {
      return { startContainer: sc, startOffset: so, endContainer: $.first(ec), endOffset: 0 };
    }
  }
  const startEmpty = emptyListItem(sc), endEmpty = emptyListItem(ec);
  if (startEmpty || endEmpty) {
    const a = startEmpty ? sc : $.parent(sc), b = endEmpty ? ec : $.parent(ec);
    if (a && b && a !== b && $.name(a) === 'li' && $.name(b) === 'li' && $.parent(a) === $.parent(b) &&
        richHost(a) && richHost(a) === richHost(b)) {
      return { startContainer: sc, startOffset: so, endContainer: ec, endOffset: endEmpty ? 0 : eo };
    }
    return r;
  }
  if ($.kind(sc) !== 3 || $.kind(ec) !== 3 || cmpPoint(sc, so, ec, eo) >= 0) return r;
  return { startContainer: sc, startOffset: so, endContainer: ec, endOffset: eo };
};
// Joining a list item consumes the first line of the next item. Do not
// pull subsequent lines or a nested list out of their own list container.
const deleteListSpan = (host, sc, so, right, eo) => {
  if ($.kind(sc) === 3 && $.kind(right) === 3 && !so && !$.prev(sc) && !$.next(sc) &&
      eo === nodeLen(right) && !$.prev(right) && !$.next(right)) {
    const left = $.parent(sc), endItem = $.parent(right);
    if ($.name(left) === 'li' && $.name(endItem) === 'li' && left !== endItem &&
        richHost(left) === host && richHost(endItem) === host) {
      const sub = $.parent(endItem), holder = sub && $.parent(sub);
      if (listElement(sub) && $.first(sub) === endItem && $.last(sub) === endItem &&
          holder && $.name(holder) === 'li' && $.first(holder) === sub &&
          $.parent(left) === $.parent(holder) && $.next(left) === holder) {
        removeNode(left);
        newRange(endItem, 0, endItem, nodeLen(endItem)).deleteContents();
        insertNode(endItem, makeElement(docOf(endItem), 'br'), null);
        theSelection.collapse(endItem, 0);
        return true;
      }
    }
  }
  if (eo || $.kind(sc) !== 3 || $.kind(right) !== 1) return false;
  const left = $.parent(sc);
  const item = n => /^(li|dt|dd)$/.test($.name(n));
  if (!item(left) || !item(right) || $.contains(left, right) || $.contains(right, left) ||
      richHost(left) !== host || richHost(right) !== host) return false;
  const a = $.parent(left), b = $.parent(right);
  if (!/^(ul|ol|dl)$/.test($.name(a)) || !/^(ul|ol|dl)$/.test($.name(b))) return false;
  if (!so && !$.prev(sc) && a !== b && listIndent(host, right) > listIndent(host, left)) {
    // All the text of the first item is selected. Keep the unselected
    // item at its original nesting depth and prune any emptied lists.
    const cut = newRange(a, indexOf(left), b, indexOf(right));
    cut.deleteContents();
    for (let n = a; n && n !== host && !$.first(n) && /^(li|ol|ul|dl)$/.test($.name(n));) {
      const parent = $.parent(n);
      removeNode(n);
      n = parent;
    }
    theSelection.collapse(right, 0);
    return true;
  }
  if (so !== nodeLen(sc) || $.next(sc)) return false;
  // Only a separator lies between the items.
  let n = left;
  while (n && n !== host && !$.next(n)) n = $.parent(n);
  if (!n || n === host) return false;
  n = $.next(n);
  while (n && n !== right && /^(ul|ol|li|dl)$/.test($.name(n)) && !isAtomicEditChild(n)) n = $.first(n);
  if (n !== right) return false;
  let br = $.first(right);
  while (br && $.kind(br) === 3) br = $.next(br);
  if (br && $.name(br) === 'br' && $.next(br) && $.prev(br)) {
    while ($.first(right) !== br) insertNode(left, $.first(right), null);
    removeNode(br);
    theSelection.collapse(sc, so);
    return true;
  }
  if (a !== b && $.first(right) && $.kids(right, false).every(k =>
      $.kind(k) === 3 || ($.kind(k) === 1 && !isAtomicEditChild(k) && $.style(k, 'display') === 'inline'))) {
    while ($.first(right)) {
      const child = $.first(right);
      if ($.name(child) === 'br' && !$.next(child)) removeNode(child);
      else insertNode(left, child, null);
    }
    for (let cur = right; cur && cur !== host && !$.first(cur) && /^(li|ol|ul|dl|dt|dd)$/.test($.name(cur));) {
      const parent = $.parent(cur);
      removeNode(cur);
      cur = parent;
    }
    theSelection.collapse(sc, so);
    return true;
  }
  return false;
};
// A single empty list marker represents a paragraph. Deleting its
// list outdents that paragraph instead of joining it to the next item.
// Resolve it again after beforeinput in case a listener changed the DOM.
const markerList = (host, r, allowSplit = false) => {
  const c = r.startContainer;
  let list;
  if (r.collapsed) {
    if (r.startOffset || !emptyListItem(c)) return null;
    list = $.parent(c);
  } else {
    if (r.endContainer !== c || r.endOffset !== r.startOffset + 1 || !listElement(c)) return null;
    list = $.kids(c, false)[r.startOffset];
  }
  if (list === host || !listElement(list)) return null;
  const item = $.first(list);
  if (r.collapsed ? item !== c : !emptyListItem(item)) return null;
  if (richHost(item) !== host || isAtomicEditChild($.first(item))) return null;
  if ($.next(item)) {
    // Backspace can split off the first empty item of a longer sublist
    // when the parent item contains only that sublist.
    const owner = $.parent(list);
    if (!allowSplit || !r.collapsed || owner === host || $.name(owner) !== 'li' || nodeLen(owner) !== 1) return null;
  }
  return list;
};
const outdentMarker = (host, r, back) => {
  const list = markerList(host, r, back);
  if (!list) return false;
  const owner = $.parent(list), item = $.first(list);
  if (listElement(owner)) {
    // A sublist directly under a list has no parent item to reuse.
    insertNode(owner, item, list);
    removeNode(list);
    theSelection.collapse(item, 0);
  } else {
    if (nodeLen(owner) !== 1 || (owner !== host && !/^(li|div)$/.test($.name(owner)))) return false;
    insertNode(owner, $.first(item), list);
    if ($.next(item)) {
      removeNode(item);
      insertNode($.parent(owner), list, $.next(owner));
    } else removeNode(list);
    theSelection.collapse(owner, 0);
  }
  return true;
};
// The last br in an editor holds a caret position. Only a following
// paragraph or inline run can be joined to it. Look through enclosing
// inline elements so a caret at the end of bold text sees the same break.
const forwardBreak = (host, r) => {
  let n = r.startContainer;
  const i = r.startOffset;
  if ($.kind(n) === 3 && i < nodeLen(n)) return null;
  let br = $.kind(n) === 1 && (i ? $.kids(n, false)[i] : $.first(n));
  while (!br && n !== host) {
    if ($.kind(n) === 1 && $.style(n, 'display') !== 'inline') return null;
    br = $.next(n);
    n = $.parent(n);
  }
  if (!br || $.name(br) !== 'br' || isAtomicEditChild(br) || $.style(br, 'display') === 'none') return null;
  const next = $.next(br);
  let after = next;
  if (next && $.kind(next) === 3 && /^(normal|nowrap)$/.test($.style(n, 'white-space')) &&
      /^[ \t\r\n]*$/.test($.data(next))) after = $.next(next);
  for (let ancestor = n; !after && ancestor !== host; ancestor = $.parent(ancestor)) {
    if (/^(td|th|caption)$/.test($.name(ancestor))) break;
    after = $.next(ancestor);
  }
  return { br, after };
};
// A caret in an empty formatting element before the only break is at
// the edge of its paragraph. Joining it removes the empty wrapper too.
const emptyInlineJoin = (host, empty, back) => {
  if (empty === host || $.kind(empty) !== 1 || $.first(empty) || $.prev(empty) || isAtomicEditChild(empty)) return null;
  const br = $.next(empty), block = $.parent(empty);
  if (!br || $.name(br) !== 'br' || $.next(br) || block === host || $.style(empty, 'display') !== 'inline') return null;
  const other = back ? $.prev(block) : $.next(block);
  if (!other || $.kind(other) !== 1 || richHost(other) !== host ||
      $.style(block, 'display') !== 'block' || $.style(other, 'display') !== 'block') return null;
  return { block, other };
};
// Walk through formatting alone. A block, line break, or replaced element
// has its own deletion rules and must not be crossed to reach another run.
const inlineTextBeside = (host, text, back) => {
  const inline = n => $.kind(n) === 1 && !isAtomicEditChild(n) && $.style(n, 'display') === 'inline';
  let node = text, other;
  while (!(other = back ? $.prev(node) : $.next(node))) {
    node = $.parent(node);
    if (!node || node === host || !inline(node)) return null;
  }
  while (other && inline(other)) other = back ? $.last(other) : $.first(other);
  return other && $.kind(other) === 3 && nodeLen(other) && richHost($.parent(other)) === host ? other : null;
};
// Offsets on either side of collapsed indentation. In pre-line a
// newline is still a hard break and cannot be trimmed with the blanks.
const textEdge = (text, start) => {
  const s = $.data(text), ws = $.style($.parent(text), 'white-space');
  let i = 0;
  if (!start) i = s.length;
  if (!/^(normal|nowrap|pre-line)$/.test(ws)) return i;
  const blank = ch => collapsibleBlank(ch) && (ch !== '\n' || ws !== 'pre-line');
  if (start) while (i < s.length && blank(s[i])) i++;
  else while (i && blank(s[i - 1])) i--;
  return i;
};
// A zero-height paragraph or empty list between two text runs is the
// separator itself. A bare list item still has its own caret position.
const emptySeparator = (host, text, offset, back) => {
  if ($.kind(text) !== 3) return null;
  let block = $.next(text);
  if (back) block = $.prev(text);
  if (!block || !/^(p|div|ul|ol)$/.test($.name(block)) || richHost(block) !== host ||
      $.style(block, 'display') !== 'block') return null;
  const item = $.first(block);
  if (item) {
    if (!listElement(block) || $.name(item) !== 'li' || $.next(item) || $.first(item) ||
        richHost(item) !== host) return null;
  } else if (block.offsetHeight) return null;
  const left = $.prev(block), right = $.next(block);
  if (!left || !right || $.kind(left) !== 3 || $.kind(right) !== 3) return null;
  const from = textEdge(left, false), to = textEdge(right, true);
  if (!from || to === nodeLen(right) || (back && offset > to) || (!back && offset < from)) return null;
  if (item && back) return {startContainer: item, startOffset: 0, endContainer: right, endOffset: to};
  if (item) return {startContainer: left, startOffset: from, endContainer: item, endOffset: 0};
  return {startContainer: left, startOffset: from, endContainer: right, endOffset: to};
};
// Joining inline text directly preceding a list with its first item
// unwraps the item's first line into the containing block.
const joinTextAndList = (host, cur, back) => {
  if (!cur.collapsed || $.kind(cur.startContainer) !== 3) return false;
  const text = cur.startContainer;
  const gap = emptySeparator(host, text, cur.startOffset, back);
  if (gap && $.kind(gap.startContainer) === 3) {
    const {startContainer: left, startOffset: from, endContainer: right, endOffset: to} = gap;
    if (to) right.deleteData(0, to);
    if (from < nodeLen(left)) left.deleteData(from, nodeLen(left) - from);
    removeNode($.next(left));
    theSelection.collapse(left, from);
    return true;
  }
  let list = $.next(text);
  if (back) list = $.parent($.parent(text));
  if (!listElement(list) || list === host || richHost(list) !== host) return false;
  const li = $.first(list), leftText = $.prev(list);
  if (!li || $.name(li) !== 'li' || isAtomicEditChild(li) || !leftText || $.kind(leftText) !== 3) return false;
  const rightText = $.first(li);
  if (!rightText || $.kind(rightText) !== 3 || (back && rightText !== text)) return false;
  const joinAt = textEdge(leftText, false), lead = textEdge(rightText, true);
  if (!joinAt || lead === nodeLen(rightText) || (back && cur.startOffset > lead) ||
      (!back && cur.startOffset < joinAt)) return false;
  const kids = $.kids(li, false);
  const inline = k => $.kind(k) === 3 || ($.kind(k) === 1 && !isAtomicEditChild(k) && $.style(k, 'display') === 'inline');
  if (!kids.every(inline) || kids.some(k => $.name(k) === 'br' && $.next(k))) return false;
  const parent = $.parent(list);
  if (joinAt < nodeLen(leftText)) leftText.deleteData(joinAt, nodeLen(leftText) - joinAt);
  if (lead) rightText.deleteData(0, lead);
  const after = $.next(list);
  if (!$.next(li) && after && $.kind(after) === 3) {
    const last = $.last(li);
    if ($.kind(last) === 3) {
      const end = textEdge(last, false);
      if (end < nodeLen(last)) last.deleteData(end, nodeLen(last) - end);
    }
    const start = textEdge(after, true);
    if (start) after.deleteData(0, start);
  }
  for (const child of kids) {
    if ($.name(child) === 'br' && !$.next(child)) removeNode(child);
    else insertNode(parent, child, list);
  }
  removeNode(li);
  if (!$.first(list)) removeNode(list);
  theSelection.collapse(leftText, joinAt);
  return true;
};
const deleteRich = (host, cur, back, word) => {
  // A beforeinput listener can replace the selection or mutate its nodes.
  const join = !word && cur.collapsed && emptyInlineJoin(host, cur.startContainer, back);
  if (join) {
    removeNode(cur.startContainer);
    theSelection.collapse(join.block, 0);
    cur = selRange0();
  }
  if (!word && outdentMarker(host, cur, back)) return;
  if (!word && joinTextAndList(host, cur, back)) return;
  if (!back && !word && cur.collapsed) {
    const boundary = forwardBreak(host, cur);
    if (boundary) {
      const {br, after} = boundary;
      if (!after) return false;
      // Blanks at the start of the second line did not occupy a space.
      // Remove them before the join can turn them into visible content.
      const parent = $.parent(br), left = $.prev(br);
      if (after === $.next(br) && $.kind(after) === 3 && left && $.kind(left) === 3 &&
          richHost(parent) === host && $.data(after).length) {
        const ws = $.style(parent, 'white-space');
        if (ws === 'normal' || ws === 'nowrap') {
          const start = $.data(after).search(/[^ \t\r\n]/);
          if (start > 0) after.deleteData(0, start);
        }
        removeNode(br);
        theSelection.collapse(left, nodeLen(left));
        return;
      }
    }
  }
  const edges = cur.collapsed ? !word && commands().blockDeleteRange(cur, back, true) : deletionSelection(cur);
  let wrapper;
  if (edges) {
    const {startContainer: sc, startOffset: so, endContainer: ec, endOffset: eo} = edges;
    if (edges.selectedList && richHost(edges.selectedList) === host) {
      // Preserve list attributes and a writable marker without ever
      // turning a protected item into editable text.
      const list = edges.selectedList;
      let item = $.first(list);
      if (isAtomicEditChild(item)) {
        newRange(list, 0, list, nodeLen(list)).deleteContents();
        item = makeElement(docOf(list), 'li');
        insertNode(list, item, null);
      } else {
        newRange(list, 1, list, nodeLen(list)).deleteContents();
        newRange(item, 0, item, nodeLen(item)).deleteContents();
      }
      insertNode(item, makeElement(docOf(list), 'br'), null);
      theSelection.collapse(item, 0);
      return;
    }
    if (deleteListSpan(host, sc, so, ec, eo)) return;
    if (sc !== ec && emptyListItem(sc) && emptyListItem(ec) && $.parent(sc) === $.parent(ec) &&
        !so && !eo && richHost(sc) === host && richHost(ec) === host) {
      const list = $.parent(sc);
      newRange(list, indexOf(sc) + 1, list, indexOf(ec) + 1).deleteContents();
      theSelection.collapse(sc, 0);
      return;
    }
    if (sc !== cur.startContainer || so !== cur.startOffset || ec !== cur.endContainer || eo !== cur.endOffset) {
      if (cur.startContainer === cur.endContainer && !cur.startOffset &&
          cur.endOffset === 1 && nodeLen(cur.startContainer) === 1) wrapper = cur.startContainer;
      selected(theSelection, newRange(sc, so, ec, eo), theSelection[SEL].back);
    }
  }
  const text = cur.startContainer;
  const adjacent = !word && cur.collapsed && $.kind(text) === 3 &&
    cur.startOffset === (back ? 0 : nodeLen(text)) && inlineTextBeside(host, text, back);
  if (!editCommand(back ? 'delete' : 'forwarddelete', '')) return;
  // When the entire adjacent run disappeared, keep typing in the
  // surviving text rather than at an offset outside its formatting.
  if (adjacent && !$.parent(adjacent) && $.contains(host, text)) {
    const caret = selRange0();
    if (caret?.collapsed && $.kind(caret.startContainer) === 1) {
      const prev = back && inlineTextBeside(host, text, true);
      if (prev) theSelection.collapse(prev, nodeLen(prev));
      else theSelection.collapse(text, back ? 0 : nodeLen(text));
    }
  }
  // Remove a redundant, anonymous wrapper around the remaining paragraph.
  if (wrapper && wrapper !== host && $.name(wrapper) === 'div' && $.parent(wrapper) === host &&
      !$.attrNames(wrapper).length && nodeLen(wrapper) === 1 && /^(ol|ul|p)$/.test($.name($.first(wrapper)))) {
    const point = editSelection(host);
    insertNode(host, $.first(wrapper), wrapper);
    removeNode(wrapper);
    restoreEditSelection(host, point);
  }
};
// In collapsed whitespace, every caret position between the last
// rendered character and its paragraph edge describes the same join.
// Report both original text offsets before the edit trims those spaces.
const paragraphTextJoin = (host, text, offset, back) => {
  const block = n => !!n && $.kind(n) === 1 && /^(block|list-item)$/.test($.style(n, 'display')) &&
    !/^(table|td|th|caption|hr)$/.test($.name(n)) && !isAtomicEditChild(n);
  let cur = text, other = null;
  while (cur && cur !== host) {
    other = back ? $.prev(cur) : $.next(cur);
    if (other) {
      if (cur === text && !block(other)) return null;
      break;
    }
    const parent = $.parent(cur);
    if (!parent || parent === host || !block(parent)) return null;
    cur = parent;
  }
  if (!other || isAtomicEditChild(other) || /^(table|hr)$/.test($.name(other))) return null;
  while (block(other)) other = back ? $.last(other) : $.first(other);
  if (!other || $.kind(other) !== 3 || richHost($.parent(other)) !== host) return null;
  const left = back ? other : text, right = back ? text : other;
  let start = textEdge(left, false);
  const end = textEdge(right, true);
  // A backward join from preserved text starts at the preceding
  // text node's original end, before the editor rewrites its spaces.
  if (back && !/^(normal|nowrap|pre-line)$/.test($.style($.parent(right), 'white-space'))) start = nodeLen(left);
  if (!start || end === nodeLen(right) || (!end && start === nodeLen(left)) ||
      (back && offset > end) || (!back && offset < start)) return null;
  return new G.StaticRange({startContainer: left, startOffset: start, endContainer: right, endOffset: end});
};
const tableBoundaryOf = (host, node, cell) => {
  for (let n = node; n && n !== host; n = $.parent(n)) {
    if ($.kind(n) === 1 && (cell ? /^(td|th|caption)$/.test($.name(n)) : $.name(n) === 'table')) return n;
  }
  return null;
};
const includeEdgeSpaces = (c, startOffset, endOffset, back) => {
  const parent = $.parent(c);
  if (!parent || $.kind(parent) !== 1 || !/^(normal|nowrap)$/.test($.style(parent, 'white-space')) ||
      !/^(block|list-item)$/.test($.style(parent, 'display'))) return [startOffset, endOffset];
  const s = $.data(c);
  if (back && !$.prev(c) && startOffset > 0) {
    let i = 0;
    while (i < startOffset && collapsibleBlank(s[i])) i++;
    if (i === startOffset) startOffset = 0;
  }
  if (!back && !$.next(c) && endOffset < s.length) {
    let i = endOffset;
    while (i < s.length && collapsibleBlank(s[i])) i++;
    if (i === s.length) endOffset = s.length;
  }
  return [startOffset, endOffset];
};
const hrTargetRange = (host, c, o, back) => {
  let hr;
  if ($.kind(c) === 3) {
    if (back && o <= textEdge(c, true)) hr = $.prev(c);
    if (!back && o >= textEdge(c, false)) hr = $.next(c);
  } else if ($.kind(c) === 1) {
    let i = o;
    if (back) i--;
    hr = $.kids(c, false)[i];
  }
  if (!hr || $.name(hr) !== 'hr' || richHost(hr) !== host) return null;
  const parent = $.parent(hr), hi = indexOf(hr);
  let sc = parent, so = hi, ec = parent, eo = hi + 1;
  const before = $.prev(hr), after = $.next(hr);
  if (before && $.name(before) === 'br' && !isAtomicEditChild(before)) {
    // A break following a block occupies a line of its own.
    const prev = $.prev(before);
    if (prev && $.name(prev) !== 'br' && ($.kind(prev) === 3 ||
        ($.kind(prev) === 1 && $.style(prev, 'display').startsWith('inline')))) so--;
  } else if (before && $.kind(before) === 3) {
    const t = textEdge(before, false);
    if (t && t < nodeLen(before)) { sc = before; so = t; }
  }
  if (after && $.kind(after) === 3) {
    const l = textEdge(after, true);
    if (l && l < nodeLen(after)) { ec = after; eo = l; }
  }
  return new G.StaticRange({ startContainer: sc, startOffset: so, endContainer: ec, endOffset: eo });
};
const emptyBlockTargetRange = (host, c, o, back) => {
  if (o || $.kind(c) !== 1 || c === host || nodeLen(c) !== 1 || $.name($.first(c)) !== 'br' ||
      isAtomicEditChild($.first(c)) || $.style(c, 'display') !== 'block' ||
      /^(li|dt|dd|td|th|caption)$/.test($.name(c))) return null;
  if ($.parent(c) === host && !$.prev(c) && !$.next(c)) return null;
  let sib = back ? $.prev(c) : $.next(c);
  while (sib) {
    if ($.kind(sib) === 8 || ($.kind(sib) === 3 && /^[ \t\r\n]*$/.test($.data(sib)))) {
      sib = back ? $.prev(sib) : $.next(sib);
      continue;
    }
    if ($.kind(sib) === 1 && isAtomicEditChild(sib)) {
      if ($.name(sib) === 'table') return new G.StaticRange({ startContainer: c, startOffset: 0, endContainer: c, endOffset: 0 });
      sib = back ? $.prev(sib) : $.next(sib);
      continue;
    }
    break;
  }
  if (!sib) return null;
  if ($.kind(sib) === 1 && $.name(sib) === 'table') {
    return new G.StaticRange({ startContainer: c, startOffset: 0, endContainer: c, endOffset: 0 });
  }
  if ($.kind(sib) !== 1 || $.style(sib, 'display') !== 'block' || richHost(sib) !== host) return null;
  let leaf = back ? $.last(sib) : $.first(sib);
  while (leaf && $.kind(leaf) === 1 && !isAtomicEditChild(leaf) && $.style(leaf, 'display') === 'inline') {
    const next = back ? $.last(leaf) : $.first(leaf);
    if (!next) break;
    leaf = next;
  }
  if (back) {
    if (leaf && $.kind(leaf) === 3 && richHost($.parent(leaf)) === host) {
      const end = textEdge(leaf, false);
      return new G.StaticRange({ startContainer: leaf, startOffset: end, endContainer: c, endOffset: 1 });
    }
    return new G.StaticRange({ startContainer: sib, startOffset: nodeLen(sib), endContainer: c, endOffset: 1 });
  }
  if (leaf && $.kind(leaf) === 3 && richHost($.parent(leaf)) === host) {
    const start = textEdge(leaf, true);
    return new G.StaticRange({ startContainer: c, startOffset: 0, endContainer: leaf, endOffset: start });
  }
  return new G.StaticRange({ startContainer: c, startOffset: 0, endContainer: sib, endOffset: 0 });
};
const computeDeleteTargetRange = (host, r, back, word) => {
  if (!r.collapsed) return new G.StaticRange(deletionSelection(r));
  const c = r.startContainer, o = r.startOffset;
  if (commands().atCollapsedEdge(r, back)) return new G.StaticRange(r);
  if (!word) {
    const line = commands().emptyLineRange(r, back);
    if (line) return new G.StaticRange(line);
    const join = emptyInlineJoin(host, c, back);
    if (join) {
      const {block, other} = join, text = back ? $.last(other) : $.first(other);
      if (text && $.kind(text) === 3) return new G.StaticRange(back
        ? {startContainer: text, startOffset: nodeLen(text), endContainer: block, endOffset: nodeLen(block)}
        : {startContainer: block, startOffset: 0, endContainer: text, endOffset: 0});
    }
    const list = markerList(host, r);
    if (list) {
      const owner = $.parent(list), index = indexOf(list);
      return new G.StaticRange({ startContainer: owner, startOffset: index, endContainer: owner, endOffset: index + 1 });
    }
    const emptyBlock = emptyBlockTargetRange(host, c, o, back);
    if (emptyBlock) return emptyBlock;
    const boundary = !back && forwardBreak(host, r);
    if (boundary) {
      const {br, after} = boundary;
      if (!after) return new G.StaticRange(r);
      if (after === $.next(br) && $.kind(after) === 1 && !isAtomicEditChild(after) && richHost(after) === host) {
        if ($.name(after) === 'hr') {
          const rule = hrTargetRange(host, $.parent(br), indexOf(after), false);
          if (rule.startContainer === $.parent(br) && rule.startOffset === indexOf(br)) return rule;
          return new G.StaticRange({ startContainer: $.parent(br), startOffset: indexOf(br),
            endContainer: $.parent(br), endOffset: indexOf(after) });
        }
        if ($.style(after, 'display') === 'block' && $.name(after) !== 'table') {
          let leaf = $.first(after);
          while (leaf && $.kind(leaf) === 1 && !isAtomicEditChild(leaf) && $.style(leaf, 'display') === 'inline') leaf = $.first(leaf);
          if (leaf && $.kind(leaf) === 3 && richHost($.parent(leaf)) === host) {
            const start = textEdge(leaf, true);
            return new G.StaticRange({ startContainer: $.parent(br), startOffset: indexOf(br),
              endContainer: leaf, endOffset: start });
          }
        }
      }
      if (after !== $.next(br) && $.kind(after) === 3) {
        return new G.StaticRange({ startContainer: $.parent(br), startOffset: indexOf(br),
          endContainer: after, endOffset: 0 });
      }
    }
    const gap = emptySeparator(host, c, o, back);
    if (gap) return new G.StaticRange(gap);
    const hrRange = hrTargetRange(host, c, o, back);
    if (hrRange) return hrRange;
  }
  if (!word && $.kind(c) === 3) {
    const s = $.data(c);
    if (back) {
      const prev = $.prev(c);
      if (prev && $.name(prev) === 'br' && !isAtomicEditChild(prev) &&
          /^(normal|nowrap)$/.test($.style($.parent(c), 'white-space'))) {
        let lead = 0;
        while (lead < s.length && collapsibleBlank(s[lead])) lead++;
        if (lead > 0 && o <= lead) {
          return new G.StaticRange({ startContainer: $.parent(prev), startOffset: indexOf(prev),
            endContainer: c, endOffset: lead });
        }
      }
      if (!o && !prev) {
        const block = $.parent(c);
        if (block && block !== host && /^(block|list-item)$/.test($.style(block, 'display')) &&
            !/^(td|th|caption)$/.test($.name(block))) {
          const prevBlock = $.prev(block);
          if (prevBlock && $.kind(prevBlock) === 1 && !isAtomicEditChild(prevBlock) &&
              richHost(prevBlock) === host && /^(block|list-item)$/.test($.style(prevBlock, 'display')) &&
              nodeLen(prevBlock) >= 2 && $.name($.last(prevBlock)) === 'br' && !isAtomicEditChild($.last(prevBlock))) {
            return new G.StaticRange({ startContainer: prevBlock, startOffset: nodeLen(prevBlock) - 1,
              endContainer: c, endOffset: 0 });
          }
        }
      }
    }
    if (o === (back ? 0 : s.length) || collapsibleBlank(s[back ? o - 1 : o])) {
      const join = paragraphTextJoin(host, c, o, back);
      if (join) return join;
    }
    if (back ? o > 0 : o < s.length) {
      const [rawStart, rawEnd] = richDeleteRange(c, o, !back, true, s);
      const [startOffset, endOffset] = includeEdgeSpaces(c, rawStart, rawEnd, back);
      return new G.StaticRange({ startContainer: c, startOffset, endContainer: c, endOffset });
    }
    const other = inlineTextBeside(host, c, back);
    if (other) {
      const [startOffset, endOffset] = richDeleteRange(other, back ? nodeLen(other) : 0, !back, true);
      return new G.StaticRange({ startContainer: other, startOffset, endContainer: other, endOffset });
    }
  }
  if (!word && $.kind(c) === 1) {
    const t = $.kids(c, false)[back ? o - 1 : o];
    if (t && $.kind(t) === 3 && nodeLen(t) && richHost($.parent(t)) === host) {
      const s = $.data(t), edge = back ? s.length - 1 : 0;
      if (!collapsibleBlank(s[edge])) {
        const [rawStart, rawEnd] = richDeleteRange(t, back ? s.length : 0, !back, true, s);
        const [startOffset, endOffset] = includeEdgeSpaces(t, rawStart, rawEnd, back);
        return new G.StaticRange({ startContainer: t, startOffset, endContainer: t, endOffset });
      }
    }
  }
  if (!word) {
    // Deleting an inline object or a visible line break targets that
    // child slot. Extending the selection by a character can instead
    // reach across the object to text in the next run.
    const text = $.kind(c) === 3;
    const parent = text ? $.parent(c) : c;
    const child = text ? (back ? $.prev(c) : $.next(c)) : $.kids(c, false)[back ? o - 1 : o];
    if (child && $.kind(child) === 1 && $.style(child, 'display').startsWith('inline')) {
      // A trailing br before another block is a placeholder for the join.
      const next = $.name(child) === 'br' && $.next(child);
      if (isAtomicEditChild(child) || (next && ($.kind(next) === 3 ||
          ($.kind(next) === 1 && $.style(next, 'display').startsWith('inline'))))) {
        const i = indexOf(child);
        return new G.StaticRange({ startContainer: parent, startOffset: i, endContainer: parent, endOffset: i + 1 });
      }
    }
    const join = commands().blockDeleteRange(r, back);
    if (join) return new G.StaticRange(join);
  }
  const step = deletionStep(host, r, back, word);
  if (word && !step.collapsed && step.startContainer === c && step.endContainer === c && $.kind(c) === 3) {
    const [startOffset, endOffset] = includeEdgeSpaces(c, step.startOffset, step.endOffset, back);
    return new G.StaticRange({ startContainer: c, startOffset, endContainer: c, endOffset });
  }
  return new G.StaticRange(step);
};
// Resolve a step without changing the live selection. Word deletion uses
// the same boundaries again after beforeinput, when the caret may have moved.
const deletionStep = (host, r, back, word) => {
  const c = r.startContainer, o = r.startOffset;
  const cell = tableBoundaryOf(host, c, true);
  let point;
  if (word) {
    if (!plainHost(host) && commands().atCollapsedEdge(r, back)) return r;
    const rule = hrTargetRange(host, c, o, back);
    if (rule) return newRange(rule.startContainer, rule.startOffset, rule.endContainer, rule.endOffset);
    point = wordPoint(cell || host, c, o, !back, true, true);
  } else {
    let direction = 'forward';
    if (back) direction = 'backward';
    point = theSelection[MOVE_SELECTION]('extend', direction, 'character', false, true);
  }
  if (!point) return r;
  const [n, offset] = point;
  if (!$.contains(host, n) || tableBoundaryOf(host, n, true) !== cell ||
      tableBoundaryOf(host, n, false) !== tableBoundaryOf(host, c, false)) return r;
  if (cmpPoint(c, o, n, offset) > 0) return newRange(n, offset, c, o);
  return newRange(c, o, n, offset);
};
// Nothing can be typed into an editor that isn't shown.
const takesEdits = n => {
  if (!$.connected(n) || docOf(n) !== document) return false;
  if ($.style(n, 'visibility') !== 'visible' || $.style(n, 'content-visibility') === 'hidden' || $.locked(n, false)) return false;
  for (let e = n; e; e = flatUp(e)) if ($.kind(e) === 1 && $.style(e, 'display') === 'none') return false;
  return true;
};
const writableControl = n => $.focus() === n && isEditable(n) && $.attr(n, 'readonly') === null && !$.disabled(n) && takesEdits(n);
const editControl = (n, text, inputType, data, fromExec = false, still = null, word = false) => {
  if (!writableControl(n)) return false;
  if (!fromExec && !fire(n, new InputEvent('beforeinput', { bubbles: true, cancelable: true, composed: true, data, inputType }))) return false;
  if (!fromExec && (inputType === 'insertText' || inputType === 'insertLineBreak' || inputType === 'insertFromPaste')) {
    if (!writableControl(n) || still && !still()) return false;
    const init = { bubbles: true, cancelable: true, composed: true, view: G, data: data ?? '\n' };
    if (!fire(n, K.newTextEvent('textInput', init))) return false;
  }
  if (!writableControl(n) || still && !still()) return false;

  // Event handlers may have replaced the value and moved the selection.
  const v = rawValue(n);
  let { start: s, end: e } = editRange(n);
  if (s === e && inputType === 'deleteContentBackward') {
    if (!s) return true;
    s = characterEdge(v, s, false, true);
    if (word) while (s > 0 && !(/\s/.test(v[s - 1]) && !/\s/.test(v[s]))) s--;
  } else if (s === e && inputType === 'deleteContentForward') {
    if (e >= v.length) return true;
    e = characterEdge(v, e, true, true);
    if (word) while (e < v.length && !/\s/.test(v[e])) e++;
  }
  // Normalize before counting UTF-16 units. Removed CR/LF must not consume space.
  if ($.name(n) === 'textarea') text = text.replace(/\r\n?/g, '\n');
  else if (inputType === 'insertFromPaste') text = text.replace(/\r\n|[\r\n]/g, ' ');
  else text = text.replace(/[\r\n]+/g, '');
  if ($.name(n) === 'input' && n.type === 'number' && text) {
    text = numberChars(v.slice(0, s), text, v.slice(e));
    if (!text && s === e) return false;
  }
  const mx = $.name(n) === 'textarea' || TEXTY.includes(n.type) || n.type === 'email' ? n.maxLength : -1;
  if (text && mx >= 0) {
    let room = Math.max(0, mx - (v.length - (e - s)));
    // Never half of a character.
    if (room < text.length && /^[\ud800-\udbff][\udc00-\udfff]$/.test(text.slice(room - 1, room + 1))) room--;
    text = text.slice(0, room);
  }
  // An explicit paste with an empty local clipboard still notifies the
  // editor. It must not delete selected text or touch either history stack.
  const emptyPaste = inputType === 'insertFromPaste' && !data;
  if (!emptyPaste) {
    if (s === e && !text) return true;
    recordControlUndo(n, inputType);
    userEdits(n);
    $.setValue(n, v.slice(0, s) + text + v.slice(e));
    editValueRanges(n, s, e, text.length);
    const at = s + text.length;
    historyOf(n).caret = at;
    finishControlEdit(n, at, at);
  }
  if (data !== null) data = text;
  fire(n, new InputEvent('input', { bubbles: true, composed: true, data, inputType }));
  return true;
};
const plainHost = h => lc($.attr(h, 'contenteditable')) === 'plaintext-only';
const editRich = (host, act, inputType, data, targetRanges = null, fromExec = false, dataTransfer = null, still = null) => {
  if (!takesEdits(host)) return;
  let r = selRange0();
  if (!r || !$.contains(host, r.startContainer)) r = placeCaretStart(host);
  const wasEmpty = !$.first(host);
  const ranges = targetRanges ?? editTargets(r);
  if (!fire(host, new InputEvent('beforeinput', { bubbles: true, cancelable: true, composed: true, data, inputType, dataTransfer, targetRanges: ranges }))) return;
  if (still && !still()) return;
  const typed = inputType === 'insertText' ? data : inputType === 'insertFromPaste' ? data ?? dataTransfer.getData('text/plain') : inputType === 'insertParagraph' || inputType === 'insertLineBreak' ? '\n' : null;
  if (!fromExec && typed !== null && !fire(host, K.newTextEvent('textInput', { bubbles: true, cancelable: true, composed: true, view: G, data: typed }))) return;
  if (!takesEdits(host) || still && !still()) return;
  // beforeinput describes the original range. A listener can move the
  // selection to another editor before the edit, history entry and input.
  r = selRange0();
  if (!r) return;
  const target = K.richHost(r.startContainer);
  if (!target || target !== K.richHost(r.endContainer) || !$.connected(target) || docOf(target) !== document) return;
  if (target !== host && (target !== richHost($.focus()) || $.root(target) !== $.root(host) ||
      plainHost(target) !== plainHost(host))) return;
  host = target;
  const result = recordEdit(host, inputType, () => act(r, host));
  if (result === false) return;
  // Keep the typing notification for a completely empty rich editor.
  // A caret at the edge of existing content only receives beforeinput.
  if (result === unchangedDeletion && (!wasEmpty || $.first(host) || plainHost(host))) return;
  revealCaret(host);
  fire(host, new InputEvent('input', { bubbles: true, composed: true, data, inputType, dataTransfer }));
};
// Take one sample for the whole capture, including transparent backgrounds.
// The client can hide the caret through the ordinary CSS cascade.
// A block or an underscore is as wide as the character after the caret.
// Returns the host, the rectangle, the colour, the text under a block and
// the colour it gets there, or -1. A width of -1 or -2 stands for that of a zero,
// after the caret or before it.
K.captureCaret = () => {
  const host = $.focus();
  if (!host) return;
  let node, at, text;
  if ($.name(host) === 'textarea' || $.name(host) === 'input' && (TEXTY.includes(host.type) || /^(?:email|number)$/.test(host.type))) {
    // Blinking carets in fields are left out: a client that wants a steady
    // picture can't hide them.
    if (getComputedStyle(host).caretAnimation !== 'manual' || $.disabled(host) || $.attr(host, 'readonly') !== null) return;
    const s = editRange(host);
    if (s.start !== s.end) return;
    node = host; at = s.start; text = rawValue(host);
  } else {
    const r = selRange0();
    if (!r || !r.collapsed || !richHost(host) || !$.contains(host, r.startContainer)) return;
    node = r.startContainer; at = r.startOffset;
    if ($.kind(node) === 3) text = $.data(node);
  }
  const css = getComputedStyle(text === undefined || node === host ? host : $.parent(node));
  if (css.visibility !== 'visible' || +css.opacity === 0) return;
  if (css.caretAnimation !== 'manual' && (K.now() - K.caretSince) % 1000 >= 500) return;
  // The second colour is for the text under a block.
  const [first, second] = CSSP.splitTop(css.caretColor);
  const color = parseColor(first, parseColor(css.color));
  if (!color || !color[3]) return;
  const packed = ([r, g, b, a]) => ((r << 24) | (g << 16) | (b << 8) | Math.round(255 * a)) >>> 0;
  const ink = second && parseColor(second);
  const rect = node === host && text !== undefined ? $.rangeRect(host, at, at)[0] : caretPlace(node, at);
  if (!rect) return;
  const mode = css.writingMode, tall = mode !== 'horizontal-tb', shape = css.caretShape;
  let [x, y, w, h] = rect;
  if (!((tall ? w : h) > 0)) return;
  let [red, green, blue, alpha] = color, under = null, end = 0;
  const back = (css.direction === 'rtl') !== (mode === 'sideways-lr');
  // An empty element's caret is at the start of its line.
  if (back && text === undefined && !$.first(node)) { if (tall) y += h; else x += w; }
  if (shape !== 'block' && shape !== 'underscore') { if (tall) h = 0; else w = 0; }
  else {
    let size = back ? -2 : -1;
    if (text) {
      const to = characterEdge(text, at, true);
      const next = to > at && text[at] !== '\n' ? $.rangeRect(node, at, to)[0] : null;
      if (next && next[tall ? 3 : 2] > 0 && Math.abs(next[tall ? 0 : 1] - rect[tall ? 0 : 1]) < 1) {
        [x, y, w, h] = next;
        size = next[tall ? 3 : 2];
        if (shape === 'block') { under = node; end = to; }
      }
    }
    if (tall) h = size; else w = size;
    // Without a colour of its own a block lets the text show through.
    if (shape === 'block' && $.style(host, 'caret-color') === 'auto') alpha /= 2;
    if (shape === 'underscore') {
      if (!tall) { y += h - 1; h = 1; }
      else { if (mode === 'sideways-lr') x += w - 1; w = 1; }
    }
  }
  return [host, x, y, w, h, packed([red, green, blue, alpha]), under, at, end, ink ? packed(ink) : -1];
};
const insertRich = (r, text) => {
  r.deleteContents();
  let c = r.startContainer, o = r.startOffset;
  if ($.kind(c) !== 3) { const k = $.kids(c, false), prev = k[o - 1]; if (prev && $.kind(prev) === 3) { c = prev; o = $.data(prev).length; } else { const t = document.createTextNode(''); insertNode(c, t, k[o] || null); c = t; o = 0; } }
  c.insertData(o, text);
  const nr = new Range(); nr.setStart(c, o + text.length); nr.setEnd(c, o + text.length);
  selected(theSelection, nr);
};
// A composition replaces the previous provisional range even if the IME
// has selected only part of it. Selection offsets are relative to the text.
let composing = null;
const compositionEvent = (n,type,data) => fire(n,new CompositionEvent(type,{
  bubbles:true, composed:true, cancelable:true, view:G, data
}));
const endComposition = () => {
  const c = composing;
  composing = null;
  if (c) compositionEvent(c.host || c.n,'compositionend',c.text);
};
// The replacement extent is a live DOM range. It is independent of the
// selection shown inside the provisional text and stays in this editor.
const composeRich = (n, host, p, commit) => {
  const previous = composing, text = p.text;
  if (!previous && !text) return true;
  let r = previous?.range || selRange0();
  if (p.replacementStart >= 0 && p.replacementEnd >= p.replacementStart) {
    const run = textRun(host, true, true);
    const start = runPoint(run, p.replacementStart, false);
    const end = p.replacementStart === p.replacementEnd ? start : runPoint(run, p.replacementEnd, true);
    if (start && end) r = newRange(start[0],start[1],end[0],end[1]);
    else if (run.text.length) return false;
  }
  const valid = () => {
    if (r && $.focus() === n && $.connected(host) && docOf(host) === document &&
        K.richHost(r.startContainer) === host && K.richHost(r.endContainer) === host) return true;
    if (composing?.n === n) endComposition();
    return false;
  };
  if (!valid()) return false;
  if (r !== selRange0()) selected(theSelection, r);
  if (!previous) compositionEvent(host,'compositionstart',r.toString());
  if (!valid()) return false;
  const c = composing = { n, host, text, group: previous?.group || {} };
  compositionEvent(host,'compositionupdate',text);
  if (composing !== c || !valid()) return false;
  const init = {bubbles:true, composed:true, inputType:'insertCompositionText', isComposing:true};
  fire(host,new InputEvent('beforeinput',{...init,data:text,targetRanges:editTargets(r)}));
  if (composing !== c || !valid()) return false;
  const applied = recordEdit(host, init.inputType, () => {
    const node = r.startContainer, start = r.startOffset;
    if (node === r.endContainer && $.kind(node) === 3 && (text || start || r.endOffset < node.length)) {
      replaceData(node,start,r.endOffset-start,text);
      c.range = newRange(node,start,node,start+text.length);
    } else {
      // Let the editing commands retain formatting and line placeholders
      // when a replacement crosses wrappers or clears the last character.
      selected(theSelection,r);
      if (plainHost(host)) insertRich(r,text);
      else if (!editCommand('inserttext',text)) return false;
      if (!text) return;
      const end = selRange0();
      if (!end) return false;
      const run = textRun(host,true,true);
      const at = runPlace(run,end.endContainer,end.endOffset);
      const point = at >= text.length && runPoint(run,at-text.length,false);
      if (!point) return false;
      c.range = newRange(point[0],point[1],end.endContainer,end.endOffset);
    }
    const position = k => Math.min(text.length, Math.max(0, k ?? text.length));
    const a = position(p.selectionStart), b = Math.max(a,position(p.selectionEnd));
    const first = c.range.startContainer, offset = c.range.startOffset;
    if (first === c.range.endContainer && $.kind(first) === 3)
      selected(theSelection,newRange(first,offset+a,first,offset+b));
  },c.group);
  if (applied === false) {
    if (composing === c) endComposition();
    return false;
  }
  revealCaret(host);
  fire(host,new InputEvent('input',{...init,data:text || previous?.text || null}));
  if (composing === c && (commit || !text)) endComposition();
  return true;
};
K.composition = (p,commit = false) => {
  const n = $.focus();
  if (!n) return false;
  if (composing && composing.n !== n) endComposition();
  if (!isEditable(n)) {
    const host = richHost(n);
    return !!host && composeRich(n,host,p,commit);
  }
  if ($.attr(n,'readonly') !== null || $.disabled(n)) return false;
  let {start,end} = composing || editRange(n);
  if (p.replacementStart >= 0 && p.replacementEnd >= p.replacementStart) {
    start = Math.min(rawValue(n).length,p.replacementStart);
    end = Math.min(rawValue(n).length,p.replacementEnd);
  }
  const text = $.name(n) === 'input' ? p.text.replace(/[\r\n]+/g,'') : p.text;
  const initial = !composing;
  if (!text && initial) return true;
  caret(n,start,end);
  if (initial) {
    compositionEvent(n,'compositionstart',rawValue(n).slice(start,end));
    if ($.focus() !== n) return false;
  }
  const c = composing = {n,start,end:start+text.length,text};
  compositionEvent(n,'compositionupdate',text);
  if (composing !== c) return false;
  const init = {bubbles:true, composed:true, inputType:'insertCompositionText', isComposing:true};
  fire(n,new InputEvent('beforeinput',{...init,data:text}));
  if (composing !== c) return false;
  if (initial) recordControlUndo(n,init.inputType);
  const was = rawValue(n);
  userEdits(n);
  $.setValue(n,was.slice(0,start)+text+was.slice(end));
  editValueRanges(n, start, end, text.length);
  const position = k => start + Math.min(text.length,Math.max(0,k ?? text.length));
  caret(n,position(p.selectionStart),position(p.selectionEnd));
  fire(n,new InputEvent('input',{...init,data:text || null}));
  if (composing === c && (commit || !text)) endComposition();
  return true;
};
K.insertText = text => {
  if (composing && composing.n === $.focus()) { K.composition({text},true); return; }
  const n = $.focus();
  if (!n) return;
  if (isEditable(n)) { editControl(n, text, 'insertText', text); return; }
  const h = richHost(n);
  if (h) editRich(h, (r, host) => {
    if (plainHost(host) || (!editCommands && r.collapsed && $.kind(r.startContainer) === 3 && !/\s/.test(text))) insertRich(r, text); else editCommand('inserttext', text);
  }, 'insertText', text);
};
const deleteText = (n, back, word, fromExec = false) => {
  if (isEditable(n)) {
    const r = editRange(n);
    if (r.start === r.end && (back && !r.start || !back && r.end === rawValue(n).length)) return writableControl(n);
    let type = 'deleteContentForward';
    if (back) type = 'deleteContentBackward';
    return editControl(n, '', type, null, fromExec, null, word);
  }
  const h = richHost(n);
  if (!h) return;
  let r0 = selRange0();
  if (!r0 || !$.contains(h, r0.startContainer)) r0 = placeCaretStart(h);
  const targetRange = plainHost(h) ? null : computeDeleteTargetRange(h, r0, back, word);
  const inputType = word && r0.collapsed ? (back ? 'deleteWordBackward' : 'deleteWordForward') : (back ? 'deleteContentBackward' : 'deleteContentForward');
  editRich(h, (r, host) => {
    let cur = r;
    if (word && r.collapsed) {
      cur = deletionStep(host, r, back, true);
      if (cur.collapsed) return;
      selected(theSelection, cur, back);
    }
    if (!plainHost(host)) return deleteRich(host, cur, back, word);
    if (!cur.collapsed) { cur.deleteContents(); return; }
    let c = cur.startContainer, o = cur.startOffset;
    if ($.kind(c) !== 3) { const k = $.kids(c, false)[back ? o - 1 : o]; if (!k) return; if ($.kind(k) !== 3) { removeNode(k); return; } c = k; o = back ? $.data(k).length : 0; }
    const edge = characterEdge($.data(c), o, !back, true);
    if (edge !== o) {
      const start = Math.min(o, edge);
      c.deleteData(start, Math.abs(edge - o));
      theSelection.collapse(c, start);
    }
  }, inputType, null, targetRange ? [targetRange] : []);
};
const selectAll = n => { if (n && isEditable(n)) { caret(n, 0, rawValue(n).length); fireSimple(n, 'select', true); return; } const h = n && richHost(n); if ((!selRange0() || selRange0().collapsed) && !fire(h || document.body || document, new Event('selectstart', { bubbles: true, cancelable: true, composed: true }))) return; const r = new Range(); r.selectNodeContents(h || document.body || document); selected(theSelection, r); };
// The editing commands, which are loaded once a page first asks for one.
let editCommands = null;
class EditStyle {
  constructor(element) { this.element = element; }
  get display() { return $.style(this.element, 'display'); }
  get whiteSpace() { return $.style(this.element, 'white-space'); }
  get fontSize() { return $.style(this.element, 'font-size'); }
  get fontWeight() { return $.style(this.element, 'font-weight'); }
  get fontStyle() { return $.style(this.element, 'font-style'); }
  get color() { return $.style(this.element, 'color'); }
  get backgroundColor() { return $.style(this.element, 'background-color'); }
  get textAlign() { return $.style(this.element, 'text-align'); }
  get verticalAlign() { return $.style(this.element, 'vertical-align'); }
  get fontFamily() { return COMPUTED.get(this.element, 'font-family', ''); }
  get textDecoration() { return COMPUTED.get(this.element, 'text-decoration', ''); }
  get textDecorationLine() { return $.style(this.element, 'text-decoration-line'); }
  getPropertyValue(p) { return COMPUTED.get(this.element, p, ''); }
}
const fastEditStyle = e => {
  if (!e || $.kind(e) !== 1) return {};
  return new EditStyle(e);
};
const commands = () => editCommands ??= new Function('document', 'getSelection', 'getComputedStyle', 'Node',
  'isAtomicEditChild', 'richDeleteRange', 'textEdge', 'nodeIndex', K.ask('editing', {}).text)(
    document, () => theSelection, fastEditStyle, Node, isAtomicEditChild, richDeleteRange, textEdge, indexOf);
// ------------------------------------------------------------- clipboard
// What was copied last, as pairs of a type and its text. The number tells
// a paste whether a listener copied something else in the meantime.
K.clip = [];
let clipNumber = 0;
K.copied = pairs => { K.clip = pairs; clipNumber++; K.clipItems = null; };
K.clipText = () => K.clip.find(x => x[0] === 'text/plain')?.[1] ?? '';
const clipOf = type => K.clip.find(x => x[0] === type)?.[1];
// Clipboard events go to the focused field, or to where the selection starts.
const clipTarget = n => {
  if (n && isEditable(n)) return n;
  const r = selRange0();
  if (!r) return n || document.body || document.documentElement;
  let c = r.startContainer;
  for (let o = r.startOffset; $.kind(c) === 1 && $.kids(c, false)[o]; o = 0) c = $.kids(c, false)[o];
  return ($.kind(c) !== 1 || ['img', 'br', 'hr', 'input'].includes($.name(c))) && $.parent(c) || c;
};
const clipStore = (pairs, closed) => {
  const dt = new DataTransfer();
  dt.effectAllowed = 'uninitialized';
  for (const [type, data] of pairs) dt.setData(type, data);
  if (closed) hide(dt, '_external', true);
  return dt;
};
const emptyStore = dt => { dt.items._reset([]); hide(dt, '_external', true); };
// Whether the default action is still to happen. What a page puts into the
// event of a copy it prevents is copied instead.
const clipEvent = (type, target, pairs = null) => {
  const dt = clipStore(pairs || [], !!pairs);
  const go = fire(target, new ClipboardEvent(type, { bubbles: true, cancelable: true, composed: true, clipboardData: dt }));
  const own = dt.items._l.filter(i => i.kind === 'string').map(i => [i.type, i._v]);
  emptyStore(dt);
  if (!go && !pairs && own.length && !type.startsWith('before')) K.copied(own);
  return go;
};
const CLIP_WRAP = ['a', 'b', 'strong', 'i', 'em', 'u', 's', 'del', 'ins', 'strike', 'code', 'kbd', 'samp', 'var', 'mark', 'small', 'sub', 'sup', 'font', 'pre', 'ul', 'ol', 'table', 'tbody', 'thead', 'tfoot', 'tr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'];
const CLIP_LINKS = ['href', 'src', 'action', 'formaction', 'poster', 'data', 'xlink:href'];
const eachElement = (root, f) => { for (const n of [...root.querySelectorAll('*')]) f(n); };
// The markup of the selection, with the formatting around it and with links
// that work elsewhere.
const selectionMarkup = r => {
  const box = document.createElement('div');
  let top = r.cloneContents();
  let n = r.commonAncestorContainer;
  for (n = $.kind(n) === 1 ? n : $.parent(n); n && $.kind(n) === 1 && richHost(n) !== n; n = $.parent(n)) {
    if (!CLIP_WRAP.includes($.name(n))) continue;
    const c = n.cloneNode(false);
    c.append(top);
    top = c;
  }
  box.append(top);
  eachElement(box, e => {
    if (['script', 'noscript', 'template'].includes($.name(e))) { e.remove(); return; }
    for (const a of CLIP_LINKS) if ($.attr(e, a) !== null) try { e.setAttribute(a, new URL($.attr(e, a), document.baseURI).href); } catch {}
  });
  return box.innerHTML;
};
// Pasted markup brings no code with it.
const pasteMarkup = html => {
  const box = document.implementation.createHTMLDocument('').createElement('div');
  box.append(fragmentFrom(box, html));
  eachElement(box, e => {
    if (['script', 'noscript', 'template', 'style', 'link', 'meta', 'title', 'base', 'object', 'embed', 'iframe', 'frame'].includes($.name(e))) { e.remove(); return; }
    for (const a of [...e.getAttributeNames()]) {
      if (/^on/i.test(a) || a === 'srcdoc' || CLIP_LINKS.includes(a) && isJavascriptURL($.attr(e, a))) e.removeAttribute(a);
    }
  });
  return box.innerHTML;
};
const isPassword = n => !!n && $.name(n) === 'input' && inputType($.attr(n, 'type')) === 'password';
const visibleCopyStart = r => {
  let el = r.startContainer;
  if ($.kind(el) !== 1) el = $.parent(el);
  return !!el && ($.kind(el) !== 1 || takesEdits(el));
};
// Whether there was something to copy.
const copySelection = n => {
  if (isPassword(n)) return false;
  if (n && isEditable(n)) {
    const r = editRange(n);
    if (r.start === r.end || !takesEdits(n)) return false;
    K.copied([['text/plain', rawValue(n).slice(r.start, r.end)]]);
    return true;
  }
  const r = selRange0();
  if (!r || r.collapsed || !visibleCopyStart(r)) return false;
  K.copied([['text/plain', theSelection.toString()], ['text/html', selectionMarkup(r)]]);
  return true;
};
let copying = false;
const copyOrCut = (cut, fromExec) => {
  if (copying) return false;
  copying = true;
  try {
    let n = $.focus();
    // A password stays in its field, and the page hears nothing.
    if (isPassword(n)) return true;
    if (!cut) {
      clipEvent('beforecopy', clipTarget(n));
      if (isPassword($.focus())) return true;
      return !clipEvent('copy', clipTarget($.focus())) || copySelection($.focus());
    }
    if (!fromExec) clipEvent('beforecut', clipTarget(n));
    if (isPassword($.focus())) return true;
    if (!clipEvent('cut', clipTarget($.focus()))) return true;
    n = $.focus();
    if (n && isEditable(n)) {
      const r = editRange(n);
      if (r.start === r.end || !writableControl(n) || !copySelection(n)) return false;
      editControl(n, '', 'deleteByCut', null, fromExec);
      return true;
    }
    const r = selRange0(), host = r && !r.collapsed && K.richHost(r.startContainer);
    if (!host || host !== K.richHost(r.endContainer) || !takesEdits(host) || !copySelection(n)) return false;
    if (!fromExec) editRich(host, () => { editCommand('delete', ''); }, 'deleteByCut', null);
    else if (recordEdit(host, 'deleteByCut', () => editCommand('delete', '')) !== false) fire(host, new InputEvent('input', { bubbles: true, composed: true, inputType: 'deleteByCut', data: null }));
    return true;
  } finally { copying = false; }
};
const pasteInto = (plain, fromExec = false) => {
  const pairs = plain ? K.clip.filter(x => x[0] === 'text/plain') : K.clip;
  const number = clipNumber;
  const still = () => number === clipNumber;
  if (!clipEvent('paste', clipTarget($.focus()), pairs)) return true;
  if (!still()) return false;
  const n = $.focus(), text = clipOf('text/plain') ?? null;
  if (n && isEditable(n)) {
    if (!text && !fromExec) return false;
    return editControl(n, text ?? '', 'insertFromPaste', text ?? '', fromExec, still);
  }
  const h = n && richHost(n);
  if (!h || !takesEdits(h) || !pairs.length) return false;
  const selection = selRange0();
  if (selection && (K.richHost(selection.startContainer) !== h || K.richHost(selection.endContainer) !== h)) return false;
  const html = plain ? undefined : clipOf('text/html');
  const simple = plainHost(h);
  if (text === null && (simple || html === undefined)) return false;
  editRich(h, (r, host) => {
    if (plainHost(host)) insertRich(r, text ?? '');
    else if (html !== undefined) return editCommand('inserthtml', pasteMarkup(html));
    else editCommand('inserttext', text);
  }, 'insertFromPaste', simple ? text : null, null, false, simple ? null : clipStore(pairs, true), still);
  return true;
};
const CONTROL_EXTRA = new Set(['cut', 'copy', 'paste', 'undo', 'redo', 'selectall']);
// A question about a command: an unknown one, or one that fails, answers `or`.
K.editing = (ask, c, or) => {
  if (ask === 'Supported' && CONTROL_EXTRA.has(c)) return true;
  const n = $.focus();
  if (ask === 'Enabled' && (c === 'copy' || c === 'cut') && (!K.userActive() || isPassword(n))) return false;
  if (n && isEditable(n)) {
    if (ask === 'Enabled') {
      const writable = writableControl(n);
      const r = editRange(n);
      switch (c) {
        case 'selectall': return true;
        case 'copy': return r.start !== r.end && takesEdits(n);
        case 'cut': return writable && r.start !== r.end;
        case 'paste': case 'delete': case 'forwarddelete': case 'inserttext': case 'inserthtml': return writable;
        case 'insertparagraph': case 'insertlinebreak': return writable && $.name(n) === 'textarea';
        case 'undo': return writable && historyOf(n).undo.length > 0;
        case 'redo': return writable && historyOf(n).redo.length > 0;
        case 'stylewithcss': case 'usecss': case 'defaultparagraphseparator': return true;
        default: return false;
      }
    }
    if (ask === 'State') return c === 'stylewithcss' ? commands().queryCommandState(c) : false;
    if (ask === 'Indeterm') return false;
    if (ask === 'Value') return c === 'defaultparagraphseparator' ? commands().queryCommandValue(c) : '';
  }
  if (ask === 'Enabled' && ['copy', 'cut', 'paste'].includes(c)) {
    const r = selRange0();
    if (!r) return false;
    if (c === 'copy') return !r.collapsed && visibleCopyStart(r);
    const host = K.richHost(r.startContainer);
    return (c === 'paste' || !r.collapsed) && !!host && host === K.richHost(r.endContainer) && takesEdits(host);
  }
  if (ask === 'Enabled' && (c === 'undo' || c === 'redo')) {
    const host = n && richHost(n);
    return !!host && takesEdits(host) && historyOf(host)[c].length > 0;
  }
  if (ask === 'Enabled' && !['selectall', 'stylewithcss', 'usecss', 'defaultparagraphseparator'].includes(c)) {
    const r = selRange0(), host = r && K.richHost(r.startContainer);
    if (host && !takesEdits(host)) return false;
  }
  try { return commands()['queryCommand' + ask](c); } catch { return or; }
};
const COMMAND_INPUT = { inserttext: 'insertText', insertparagraph: 'insertParagraph', insertlinebreak: 'insertLineBreak', delete: 'deleteContentBackward', forwarddelete: 'deleteContentForward', bold: 'formatBold', italic: 'formatItalic', underline: 'formatUnderline', strikethrough: 'formatStrikeThrough', superscript: 'formatSuperscript', subscript: 'formatSubscript', insertorderedlist: 'insertOrderedList', insertunorderedlist: 'insertUnorderedList', inserthorizontalrule: 'insertHorizontalRule', indent: 'formatIndent', outdent: 'formatOutdent', justifyfull: 'formatJustifyFull', justifycenter: 'formatJustifyCenter', justifyleft: 'formatJustifyLeft', justifyright: 'formatJustifyRight', createlink: 'insertLink', unlink: 'formatRemove', removeformat: 'formatRemove', backcolor: 'formatBackColor', hilitecolor: 'formatBackColor', forecolor: 'formatFontColor', fontname: 'formatFontName', fontsize: 'formatFontSize', formatblock: 'formatBlock', inserthtml: 'insertText', insertimage: '' };
const editCommand = (c, v, byKey = false) => { try { return commands().execCommand(c, false, v, undefined, byKey); } catch { return false; } };
let executing = false;
K.execCommand = (c, v) => {
  if (executing) return false;
  executing = true;
  try {
    // What others can paste changes only while the user does something.
    if (c === 'copy' || c === 'cut') return K.userActive() && copyOrCut(c === 'cut', true);
    // The clipboard only holds what this document copied, so that a page can
    // paste without being asked for a permission.
    if (c === 'paste') return pasteInto(false, true);
    if (c === 'stylewithcss' || c === 'usecss' || c === 'defaultparagraphseparator') return editCommand(c, v);
    const n = $.focus();
    if (n && isEditable(n)) {
      if (c === 'selectall') { selectAll(n); return true; }
      if (!takesEdits(n)) return false;
      if (c === 'undo') return runHistory(n, false, true);
      if (c === 'redo') return runHistory(n, true, true);
      switch (c) {
        case 'inserttext': return editControl(n, v, 'insertText', v, true);
        case 'inserthtml': { const frag = fragmentFrom(document.body || document.documentElement, v); const txt = $.text(frag); return editControl(n, txt, 'insertText', txt, true); }
        case 'insertparagraph': return $.name(n) === 'textarea' ? editControl(n, '\n', 'insertParagraph', null, true) : false;
        case 'insertlinebreak': return $.name(n) === 'textarea' ? editControl(n, '\n', 'insertLineBreak', null, true) : false;
        case 'delete': case 'forwarddelete': return deleteText(n, c === 'delete', false, true);
        default: return false;
      }
    }
    switch (c) {
      case 'selectall': selectAll(n); return true;
      case 'undo': return !!n && runHistory(n, false, true);
      case 'redo': return !!n && runHistory(n, true, true);
    }
    const was = theSelection.rangeCount ? theSelection.getRangeAt(0).startContainer : null;
    const host = was && $.kind(was) !== 1 ? richHost($.parent(was)) : was && richHost(was);
    if (host && !takesEdits(host)) return false;
    const result = recordEdit(host, COMMAND_INPUT[c] || c, () => editCommand(c, v));
    if (!result) return false;
    if (result === unchangedDeletion) return true;
    if (host && COMMAND_INPUT[c] !== undefined) fire(host, new InputEvent('input', { bubbles: true, composed: true, inputType: COMMAND_INPUT[c], data: c === 'inserttext' ? v : null }));
    return true;
  } finally { executing = false; }
};

// --------------------------------------------------------------- keyboard
const MOVE = { ArrowLeft: 1, ArrowRight: 1, ArrowUp: 1, ArrowDown: 1, Home: 1, End: 1 };
// Is the element with the focus :active because the space bar is held down on it?
let keyPressed = false;
const keyReleased = () => { if (keyPressed) { keyPressed = false; $.press(null); } };
const keyInit = p => ({ [HIT_PSEUDO]: partPseudo($.partAt(3)), bubbles: true, cancelable: true, composed: true, view: G, key: p.key || '', code: p.code || '', location: p.location || 0, repeat: !!p.autoRepeat, altKey: !!(p.modifiers & 1), ctrlKey: !!(p.modifiers & 2), metaKey: !!(p.modifiers & 4), shiftKey: !!(p.modifiers & 8), keyCode: p.windowsVirtualKeyCode || 0, which: p.windowsVirtualKeyCode || 0 });
const keyTarget = () => { const part = $.partAt(3); return part ? $.parent(part) : $.focus() || document.body || document.documentElement; };
const charKey = (p, text) => {
  const t = keyTarget();
  const code = text.charCodeAt(0);
  if (!fire(t, new KeyboardEvent('keypress', { ...keyInit(p), keyCode: code, charCode: code, which: code }))) return;
  const n = $.focus();
  if (!n) { if (text === ' ') defaultKey(p); return; }
  if (text === '\r' || text === '\n') {
    if ($.name(n) === 'textarea') { editControl(n, '\n', 'insertLineBreak', null); }
    else if (isEditable(n)) { commitChange(n); implicitSubmit(n); }
    else if (['input', 'button', 'a', 'summary'].includes($.name(n)) || labelStop(n)) {
      if ($.name(n) === 'input' && (n.type === 'checkbox' || n.type === 'radio')) implicitSubmit(n);
      else K.click(n, new PointerEvent('click', { bubbles: true, cancelable: true, composed: true, view: G, pointerId: -1 }), true, labelStop(n));
    } else { const h = richHost(n); if (h) { const line = plainHost(h) || !!(p.modifiers & 8); editRich(h, () => { editCommand(line ? 'insertlinebreak' : 'insertparagraph', '', true); }, line ? 'insertLineBreak' : 'insertParagraph', null); } }
    return;
  }
  if (p.modifiers & 6) return;
  if (text === ' ' && !isEditable(n) && !richHost(n)) { if (!['button', 'summary', 'select', 'input'].includes($.name(n)) && !labelStop(n)) defaultKey(p); return; }
  K.insertText(text);
};
const defaultKey = p => {
  const n = $.focus(), k = p.key, mod = p.modifiers & 6;
  if (mod && lc(k) === 'a') { selectAll(n); return; }
  if (mod && lc(k) === 'z' && n) { runHistory(n, !!(p.modifiers & 8)); return; }
  if (mod && lc(k) === 'y' && n) { runHistory(n, true); return; }
  if (mod && (lc(k) === 'b' || lc(k) === 'i' || lc(k) === 'u') && n && richHost(n)) {
    const map = { b: ['bold', 'formatBold'], i: ['italic', 'formatItalic'], u: ['underline', 'formatUnderline'] };
    const [cmd, it] = map[lc(k)];
    editRich(richHost(n), () => { editCommand(cmd, ''); }, it, null, null, true);
    return;
  }
  if (mod && !(p.modifiers & 9) && (lc(k) === 'c' || lc(k) === 'x' || k === 'Insert') || k === 'Delete' && p.modifiers === 8) { copyOrCut(k === 'Delete' || lc(k) === 'x', false); return; }
  if (mod && !(p.modifiers & 1) && lc(k) === 'v' || k === 'Insert' && p.modifiers === 8) { pasteInto(!!mod && !!(p.modifiers & 8)); return; }
  if (k === 'Tab') return K.advanceTab(n, !!(p.modifiers & 8));
  if (groupArrow(n, p)) return;
  if (n && (k === 'Backspace' || k === 'Delete')) {
    // Chromium on Linux dispatches the key events without deleting
    // text when Alt or Meta is held.
    if (!(p.modifiers & 5)) deleteText(n, k === 'Backspace', !!(p.modifiers & 2));
    return;
  }
  if (k === 'Escape') { K.escape(); return; }
  if (n && $.name(n) === 'select' && MOVE[k]) {
    const list = isList(n);
    const mode = list ? $.style(n, 'writing-mode') : 'horizontal-tb';
    const vertical = mode !== 'horizontal-tb';
    // Only the arrows along the block axis advance a list selection.
    if (list && k.startsWith('Arrow') && vertical !== (k === 'ArrowLeft' || k === 'ArrowRight')) return;
    const os = optionsOf(n).filter(o => !$.disabled(o)), cur = os.indexOf(selectedOptions(n)[0]);
    const forward = k === 'ArrowDown' || k === (mode.endsWith('-rl') ? 'ArrowLeft' : 'ArrowRight');
    const to = k === 'Home' ? 0 : k === 'End' ? os.length - 1 :
      forward ? Math.min(os.length - 1, cur + 1) : Math.max(0, cur - 1);
    if (to !== cur && os[to]) {
      if (list && !p.modifiers) pickOption(n, os[to]);
      else os[to].selected = true;
      if (list) K.reveal(os[to], {block:'nearest', inline:'nearest', container:'nearest'});
      toggleInput(n);
    }
    return;
  }
  if (n && $.name(n) === 'input' && n.type === 'radio' && MOVE[k]) { const g = radioGroup(n).filter(r => !$.disabled(r)), i = g.indexOf(n), to = g[(i + (k === 'ArrowDown' || k === 'ArrowRight' ? 1 : g.length - 1)) % g.length]; if (to && to !== n) { K.focus(to); to.click(); } return; }
  if (n && $.name(n) === 'input' && n.type === 'range' && (MOVE[k] || k === 'PageUp' || k === 'PageDown')) {
    const old = n.value, lo = minOf(n), hi = Math.max(lo, maxOf(n)), any = lc($.attr(n, 'step') || '') === 'any';
    if (k === 'Home' || k === 'End') userSets(n, 'value', String(k === 'Home' ? lo : hi));
    else {
      const { vertical, reverse, sideways } = sliderAxis(n);
      const left = vertical ? sideways : reverse;
      const up = k === 'PageUp' || k === (vertical && !reverse ? 'ArrowDown' : 'ArrowUp') ||
                 k === (left ? 'ArrowLeft' : 'ArrowRight');
      let by = any ? (hi - lo) / 100 : parseFloat($.attr(n, 'step')) || 1;
      if (k === 'PageUp' || k === 'PageDown') by = Math.max(by, (hi - lo) / 10);
      userSets(n, 'value', String(Math.max(lo, Math.min(hi, Number(n.value) + (up ? by : -by)))));
    }
    if (n.value !== old) toggleInput(n);
    return;
  }
  if (n && $.name(n) === 'input' && n.type === 'number' && (k === 'ArrowUp' || k === 'ArrowDown')) {
    if ($.attr(n, 'readonly') === null && !$.disabled(n) && stepNumber(n, k === 'ArrowUp')) fireSimple(n, 'change', true);
    return;
  }
  const rich = n && !isEditable(n) && MOVE[k] && (richHost(n) || (theSelection.anchorNode && K.richHost(theSelection.anchorNode)));
  if (rich) {
    if (!selRange0()) return;
    const by = k === 'Home' || k === 'End' ? (mod ? 'documentboundary' : 'lineboundary') : k === 'ArrowUp' || k === 'ArrowDown' ? 'line' : mod ? 'word' : 'character';
    theSelection[MOVE_SELECTION](p.modifiers & 8 ? 'extend' : 'move', k === 'ArrowLeft' ? 'left' : k === 'ArrowRight' ? 'right' : k === 'ArrowUp' || k === 'Home' ? 'backward' : 'forward', by, true);
    revealCaret(rich);
    return;
  }
  if (n && isEditable(n) && MOVE[k]) {
    const r = editRange(n), v = rawValue(n), fwd = k === 'ArrowRight' || k === 'ArrowDown' || k === 'End';
    const back = r.dir === 'backward', anchor = back ? r.end : r.start, head = back ? r.start : r.end;
    let to;
    if (k === 'Home') { to = !mod && $.name(n) === 'textarea' ? v.lastIndexOf('\n', head - 1) + 1 : 0; }
    else if (k === 'End') { const e = !mod && $.name(n) === 'textarea' ? v.indexOf('\n', head) : -1; to = e < 0 ? v.length : e; }
    else if (k === 'ArrowUp' || k === 'ArrowDown') { const ls = v.lastIndexOf('\n', head - 1) + 1; if (k === 'ArrowUp') { if (ls === 0) to = 0; else { const ps = v.lastIndexOf('\n', ls - 2) + 1; to = Math.min(ps + head - ls, ls - 1); } } else { const le = v.indexOf('\n', head); if (le < 0) to = v.length; else { const ne = v.indexOf('\n', le + 1); to = Math.min(le + 1 + head - ls, ne < 0 ? v.length : ne); } } }
    else if (!(p.modifiers & 8) && r.start !== r.end) to = fwd ? r.end : r.start;
    else if (p.modifiers & 2) { to = K.wordStep ? K.wordStep(v, head, fwd) : head; }
    else to = characterEdge(v, head, fwd);
    if (p.modifiers & 8) hide(n, SELR, { start: Math.min(anchor, to), end: Math.max(anchor, to), dir: to < anchor ? 'backward' : 'forward' }); else caret(n, to);
    $.touch(n);
    revealCaret(n, to);
    return;
  }
  if (n && (isEditable(n) || richHost(n))) return;
  const on = n || K.pressedNear() || document.documentElement, box = chain(on).find(e => (e !== document.body || ownScroll(e)) && e !== document.documentElement && /auto|scroll/.test($.style(e, 'overflow-y')));
  // Moves on by most of what shows, less what scroll-padding keeps clear.
  const tall = box ? $.metrics(box)[1] : G.innerHeight, pads = getComputedStyle(box || document.documentElement);
  const page = Math.floor(Math.max(0, tall - usedScrollPadding(pads, 'top', tall) - usedScrollPadding(pads, 'bottom', tall)) * 0.875);
  const dy = { PageDown: page, PageUp: -page, ' ': p.modifiers & 8 ? -page : page, ArrowDown: 40, ArrowUp: -40, End: 1e9, Home: -1e9 }[k], dx = { ArrowLeft: -40, ArrowRight: 40 }[k];
  if (dx || dy) scrollFrom(on, dx || 0, dy || 0, undefined, undefined, /^Arrow/.test(k) ? SNAP_STEP : /^(Home|End)$/.test(k) ? SNAP_TO : SNAP_PAGE, !/^(Home|End)$/.test(k));
};
// The element a space went down on.
let spaced = null;
// Whether the page kept the last key that went down from being typed.
let keyHeld = false;
const findAccessKey = (root, want) => {
  const walk = n => {
    for (let c = $.first(n); c; c = $.next(c)) {
      if ($.kind(c) === 1) {
        const ak = $.attr(c, 'accesskey');
        if (ak !== null && !$.disabled(c) && !blocked(c)) {
          for (const tok of ak.trim().split(/\s+/)) {
            if ([...tok].length === 1 && lc(tok) === want) return c;
          }
        }
        const sr = $.shadow(c, false);
        if (sr) { const hit = walk(sr); if (hit) return hit; }
        const hit = walk(c);
        if (hit) return hit;
      }
    }
    return null;
  };
  return walk(root);
};
const activateAccessKey = p => {
  const m = p.modifiers || 0;
  if (!(m & 1) || (m & 4) || !((m & 8) || (m & 2))) return false;
  let ak = p.key && [...p.key].length === 1 ? p.key : '';
  if (!ak && p.code) {
    const km = /^Key([A-Z])$/.exec(p.code) || /^Digit(\d)$/.exec(p.code);
    if (km) ak = km[1];
  }
  if (!ak) return false;
  const el = findAccessKey(document, lc(ak));
  if (!el) return false;
  if (focusable(el, true)) K.focus(el);
  K.click(el, new PointerEvent('click', { bubbles: true, cancelable: true, composed: true, view: G, detail: 0, pointerId: -1 }), true);
  return true;
};
K.key = p => {
  if (dragging && p.key === 'Escape' && (p.type === 'keyDown' || p.type === 'rawKeyDown')) {
    K.externalDrag({type:'dragCancel'});
    K.endDrag({...K.lastMouse, effect:'none'});
    return;
  }
  if (K.lastMouse) K.lastMouse.modifiers = p.modifiers || 0;
  if ((p.type === 'rawKeyDown' || p.type === 'keyDown') &&
      !(p.modifiers & 7) && !/^(Shift|Control|Alt|Meta)$/.test(p.key)) {
    if (p.key !== 'Escape') K.recordActivation();
    K.keyed = true; K.pointed = false;
    // A keyboard action can reveal the existing focus without moving it.
    const focused = $.focus();
    if (focused && !$.matches(focused, ':focus-visible')) $.focus(focused, true);
  }
  const init = keyInit(p);
  if (p.type === 'char') { if (p.text && !keyHeld) charKey(p, p.text); return; }
  if (p.type === 'keyUp') {
    if (p.key === ' ') keyReleased();
    const t = keyTarget();
    const ok = fire(t, new KeyboardEvent('keyup', init));
    const n = $.focus();
    if (ok && p.key === ' ' && n && spaced === n && ($.name(n) === 'button' || $.name(n) === 'summary' || labelStop(n) || ($.name(n) === 'input' && !TYPED.includes(n.type) && n.type !== 'range'))) K.click(n, new PointerEvent('click', { bubbles: true, cancelable: true, composed: true, view: G, pointerId: -1 }), true, labelStop(n));
    return;
  }
  const on = $.focus();
  if (p.key === ' ') spaced = null;
  keyHeld = !fire(keyTarget(), new KeyboardEvent('keydown', init));
  if (keyHeld) return;
  if (partKey(p)) { keyHeld = true; return; }
  if (p.key === ' ' && $.focus() === on) {
    spaced = on;
    if (on && !$.disabled(on) && $.ns(on) === 0 && (['button', 'summary'].includes($.name(on)) || $.name(on) === 'input' && !TYPED.includes(on.type) && on.type !== 'range')) { $.press(null, false, on); keyPressed = true; }
  }
  if (activateAccessKey(p)) { keyHeld = true; return; }
  if (selectKey(p)) { keyHeld = true; return; }
  if (p.text && !(p.modifiers & 6 && p.text !== '\r')) charKey(p, p.text);
  // A space without its text does nothing yet: a "char" brings that.
  else if (p.key !== ' ' || p.modifiers & 6) defaultKey(p);
  for (const c of p.commands || []) if (lc(c).replace(':', '') === 'selectall') selectAll($.focus());
};

// ------------------------------------------------------------------ mouse
const HIT_PICKER = $.symbol('hit picker');
// In a select's picker, or in what a details element opens but not in one of
// the elements there: a number.
const partHit = part => part === 4 || part === 6 && 6;
let overPicker = false, downAt = null, dragging = null;
// The element the pointer is locked to, if any: see 6-v-pointer-lock.js.
let locked = null;
const chain = n => { const out = []; while (n) { if ($.kind(n) === 1) out.push(n); n = flatUp(n); } return out; };
const BUTTONS = { none: 0, left: 0, middle: 1, right: 2, back: 3, forward: 4 }, BUTTON_BITS = [1, 4, 2, 8, 16];
const mouseInit = (p, o) => ({ [HIT_PSEUDO]:p[HIT_PSEUDO], bubbles: true, cancelable: true, composed: true, view: G, clientX: Math.floor(p.x), clientY: Math.floor(p.y), screenX: Math.floor(p.x), screenY: Math.floor(p.y), button: BUTTONS[p.button] || 0, buttons: p.buttons || 0, altKey: !!(p.modifiers & 1), ctrlKey: !!(p.modifiers & 2), metaKey: !!(p.modifiers & 4), shiftKey: !!(p.modifiers & 8), ...o });
// Where the mouse was last, for how far a move goes. Only moves say so.
let mouseX = null, mouseY = null;
const movedBy = p => ({ movementX: mouseX === null ? 0 : Math.floor(p.x) - Math.floor(mouseX), movementY: mouseY === null ? 0 : Math.floor(p.y) - Math.floor(mouseY) });
// What mouse events, or those of one pointer, have said it is over: the
// element, and with it all that is around it.
const newPlace = () => ({ over: null, path: [] });
const mouseAt = newPlace();
// `next` is what is to capture the pointer, `current` what the page was told.
const newPointer = (id, kind, primary) => ({ id, kind, primary, at: newPlace(), current: null, next: null, down: false });
const pointers = new Map([[1, newPointer(1, 'mouse', true)]]);
let nextPointer = 2, pen = null;
const pointerFor = p => {
  if (p.pointerType !== 'pen') return pointers.get(1);
  if (!pen) pointers.set(nextPointer, pen = newPointer(nextPointer++, 'pen', true));
  return pen;
};
const pointer = (type, p, o) => {
  const init = mouseInit(p), who = p.who || pointers.get(1);
  // Mouse compatibility events and clicks use integral CSS pixels.
  if (type !== 'click' && type !== 'auxclick' && type !== 'contextmenu') {
    init.clientX = init.screenX = p.x;
    init.clientY = init.screenY = p.y;
    if (p.type === 'mouseMoved') init.button = -1;
    if (who.kind === 'touch' || who.kind === 'pen') {
      // The input may say more exactly than in whole degrees how it leans.
      if (p.tiltX || p.tiltY) {
        Object.assign(init, penAngles(p.tiltX || 0, p.tiltY || 0));
        init.tiltX = Math.round(p.tiltX || 0); init.tiltY = Math.round(p.tiltY || 0);
      }
      if (p.twist) init.twist = p.twist;
      if (p.tangentialPressure) init.tangentialPressure = p.tangentialPressure;
    }
    if (p.width) { init.width = p.width; init.height = p.height; }
    init.isPrimary = who.primary;
    if (who.kind === 'mouse') init.persistentDeviceId = 1;
  } else init.isPrimary = who.kind === 'mouse';
  return new PointerEvent(type, { ...init, pointerId:who.id, pointerType:who.kind, pressure:p.buttons ? who.kind === 'mouse' ? 0.5 : p.force ?? 1 : 0, ...o });
};
const OF_POINTER = ['pointerout', 'pointerleave', 'pointerover', 'pointerenter'], OF_MOUSE = ['mouseout', 'mouseleave', 'mouseover', 'mouseenter'];
// Tells what a pointer left and what it came to. What was removed in the
// meantime isn't told, and is new when it comes back: see K.pointedRemoved.
const crossTo = (at, t, names, make) => {
  const old = at.over && $.connected(at.over) ? at.over : null;
  if (old === t && (t || !at.path.length)) return;
  const was = at.path.filter(n => $.connected(n)), path = chain(t), had = new Set(was), stay = new Set(path);
  at.over = t; at.path = path.slice();
  K.pointing = true;
  // Many elements can be left and entered at once, and few pages listen.
  const each = (type, list, relatedTarget) => {
    if (!list.length) return;
    const hears = hearing(type), init = { bubbles: false, cancelable: false, composed: false, relatedTarget };
    for (const n of list) if (hears(n)) { fire(n, make(type, init)); hears.reset(); }
  };
  if (old) fire(old, make(names[0], { relatedTarget: t }));
  each(names[1], was.filter(n => !stay.has(n)), t);
  if (t) fire(t, make(names[2], { relatedTarget: old }));
  each(names[3], path.filter(n => !had.has(n)).reverse(), old);
};
const pointerCrosses = (who, t, p) => crossTo(who.at, t, OF_POINTER, (type, o) => pointer(type, p, o));
const mouseCrosses = (t, p) => crossTo(mouseAt, t, OF_MOUSE, (type, o) => new MouseEvent(type, mouseInit(p, { button: 0, ...o })));
// Mouse events after a pointer event go to what is around the target when
// a listener took that away, also if it's back by now.
const mouseTarget = t => (!mouseAt.over && mouseAt.path.length ? mouseAt.path[0] : t);
K.pointing = false;
K.pointedRemoved = node => {
  if (wheelTxn && flatHas(node, wheelTxn.target)) clearWheelTxn();
  const leaves = at => { const i = at.path.indexOf(node); if (i >= 0) { at.over = null; at.path.splice(0, i + 1); } };
  leaves(mouseAt);
  for (const who of pointers.values()) {
    leaves(who.at);
    if (who.next && flatHas(node, who.next)) who.next = null;
  }
  if (downAt && flatHas(node, downAt.t)) downAt.gone = true;
  if (locked && flatHas(node, locked.el)) unlockPointer();
};
// A change of capture takes effect just before the next pointer event.
// hasPointerCapture observes the pending target immediately.
K.capturePointer = (element,id,action) => {
  if (!$.isNode(element) || $.kind(element) !== 1) throw new TypeError('Illegal invocation');
  const who = pointers.get(id);
  if (action === 'has') return !!who && who.next === element && $.connected(element);
  if (!who) fail('NotFoundError','Unknown pointer');
  if (action === 'set') {
    if (!$.connected(element)) fail('InvalidStateError','Element is disconnected');
    if (locked) fail('InvalidStateError','The pointer is locked');
    if (who.down) { who.next = element; K.pointing = true; }
  } else if (who.next === element) who.next = null;
};
const applyCapture = (who,p,end = false) => {
  if (end || (who.next && !$.connected(who.next))) who.next = null;
  const {current,next} = who;
  if (current !== next) {
    who.current = next;
    if (current) fire($.connected(current) ? current : document, pointer('lostpointercapture',p,{cancelable:false}));
    if (next) {
      pointerCrosses(who,next,p);
      fire(next,pointer('gotpointercapture',p,{cancelable:false}));
    }
  }
  return next;
};
// The control of the label around an element, which is :hover and :active with it.
const labeledBy = n => { const l = n && $.closest(n, 'label'); return l && $.ns(l) === 0 ? labelControl(l) : null; };
const hover = (t, p) => {
  const inPicker = p?.[HIT_PICKER] || false;
  $.hover(t, inPicker, labeledBy(t));
  overPicker = inPicker;
  if (p[HIT_PSEUDO]) p = { ...p, [HIT_PSEUDO]:null };
  if (!p.touched) pointerCrosses(p.who, t, p);
  if (!t || $.connected(t)) mouseCrosses(t, p);
};
const DT_ITEM = $.symbol('dt item'), DT_LIST = $.symbol('dt list'), DT_DATA = $.symbol('dt data');
const dtItemOf = t => { if (!t || !_hasOwn.call(t, DT_ITEM)) throw new TypeError('Illegal invocation'); return t[DT_ITEM]; };
const dtListOf = t => { if (!t || !_hasOwn.call(t, DT_LIST)) throw new TypeError('Illegal invocation'); return t; };
const dtDataOf = t => { if (!t || !_hasOwn.call(t, DT_DATA)) throw new TypeError('Illegal invocation'); return t[DT_DATA]; };
const makeDTItem = (kind, type, v) => {
  const o = Object.create(DataTransferItem.prototype);
  hide(o, DT_ITEM, { kind, type });
  hide(o, '_v', v);
  return o;
};
const makeDTList = d => {
  const o = Object.create(DataTransferItemList.prototype);
  hide(o, DT_LIST, true);
  hide(o, '_t', d);
  hide(o, '_l', []);
  return o;
};
class DataTransferItem {
  constructor() { illegal(); }
  get kind() { return dtItemOf(this).kind; }
  get type() { return dtItemOf(this).type; }
  getAsString(f) { const d = dtItemOf(this); need(1, arguments, "'getAsString' on 'DataTransferItem'"); if (d.kind === 'string' && typeof f === 'function') setTimeout(() => f(this._v), 0); }
  getAsFile() { return dtItemOf(this).kind === 'file' ? this._v : null; }
  webkitGetAsEntry() { dtItemOf(this); return null; }
}
tag(DataTransferItem, 'DataTransferItem');
class DataTransferItemList {
  constructor() { illegal(); }
  get length() { return dtListOf(this)._l.length; }
  add(v, type = undefined) {
    dtListOf(this);
    need(1, arguments, "'add' on 'DataTransferItemList'");
    if (this._t._external) return null;
    const file = isWebFile(v);
    if (!file) {
      need(2, arguments, "'add' on 'DataTransferItemList'");
      if (this._l.some(i => i.kind === 'string' && i.type === lc(type))) fail('NotSupportedError', `Failed to execute 'add' on 'DataTransferItemList': An item already exists for type '${lc(type)}'.`);
    }
    const i = file ? makeDTItem('file', v.type, v) : makeDTItem('string', lc(type), str(v));
    this[this._l.push(i) - 1] = i;
    hide(this._t, '_files', null);
    return i;
  }
  remove(n) {
    dtListOf(this);
    need(1, arguments, "'remove' on 'DataTransferItemList'");
    if (this._t._external) fail('InvalidStateError', 'The data store is read-only.');
    n = toULong(n);
    this._reset(this._l.filter((_, i) => i !== n));
  }
  clear() { dtListOf(this); if (!this._t._external) this._reset([]); }
  _reset(l) { for (let i = 0; i < this._l.length; i++) delete this[i]; hide(this, '_l', l); hide(this._t, '_files', null); l.forEach((x, i) => { this[i] = x; }); }
  [Symbol.iterator]() { return dtListOf(this)._l[Symbol.iterator](); }
}
tag(DataTransferItemList, 'DataTransferItemList');
const dataType = t => ((t = lc(str(t))) === 'text' ? 'text/plain' : t === 'url' ? 'text/uri-list' : t);
class DataTransfer {
  constructor() { hide(this, DT_DATA, { items: makeDTList(this), dropEffect: 'none', effectAllowed: 'none' }); }
  get dropEffect() { return dtDataOf(this).dropEffect; }
  set dropEffect(v) { const d = dtDataOf(this); v = str(v); if (['none', 'copy', 'link', 'move'].includes(v)) d.dropEffect = v; }
  get effectAllowed() { return dtDataOf(this).effectAllowed; }
  set effectAllowed(v) { const d = dtDataOf(this); v = str(v); if (['none', 'copy', 'copyLink', 'copyMove', 'link', 'linkMove', 'move', 'all', 'uninitialized'].includes(v)) d.effectAllowed = v; }
  get items() { return dtDataOf(this).items; }
  get types() { const l = dtDataOf(this).items._l; return [...l.filter(i => i.kind === 'string').map(i => i.type), ...(l.some(i => i.kind === 'file') ? ['Files'] : [])]; }
  get files() { dtDataOf(this); if (!this._files) hide(this, '_files', fileList(this.items._l.filter(i => i.kind === 'file').map(i => i._v))); return this._files; }
  getData(t) { const d = dtDataOf(this); need(1, arguments, "'getData' on 'DataTransfer'"); const i = d.items._l.find(x => x.kind === 'string' && x.type === dataType(t)); return i ? i._v : ''; }
  setData(t, v) { const d = dtDataOf(this); need(2, arguments, "'setData' on 'DataTransfer'"); if (this._external) return; t = dataType(t); d.items._reset(d.items._l.filter(i => i.kind !== 'string' || i.type !== t)); d.items.add(v, t); }
  clearData(t = undefined) { const d = dtDataOf(this); if (this._external) return; d.items._reset(d.items._l.filter(i => i.kind !== 'string' || (t !== undefined && i.type !== dataType(t)))); }
  setDragImage(image, x, y) { dtDataOf(this); need(3, arguments, "'setDragImage' on 'DataTransfer'"); if (!$.isNode(image) || $.kind(image) !== 1) throw new TypeError("Failed to execute 'setDragImage' on 'DataTransfer': parameter 1 is not of type 'Element'."); toLong(x); toLong(y); }
}
tag(DataTransfer, 'DataTransfer');
// CDP can bring a drag from outside the page. A different DataTransfer
// goes with each event. Only drop exposes the source text to the page.
let dragTarget = null;
const dragAllowed = {
  0:'none', 1:'copy', 2:'link', 3:'copyLink', 16:'move', 17:'copyMove', 18:'linkMove', 19:'all'
};
K.externalDrag = p => {
  const {type, data} = p;
  if (type === 'dragCancel') { dragTarget = null; return; }
  const ops = data.dragOperationsMask & 19;
  const preferred = ops & 1 ? 'copy' : ops & 2 ? 'link' : ops & 16 ? 'move' : 'none';
  const send = (target, name, related = null, effect = preferred) => {
    const dt = new DataTransfer();
    dt.effectAllowed = dragAllowed[ops];
    dt.dropEffect = effect;
    for (const item of data.items) dt.setData(item.mimeType, name === 'drop' ? item.data : '');
    hide(dt, '_external', true);
    // An unaccepted drop exits the drag with no keyboard state.
    const init = name === 'dragleave' && !related ? { ...p, modifiers:0 } : p;
    const ev = new DragEvent(name, mouseInit(init, {dataTransfer:dt, relatedTarget:related, cancelable:name !== 'dragleave'}));
    const accepted = !fire(target,ev);
    dt.items._reset([]);
    return accepted ? dt.dropEffect : 'none';
  };
  const target = type === 'leaveFrame' ? null : K.hitTest(p.x,p.y);
  if (target !== dragTarget) {
    const replaced = !!dragTarget;
    if (target) send(target,'dragenter',dragTarget);
    if (dragTarget) send(dragTarget,'dragleave',target,'none');
    dragTarget = target;
    if (type !== 'drop') return;
    // A replacement under the pointer never accepted the previous drag.
    if (replaced) {
      dragTarget = null;
      if (target) send(target,'dragleave',null,'none');
      return 'none';
    }
  }
  if (!target) return;
  const effect = send(target,'dragover');
  if (type !== 'drop') return;
  dragTarget = null;
  if (({copy:1,link:2,move:16}[effect] || 0) & ops) {
    send(target,'drop',null,effect);
    return effect;
  }
  if ($.connected(target)) send(target,'dragleave',null,'none');
  return 'none';
};
// Keep the writable store local to dragstart. The host can route its text
// snapshot across frame boundaries using the same path as an external drag.
const startDrag = (el, at, p) => {
  const dt = new DataTransfer();
  dt.effectAllowed = 'uninitialized';
  if ($.name(el) === 'a' && el.href) {
    dt.setData('text/uri-list',el.href);
    dt.setData('text/plain',el.href);
  }
  if (!fire(el,new DragEvent('dragstart',mouseInit({...p,x:at.x,y:at.y},{dataTransfer:dt})))) return;
  const mask = Object.keys(dragAllowed).find(k => dragAllowed[k] === dt.effectAllowed);
  const items = dt.items._l.filter(i => i.kind === 'string').map(i => ({mimeType:i.type,data:i._v}));
  const data = {items, dragOperationsMask:mask === undefined ? 19 : +mask};
  dragging = {el, data, allowed:mask === undefined ? 'uninitialized' : dt.effectAllowed};
  dt.items._reset([]);
  hide(dt,'_external',true);
  downAt = selecting = null;
  letGo();
  const who = p.who, away = { ...p, x:0, y:0, buttons:0, type:'mouseMoved' };
  fire(who.at.over || el, pointer('pointercancel',away,{cancelable:false,button:0}));
  applyCapture(who,away,true);
  who.down = false;
  quiet = false;
  return data;
};
const dragSource = (d, type, p) => {
  const dt = new DataTransfer();
  dt.effectAllowed = d.allowed;
  dt.dropEffect = p.effect || 'none';
  for (const item of d.data.items) dt.setData(item.mimeType,'');
  hide(dt,'_external',true);
  fire(d.el, new DragEvent(type,mouseInit(p,{dataTransfer:dt,cancelable:type !== 'dragend'})));
  dt.items._reset([]);
};
K.endDrag = p => {
  const d = dragging;
  dragging = null;
  $.press(null);
  if (d) dragSource(d,'dragend',p);
};
// Selecting with the mouse: from where, in a control or text.
let selecting = null;
// Whether the page prevented the mouse's events, of the pointer that's down.
let quiet = false;
// Whether the last press was dragged from.
let dragged = false;
// Whether user-select keeps an element's text from being selected.
const unselectable = e => { for (; e; e = $.kind(e) === 11 ? $.hostOf(e) : $.parent(e)) { if ($.kind(e) !== 1) continue; const v = $.style(e, 'user-select'); if ($.attr(e, 'contenteditable') !== null && richHost(e) === e) return false; if (v === 'none') return true; if (v !== 'auto' && v !== '') return false; } return false; };
// The text nearest to a point in the box an element is in, or one around that.
const textAt = (t, x, y, out) => {
  for (let e = t; e; e = $.kind(e) === 11 ? $.hostOf(e) : $.parent(e)) {
    if ($.kind(e) !== 1) continue;
    if (/^(inline|contents)$/.test($.style(e, 'display'))) continue;
    const c = $.caretAt(x, y, e);
    if (c) return c;
    if (e === out) return null;
  }
  return null;
};
// The word, or the whole block's text, around a place in a text node.
const wordAt = (n, o) => {
  const s = $.data(n), kind = c => (/[\p{L}\p{N}_]/u.test(c) ? 1 : /\s/.test(c) ? 2 : 3);
  if (!s) return [0, 0];
  const i = Math.min(o, s.length - 1), k = kind(s[i]);
  let a = i, z = i + 1;
  while (a > 0 && kind(s[a - 1]) === k) a--;
  while (z < s.length && kind(s[z]) === k) z++;
  return [a, z];
};
// A list of options or a slider being worked with the mouse.
let working = null;
const isList = n => {
  if ($.name(n) !== 'select' || $.ns(n) !== 0) return false;
  // Match select_size even above the reflected .size limit.
  const size = leadingInt($.attr(n, 'size'), 4294967295);
  return size > 1 || (n.multiple && size !== 1);
};
const chosen = n => optionsOf(n).map(o => (selectedOptions(n).includes(o) ? 1 : 0)).join('');
const grabList = (n, t, p) => {
  const o = $.closest($.kind(t) === 1 ? t : $.parent(t), 'option');
  if (!o || $.disabled(o)) return;
  if (p.touched && n.multiple) { working = { list: n, was: chosen(n), still: true }; o.selected = !o.selected; return; }
  const l = optionsOf(n), i = l.indexOf(o), from = n[LAST] === undefined ? i : n[LAST];
  working = { list: n, was: chosen(n), at: i, keep: l.map(x => x.selected), only: !(n.multiple && p.modifiers & 6) };
  if (n.multiple && p.modifiers & 8) { working.at = from; }
  else {
    hide(n, LAST, i);
    if (n.multiple && p.modifiers & 6) { o.selected = !o.selected; working.keep[i] = o.selected; working.put = o.selected; return; }
  }
  dragList(t);
};
const dragList = t => {
  if (working.still) return;
  const n = working.list, o = $.closest($.kind(t) === 1 ? t : $.parent(t), 'option');
  if (!o || selectOf(o) !== n || $.disabled(o)) return;
  const l = optionsOf(n), i = l.indexOf(o);
  if (!n.multiple) { if (choiceNow(n) !== o) pickOption(n, o); else $.setState(o, $.state(o) | 8); return; }
  const a = Math.min(i, working.at), z = Math.max(i, working.at);
  l.forEach((x, k) => { const on = $.disabled(x) ? x.selected : k >= a && k <= z ? working.only || working.put : working.only ? false : working.keep[k]; if (x.selected !== on) x.selected = on; });
};
const LAST = $.symbol('the option last pressed');
// Slider values start at inline-start. Sideways-lr runs bottom to top in LTR.
const sliderAxis = n => {
  const mode = $.style(n, 'writing-mode'), sideways = mode === 'sideways-lr';
  return { vertical: mode !== 'horizontal-tb', reverse: ($.style(n, 'direction') === 'rtl') !== sideways, sideways };
};
const sliderPoint = (n, p) => {
  const r = n.getBoundingClientRect(), { vertical, reverse } = sliderAxis(n);
  const pos = vertical ? p.y - r.y : p.x - r.x;
  const length = vertical ? r.height : r.width;
  return { at: (reverse ? length - pos : pos) - 8, travel: Math.max(0, length - 16) };
};
const slide = p => {
  const n = working.slider, { at, travel } = sliderPoint(n, p);
  const f = travel ? at / travel : 0;
  const lo = minOf(n), hi = Math.max(lo, maxOf(n)), old = n.value;
  userSets(n, 'value', String(lo + Math.max(0, Math.min(1, f)) * (hi - lo)));
  if (n.value !== old) fire(n, new Event('input', { bubbles: true, composed: true }));
};
const grabSlider = (n, p) => {
  const { at, travel } = sliderPoint(n, p), lo = minOf(n), hi = Math.max(lo, maxOf(n));
  const f = hi > lo ? (Number(n.value) - lo) / (hi - lo) : 0;
  const off = at - f * travel;
  working = { slider: n, was: n.value };
  // Pressing inside the thumb keeps its value until the pointer moves.
  if (Math.abs(off) > 8) slide(p);
};
// One step of a number field, as its arrows make it. Gives whether it went.
const stepNumber = (n, up) => {
  const v = steppedTo(n, up ? 1 : -1);
  if (v === null || v === n.value) return false;
  if (!fire(n, new InputEvent('beforeinput', { bubbles: true, cancelable: true, composed: true, inputType: 'insertText', data: v }))) return false;
  if (K.left || !$.connected(n)) return false;
  userSets(n, 'value', v);
  syncControl(n, true);
  fire(n, new Event('input', { bubbles: true, composed: true }));
  return !K.left;
};
// Which of a number field's arrows is at a place: 1 up, -1 down, 0 neither.
// Pages mostly name the arrows in their styles to hide them.
const spinAt = (n, p) => {
  if ($.name(n) !== 'input' || $.ns(n) !== 0 || n.type !== 'number' || $.disabled(n) || $.attr(n, 'readonly') !== null || $.style(n, 'writing-mode') !== 'horizontal-tb') return 0;
  const css = getComputedStyle(n), px = k => parseFloat(css[k]) || 0, r = n.getBoundingClientRect(), wide = 15 * (px('zoom') || 1);
  const left = r.left + px('borderLeftWidth') + px('paddingLeft'), right = r.right - px('borderRightWidth') - px('paddingRight');
  const from = css.direction === 'rtl' ? left : right - wide;
  if (p.x < from || p.x >= from + wide || p.y < r.top + px('borderTopWidth') || p.y >= r.bottom - px('borderBottomWidth')) return 0;
  if (K.stylesMention($.root(n), 'inner-spin-button')) return 0;
  return p.y < (r.top + r.bottom) / 2 ? 1 : -1;
};
const grabSpin = (n, way) => {
  const w = working = { spin: n, was: n.value, timer: 0 };
  const go = wait => {
    if (stepNumber(n, way > 0) && working === w) w.timer = setTimeout(go, wait, 30);
  };
  go(500);
};
const letGo = () => {
  const w = working;
  working = null;
  if (!w) return;
  if (w.spin) { clearTimeout(w.timer); if (w.spin.value !== w.was) fireSimple(w.spin, 'change', true); return; }
  if (w.slider) { if (w.slider.value !== w.was) fireSimple(w.slider, 'change', true); }
  else if (chosen(w.list) !== w.was) toggleInput(w.list);
};
const press = (t, f, p, n) => {
  if (f && !$.disabled(f) && isList(f) && !looksBase(f)) { grabList(f, t, p); return; }
  if (f && !$.disabled(f) && $.name(f) === 'input' && f.type === 'range') { grabSlider(f, p); return; }
  selecting = null;
  const way = f && !p.touched ? spinAt(f, p) : 0;
  if (way) { grabSpin(f, way); return; }
  if (n > 1 && dragged) n = 1;
  dragged = false;
  if (f && isEditable(f)) {
    const at = $.caretAt(p.x, p.y, f), v = f.value, o = at ? Math.min(at[1], v.length) : v.length;
    if ((p.modifiers & 8) && f[SELR]) { const r = f[SELR], from = r.dir === 'backward' ? r.end : r.start; setSelRange(f, Math.min(from, o), Math.max(from, o), o < from ? 'backward' : 'forward'); selecting = { control: f, at: from }; }
    else if (n === 2 && v) {
      let a = o, z = o;
      const k = /\w/.test(v[o] || v[o - 1] || '') ? /\w/ : /\S/;
      while (a > 0 && k.test(v[a - 1])) a--;
      while (z < v.length && k.test(v[z])) z++;
      caret(f, a, z); selectLater(f);
    } else if (n >= 3) {
      const area = $.name(f) === 'textarea', nl = area ? v.indexOf('\n', o) : -1;
      caret(f, area ? v.lastIndexOf('\n', o - 1) + 1 : 0, nl < 0 ? v.length : nl + 1); selectLater(f);
    } else { caret(f, o); selecting = { control: f, at: o }; }
    selectionMoved();
    return;
  }
  const e = $.kind(t) === 1 ? t : $.parent(t);
  if (!e || $.closest(e, 'button, select, input, textarea')) return;
  if (unselectable(e)) { if (selRange0() && !richHost(e)) selected(theSelection, null); return; }
  if (!richHost(e) && $.closest(e, 'a[href]')) return;
  K.lastSelControl = null;
  const host = f && richHost(f);
  const within = isDrawing(e);
  if (!host && !within && /^(img|canvas|video|audio|iframe|object|embed|svg)$/.test($.name(e))) { if (selRange0()) selected(theSelection, null); return; }
  // Something empty takes the caret itself, whatever text is behind it.
  const empty = !host && !within && !$.kids(e, false).length && !/^(inline|contents)$/.test($.style(e, 'display'));
  if (empty) n = 1;
  const at = empty ? [e, 0] : textAt(e, p.x, p.y, within ? e : host), more = (p.modifiers & 8) && !$.closest(e, 'a[href]');
  if (!at) {
    if (host) { const r = new Range(); r.selectNodeContents(host); r.collapse(false); selected(theSelection, r); }
    else if (selRange0()) selected(theSelection, null);
    return;
  }
  if (!fire(at[0], new Event('selectstart', { bubbles: true, cancelable: true, composed: true }))) return;
  if (more && selRange0()) theSelection.extend(at[0], at[1]);
  else if (n === 2) { const [a, z] = wordAt(at[0], at[1]); selectFrom(theSelection, at[0], a, at[0], z); theSelection[SEL].dir = 'none'; }
  else if (n >= 3) {
    let b = $.parent(at[0]);
    while ($.parent(b) && $.kind($.parent(b)) === 1 && /^(inline|contents)$/.test($.style(b, 'display'))) b = $.parent(b);
    selectFrom(theSelection, b, 0, b, $.kids(b, false).length);
    theSelection[SEL].dir = 'none';
  } else selectFrom(theSelection, at[0], at[1], at[0], at[1]);
  selecting = { host };
};
const dragSelect = (t, p) => {
  dragged = true;
  if (selecting.control) {
    const f = selecting.control, at = $.caretAt(p.x, p.y, f);
    if (at) setSelRange(f, Math.min(at[1], selecting.at), Math.max(at[1], selecting.at), at[1] < selecting.at ? 'backward' : 'forward');
    return;
  }
  const e = $.kind(t) === 1 ? t : $.parent(t);
  if (!e || !selRange0() || (!selecting.host && unselectable(e))) return;
  const at = selecting.host && !$.contains(selecting.host, e) ? $.caretAt(p.x, p.y, selecting.host) : textAt(e, p.x, p.y, selecting.host);
  if (at && (at[0] !== theSelection.focusNode || at[1] !== theSelection.focusOffset)) theSelection.extend(at[0], at[1]);
};
// Scrolls what is around an element that can still go that way: a box, the
// document, or what is around the frame it is in.
const scrollFrom = (t, dx, dy, gesture, part, way = SNAP_TO, by = true) => {
  // A group of scroll markers, and a scroll button, are beside what scrolls.
  const group = part && ($.partInfo(part)[3] || part), beside = group && $.parent(group);
  for (const n of group ? [group, ...(flatUp(beside) ? chain(flatUp(beside)) : [beside])] : openPickers.size ? pickerChain(t) : chain(t)) {
    // A finger's drag stays with what it scrolled first.
    if (gesture?.latch && gesture.latch !== n) continue;
    const root = n === document.documentElement, m = $.metrics(n);
    if (!root && (n === document.body && !ownScroll(n) || !/auto|scroll/.test($.style(n, 'overflow-y') + $.style(n, 'overflow-x')))) {
      // A hidden overflow can't be scrolled this way, but can still end it.
      if (!root && n !== document.body && $.style(n, 'overflow-x') === 'hidden' && $.style(n, 'overflow-y') === 'hidden') {
        const css = getComputedStyle(n);
        if (/^(none|contain)$/.test(css.overscrollBehaviorX)) dx = 0;
        if (/^(none|contain)$/.test(css.overscrollBehaviorY)) dy = 0;
        if (!dx && !dy) return;
      }
      continue;
    }
    if (root && visual.scale > 1) {
      const [vw, vh] = $.viewport(true, 0);
      const maxX = Math.max(0, vw - vw / visual.scale), maxY = Math.max(0, vh - vh / visual.scale);
      const nx = Math.max(0, Math.min(maxX, visual.x + dx));
      const ny = Math.max(0, Math.min(maxY, visual.y + dy));
      const usedX = nx - visual.x, usedY = ny - visual.y;
      if (usedX || usedY) {
        visual.x = nx; visual.y = ny;
        dx -= usedX; dy -= usedY;
        if (gesture) gesture.vvScrolled = true;
        fireSimple(G.visualViewport, 'scroll');
        if (!gesture) setTimeout(() => fireSimple(G.visualViewport, 'scrollend'), 0);
      }
      if (!dx && !dy) return;
    }
    const down = root ? vp()[3] : m[6], right = root ? vp()[2] : m[7], tall = root ? vp()[1] : m[1], wide = root ? vp()[0] : m[0];
    const x0 = m[10] || 0, y0 = m[11] || 0;
    const y = dy > 0 ? down - y0 + tall < m[5] - 1 : dy < 0 && down > y0, x = dx > 0 ? right - x0 + wide < m[4] - 1 : dx < 0 && right > x0;
    const handX = root || !/hidden|clip/.test($.style(n, 'overflow-x')), handY = root || !/hidden|clip/.test($.style(n, 'overflow-y'));
    if (!(x && handX) && !(y && handY) && !(root && !K.inFrame)) {
      const css = getComputedStyle(n);
      // An axis that can't be scrolled by hand has no end to reach.
      if (handX && /^(none|contain)$/.test(css.overscrollBehaviorX)) dx = 0;
      if (handY && /^(none|contain)$/.test(css.overscrollBehaviorY)) dy = 0;
      if (!dx && !dy) return;
      continue;
    }
    if (gesture?.points) {
      if (!gesture.latch && gesture.rail && getComputedStyle(n).scrollAxisLock === 'none') [dx, dy] = offRail(gesture, dx, dy);
      gesture.latch = n;
    }
    const axes = (dx ? 1 : 0) | (dy ? 2 : 0);
    // An arrow key can go far to what comes next, so show the way there.
    const how = way === SNAP_STEP && $.hasScrollSnap() && $.style(n, 'scroll-snap-type') !== 'none' ? 'smooth' : 'instant';
    if (root) K.scroll(document, vp()[2] + dx, vp()[3] + dy,gesture,how,way,axes,by);
    else {
      K.scroll(n, m[7] + (handX ? dx : 0), m[6] + (handY ? dy : 0),gesture,how,way,axes,by);
      // It did move, though it snaps back to where it was.
      if (!gesture && !scrollMotions.has(n)) scrollNotice(n);
    }
    return;
  }
  if (gesture?.latch && gesture.latch !== K) return;
  if (gesture?.points) gesture.latch = K;
  if (K.inFrame) $.post('scrollOn', JSON.stringify({ dx, dy }));
};
let wheelTxn = null;
const clearWheelTxn = () => { if (wheelTxn) { clearTimeout(wheelTxn.timer); wheelTxn = null; } };
K.frameHover = (target,p) => {
  p.who = pointerFor(p);
  K.lastMouse = target ? p : null; $.stir();
  if (!locked) hover(target,p);
};
K.rehit = () => {
  let p = K.lastMouse;
  if (p && !p.who.next && !p.who.current && !locked && !dragging && !working && !selecting) {
    const hit = K.hitTest(p.x,p.y,true), t = Array.isArray(hit) ? hit[0] : hit;
    p[HIT_PICKER] = hit !== t && partHit(hit[1]);
    $.partAt(1, hit !== t && hit[1] === 7 ? $.partAt(0) : null);
    if (p.type !== 'mouseMoved') K.lastMouse = p = { ...p, type:'mouseMoved', button:'none' };
    hover(t, p);
  }
};
K.mouse = (p, hosted = false) => {
  const who = p.who = p.touched ? p.who : pointerFor(p), { button } = mouseInit(p), bit = BUTTON_BITS[button];
  if (p.type !== 'mouseWheel') { K.lastMouse = p; $.stir(); }
  if (p.type === 'mousePressed') p.buttons |= bit;
  // Only the first button that goes down and the last one that comes up
  // press and release the pointer.
  const others = p.type !== 'mouseWheel' && !p.touched && who.down && !!((p.buttons || 0) & ~bit);
  if (locked && !p.touched && p.type !== 'mouseWheel') { lockedMouse(p, who, button, others); return; }
  const captured = p.type !== 'mouseWheel' && !p.touched && applyCapture(who,p);
  const grabbed = p.type !== 'mousePressed' && (working && (working.slider || working.spin) || downAt?.holds);
  const hit = captured || (grabbed && $.connected(grabbed) && grabbed) || K.hitTest(p.x, p.y, true) || document.documentElement;
  let t = Array.isArray(hit) ? hit[0] : hit;
  if (hit !== t && (hit[1] === 4 || hit[1] === 6)) p[HIT_PICKER] = partHit(hit[1]);
  else if (hit !== t && hit[1] === 5) p[HIT_LABEL] = true;
  else if (hit !== t && hit[1] === 7) p[HIT_PSEUDO] = partPseudo(p[HIT_PART] = $.partAt(0));
  else if (hit !== t && hit[2]) { const v = vtNodes.get(hit[2]); p[HIT_PSEUDO] = v && getPseudo(v[0], vtText(v)); }
  else if (hit !== t) p[HIT_PSEUDO] = pseudoAt(t, hit[1]);
  if (p.type !== 'mouseWheel') $.partAt(1, p[HIT_PART] || null);
  if (p.type === 'mouseMoved') {
    if (wheelTxn && (p.x !== wheelTxn.x || p.y !== wheelTxn.y)) clearWheelTxn();
    if (dragging) {
      dragSource(dragging,'drag',p);
      if (!hosted) K.externalDrag({...p,type:'dragOver',data:dragging.data});
      mouseX = p.x; mouseY = p.y;
      return;
    }
    hover(t, p);
    if (p.buttons & 1) K.inputNow?.(K.now());
    const by = movedBy(p);
    if (!p.touched) fire(t, pointer('pointermove', p, by));
    if (!(p.touched ? p.quiet : quiet)) fire(mouseTarget(t), new MouseEvent('mousemove', mouseInit(p, by)));
    if (downAt && (p.buttons & 1) && !downAt.tried && Math.abs(p.x-downAt.x) + Math.abs(p.y-downAt.y) > 3) {
      downAt.tried = true;
      const el = chain(downAt.t).find(K.draggable);
      const data = el && $.connected(el) && startDrag(el,downAt,p);
      if (data) {
        dragSource(dragging,'drag',p);
        mouseX = p.x; mouseY = p.y;
        if (hosted) return data;
        K.externalDrag({...p,type:'dragEnter',data});
        return;
      }
    }
    if (working && (p.buttons & 1)) { if (working.slider) slide(p); else if (working.list) dragList(t); }
    else if (selecting && (p.buttons & 1)) dragSelect(t, p);
  } else if (p.type === 'mousePressed') {
    K.recordActivation();
    hover(t, p);
    const n = p.clickCount || 1;
    downAt = { t, x: p.x, y: p.y, label: !!p[HIT_LABEL], part: p[HIT_PART], pseudo: p[HIT_PSEUDO] };
    // These keep the mouse until it's let go, as if they were plug-ins.
    if (/^(object|embed)$/.test($.name(t)) && $.ns(t) === 0) downAt.holds = t;
    K.keyed = false; K.moused = true;
    who.down = true;
    keyPressed = false;
    $.press(t, p[HIT_PICKER] || false, labeledBy(t));
    $.partAt(2, p[HIT_PART] || null);
    // A tap has told of its own pointer already.
    if (p.touched) quiet = p.quiet;
    else if (others) fire(t, pointer('pointermove', p));
    else quiet = !fire(t, pointer('pointerdown', p));
    if (!p.touched) lightDown(t, p);
    t = mouseTarget(t);
    const ok = !quiet && fire(t, new MouseEvent('mousedown', mouseInit(p, { detail: n })));
    if (!ok) downAt.tried = true;
    if (p[HIT_PART] && partPressed(p[HIT_PART])) {
      if (ok && n === 1) theSelection.removeAllRanges();
    } else if (ok && !(button === 0 && selectDown(t, p))) {
      let f = t;
      while (f && !($.kind(f) === 1 && takesClick(f) && !(labelStop(f) && !(f === t && p[HIT_LABEL])))) f = flatUp(f);
      const lab = !f && $.closest(t, 'label');
      if (!lab) K.focus(f || null, { mouse: true }); else K.pointed = true;
      tabStartsAt(t);
      if (button === 0) press(t, f, p, n);
      else if (button < 3 && f && !isEditable(f) && richHost(f) && (!selRange0() || selRange0().collapsed || p.modifiers & 8)) press(t, f, p, 1);
    }
    if (p.button === 'right') fire(t, pointer('contextmenu', p));
  } else if (p.type === 'mouseReleased') {
    K.recordActivation();
    if (dragging) {
      const effect = K.externalDrag({...p,type:'drop',data:dragging.data});
      K.endDrag({...p,effect});
      mouseX = p.x; mouseY = p.y;
      return;
    }
    const n = p.clickCount === undefined ? 1 : p.clickCount;
    selecting = null;
    hover(t, p);
    $.press(null);
    $.partAt(2, null);
    if (!p.touched) { fire(t, pointer(others ? 'pointermove' : 'pointerup', p)); lightUp(t, p); }
    t = mouseTarget(t);
    // What a page did to the press may have taken the ::before or ::after away.
    const part = p[HIT_PSEUDO]?.type;
    if ((part === '::before' || part === '::after') && /^(none|normal)$/.test(G.getComputedStyle(t, part).content)) p[HIT_PSEUDO] = null;
    if ((quiet || fire(t, new MouseEvent('mouseup', mouseInit(p, { detail: n })))) && button === 0) selectUp(t, p);
    if (!p.touched && !others) { applyCapture(who,p,true); who.down = false; }
    letGo();
    if (!others) quiet = false;
    const d = downAt;
    downAt = null;
    if (d && !d.gone && n > 0 && $.connected(t)) {
      const ds = chain(d.t), c = captured ? t : chain(t).find(x => ds.includes(x));
      if (c) {
        // A click is for what the press and the release have in common.
        const up = [];
        for (let x = d.pseudo; x && x !== d.t; x = x.parent) up.push(x);
        while (p[HIT_PSEUDO] && !up.includes(p[HIT_PSEUDO])) p[HIT_PSEUDO] = p[HIT_PSEUDO].parent[PSEUDO] ? p[HIT_PSEUDO].parent : null;
        if ((p.button === 'left' || p.button === undefined) && d.part && d.part === p[HIT_PART] && partActs(d.part)) {
          if (fire(c, pointer('click', p, { detail: n, pressure: 0 }))) activatePart(d.part);
          if (n === 2 && $.connected(c)) fire(c, new MouseEvent('dblclick', mouseInit(p, { detail: n })));
        } else if (p.button === 'left' || p.button === undefined) {
          K.click(c, pointer('click', p, { detail: n, pressure: 0 }), true, d.label && !!p[HIT_LABEL] && c === t && c === d.t);
          if (n === 2 && $.connected(c)) fire(c, new MouseEvent('dblclick', mouseInit(p, { detail: n })));
        } else fire(c, pointer('auxclick', p, { detail: n }));
      }
    }
  } else if (p.type === 'mouseWheel') {
    let wt = t;
    if (wheelTxn && wheelTxn.x === p.x && wheelTxn.y === p.y && $.connected(wheelTxn.target) &&
        $.rects(wheelTxn.target).length > 0 && !/^(none|contents)$/.test($.style(wheelTxn.target, 'display'))) {
      wt = wheelTxn.target;
    } else {
      clearWheelTxn();
      wheelTxn = { target: wt, x: p.x, y: p.y, timer: 0 };
      K.pointing = true;
    }
    clearTimeout(wheelTxn.timer);
    wheelTxn.timer = setTimeout(() => { wheelTxn = null; }, 500);
    // The transaction target remains fixed while the hit can change as
    // the content scrolls underneath the pointer.
    if (!fire(wt, new WheelEvent('wheel', mouseInit(p, { [HIT_PSEUDO]: null, relatedTarget: t, deltaX: p.deltaX || 0, deltaY: p.deltaY || 0 })))) return;
    let dx = p.deltaX || 0, dy = p.deltaY || 0;
    const field = dy && $.focus();
    if (field && chain(wt).includes(field) && $.name(field) === 'input' && field.type === 'number' && !$.disabled(field) && $.attr(field, 'readonly') === null) {
      if (stepNumber(field, dy < 0)) hide(field, EDITED, true);
      return;
    }
    if ($.hasScrollSnap()) {
      const g = wheeling ||= { scrolled: new Set(), timer: 0 };
      clearTimeout(g.timer);
      g.timer = setTimeout(() => { wheeling = null; restScroll(g); }, 100);
    }
    scrollFrom(wt, dx, dy, wheeling, p[HIT_PART]);
  }
  mouseX = p.x; mouseY = p.y;
};
// CDP can send just one changed contact or a complete set. Keep the hit
// target from touchstart even if the contact moves over another element.
const touchEvent = (g, type, t, changed) => {
  const all = Array.from(g.points.values(),q => q.contact);
  return fire(t,new TouchEvent(type,{
    bubbles:true,cancelable:type !== 'touchcancel',composed:true,
    touches:all,targetTouches:Array.from(g.points.values()).filter(q => q.t === t).map(q => q.contact),
    changedTouches:changed
  }));
};
const contact = (id, t, pt) => new Touch({
  identifier:id, target:t, clientX:pt.x, clientY:pt.y, pageX:pt.x+G.scrollX, pageY:pt.y+G.scrollY,
  screenX:pt.x, screenY:pt.y, radiusX:pt.radiusX ?? 1, radiusY:pt.radiusY ?? 1,
  rotationAngle:pt.rotationAngle ?? 0, force:pt.force ?? 1
});
// A finger's own event, at its place `pt`.
const touchPlace = (q, pt, type, down) => ({
  x:pt.x, y:pt.y, who:q.who, buttons:down ? 1 : 0, type, modifiers:q.modifiers,
  width:(down ? pt.radiusX ?? 1 : 0.5) * 2, height:(down ? pt.radiusY ?? 1 : 0.5) * 2,
  tiltX:pt.tiltX, tiltY:pt.tiltY, twist:pt.twist, force:pt.force, tangentialPressure:pt.tangentialPressure
});
const fingerUnder = pt => K.hitTest(pt.x, pt.y) || document.documentElement;
const pointerEnds = (q, p) => { applyCapture(q.who, p, true); pointerCrosses(q.who, null, p); pointers.delete(q.who.id); };
// The browser takes the finger for a gesture of its own.
const cancelPointer = q => {
  if (q.canceled) return;
  q.canceled = true;
  const p = touchPlace(q, { x:0, y:0 }, 'mouseReleased', false), to = applyCapture(q.who, p) || q.who.at.over || q.t;
  fire(to, pointer('pointercancel', p, { cancelable:false }));
  pointerEnds(q, p);
};
const PAN = { auto:31, manipulation:31, none:0, 'pan-x':3, 'pan-left':1, 'pan-right':2, 'pan-y':12, 'pan-up':4, 'pan-down':8, 'pinch-zoom':16 };
// Which ways the page lets a finger scroll from an element: bits for left,
// right, up and down, and 16 for a pinch.
const touchWays = t => {
  let ways = 31, openX = true, openY = true;
  for (const n of chain(t)) {
    const css = getComputedStyle(n), display = css.display;
    if (display === 'contents' || display === 'inline' && $.ns(n) === 0 && !/^(img|video|canvas|iframe|object|embed|input|audio)$/.test($.name(n)) || /^table-(row|column)/.test(display)) continue;
    let own = 0;
    for (const w of css.touchAction.split(' ')) own |= PAN[w] ?? 0;
    if ($.name(n) === 'input' && $.ns(n) === 0 && n.type === 'range' && !$.disabled(n)) own &= sliderAxis(n).vertical ? 19 : 28;
    // What scrolls along an axis settles that axis for what is in it.
    ways &= own | (openX ? 0 : 3) | (openY ? 0 : 12);
    if (n === document.body && !ownScroll(n)) continue;
    if (/auto|scroll/.test($.style(n,'overflow-x'))) openX = false;
    if (/auto|scroll/.test($.style(n,'overflow-y'))) openY = false;
  }
  return ways;
};
// A drag that is clearly along one axis stays on it until it has gone this
// far along the other one.
const RAIL = 28;
const railFor = (dx, dy) => {
  const x = Math.abs(dx), y = Math.abs(dy);
  if (Math.min(x, y) > RAIL || Math.max(x, y) <= Math.min(x, y) * 1.25) return null;
  return { x:x > y, along:0, across:0 };
};
const onRail = (g, dx, dy) => {
  const r = g.rail;
  if (!r) return [dx, dy];
  r.along += r.x ? dx : dy;
  r.across += r.x ? dy : dx;
  if (Math.abs(r.across) > RAIL) g.rail = null;
  else if (Math.abs(r.along) > RAIL) r.along = r.across = 0;
  return r.x ? [dx, 0] : [0, dy];
};
// What scrolls doesn't want that: gives back what the rail held.
const offRail = (g, dx, dy) => {
  const [x, y] = wholeSteps(g, ...g.rail.held);
  g.rail = null;
  return [dx + x, dy + y];
};
// Scrolls to whole pixels of the screen, and keeps the rest for later.
const wholeSteps = (g, dx, dy) => {
  const k = G.devicePixelRatio || 1, x = g.farX + dx, y = g.farY + dy, whole = v => Math.round(v * k) / k;
  const out = [whole(x) - whole(g.farX), whole(y) - whole(g.farY)];
  g.farX = x; g.farY = y;
  return out;
};
let lastTap = null;
const finishPan = g => { K.touching = null; restScroll(g); };
const restScroll = g => {
  for (const n of g.scrolled) $.snapHold(n, false);
  if (g.vvScrolled) fireSimple(G.visualViewport, 'scrollend');
  for (const n of g.scrolled) {
    const root = n === document, metrics = root ? null : $.metrics(n);
    K.scroll(n,root ? G.scrollX : metrics[7],root ? G.scrollY : metrics[6]);
    if (!scrollPending.has(n)) setTimeout(() => { K.tellSnaps(); fireSimple(n,'scrollend',root); }, g.vvScrolled ? 1 : 0);
  }
};
K.touch = p => {
  const pts = p.touchPoints || [];
  if (!K.touching && p.type === 'touchStart' && pts.length)
    K.touching = {points:new Map(),scrolled:new Set(),multi:false,pinchDist:0,pinching:false,vvScrolled:false,rail:null,farX:0,farY:0,barred:false};
  const g = K.touching;
  if (!g) return;
  if (p.type === 'touchStart') {
    for (let i=0;i<pts.length;i++) {
      const pt = pts[i], id = pt.id ?? i;
      if (g.points.has(id)) continue;
      const t = fingerUnder(pt);
      if (g.points.size) g.multi = true;
      const who = newPointer(nextPointer++,'touch',!g.multi);
      // x and y are where the drag has got to, lastX and lastY where the pointer is.
      const q = {t,who,x:pt.x,y:pt.y,lastX:pt.x,lastY:pt.y,startX:pt.x,startY:pt.y,moved:false,far:false,canceled:false,quiet:false,
        modifiers:p.modifiers || 0,ways:touchWays(t),contact:contact(id,t,pt),primary:!g.multi};
      g.points.set(id,q);
      pointers.set(who.id,who);
      const at = touchPlace(q,pt,'mousePressed',true);
      pointerCrosses(who,t,at);
      // A finger is captured by what it touches first.
      who.down = true; who.next = $.connected(t) ? t : null; K.pointing = true;
      if (!fire(t,pointer('pointerdown',at))) q.quiet = true;
      if (q.primary) lightDown(who.next || t,pt);
      q.allowed = touchEvent(g,'touchstart',t,[q.contact]);
      const slider = q.primary && q.allowed && $.kind(t) === 1 && $.closest(t,'input');
      if (slider && slider.type === 'range' && !$.disabled(slider)) q.slider = slider;
    }
    if (g.points.size === 2) {
      const [a, b] = [...g.points.values()];
      g.pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
    }
  } else if (p.type === 'touchMove') {
    const changed = [], targets = new Set();
    const beforeX = visual.x, beforeY = visual.y;
    let dx = 0, dy = 0, single;
    for (let i=0;i<pts.length;i++) {
      const pt = pts[i], id = pt.id ?? i, q = g.points.get(id);
      if (!q || (q.lastX === pt.x && q.lastY === pt.y)) continue;
      const by = { movementX:Math.floor(pt.x) - Math.floor(q.lastX), movementY:Math.floor(pt.y) - Math.floor(q.lastY) };
      q.lastX = pt.x; q.lastY = pt.y;
      if (!q.canceled && p.away && id in p.away) {
        const at = touchPlace(q,pt,'mouseMoved',true);
        applyCapture(q.who,at);
        pointerCrosses(q.who,p.away[id] ? K.frameElement(p.away[id]) : null,at);
      } else if (!q.canceled) {
        const at = touchPlace(q,pt,'mouseMoved',true), to = applyCapture(q.who,at) || fingerUnder(pt);
        pointerCrosses(q.who,to,at);
        fire(to,pointer('pointermove',at,by));
      }
      if (Math.hypot(pt.x - q.startX,pt.y - q.startY) > 15) q.far = true;
      dx = q.x-pt.x; dy = q.y-pt.y;
      // Subtract the drag threshold once, only for a single-finger pan.
      if (!g.multi && !q.moved && q.ways & 15) {
        const distance = Math.sqrt(dx*dx+dy*dy);
        if (distance <= 15) continue;
        // The way it starts decides whether the page lets it scroll at all.
        const way = Math.abs(dx) > Math.abs(dy) ? dx > 0 ? 2 : 1 : dy > 0 ? 8 : 4;
        g.barred = !(q.ways & way);
        const kept = 1-15/distance;
        g.rail = railFor(dx,dy);
        if (g.rail) g.rail.held = g.rail.x ? [0, q.ways & 12 ? dy*kept : 0] : [q.ways & 3 ? dx*kept : 0, 0];
        [dx,dy] = onRail(g,dx,dy);
        dx *= kept;
        dy *= kept;
      } else if (!g.multi) [dx,dy] = onRail(g,dx,dy);
      if (g.barred || !(q.ways & 3)) dx = 0;
      if (g.barred || !(q.ways & 12)) dy = 0;
      q.moved = true; q.x = pt.x; q.y = pt.y;
      q.contact = contact(id,q.t,pt);
      targets.add(q.t);
      changed.push(q.contact);
      if (!g.multi) single = q;
    }
    let allAllowed = true;
    for (const t of targets) if (!touchEvent(g,'touchmove',t,changed)) { allAllowed = false; K.inputNow?.(K.now()); if (single) single.allowed = false; }
    if (g.points.size === 2 && allAllowed && !p.noPinch) {
      const [a, b] = [...g.points.values()], pinches = !!(a.ways & b.ways & 16);
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinches && a.allowed && b.allowed && [a,b].every(q => Math.hypot(q.x - q.startX,q.y - q.startY) > 15)) { cancelPointer(a); cancelPointer(b); }
      if (pinches && g.pinchDist >= 0 && dist > 0 && a.allowed && b.allowed) {
        let base = g.pinchDist;
        if (!g.pinching) {
          const diff = dist - base;
          if (Math.abs(diff) <= 30) base = 0;
          else { g.pinching = true; base += diff > 0 ? 30 : -30; cancelPointer(a); cancelPointer(b); }
        }
        if (base > 0 && Math.abs(dist - base) >= 1) {
          const factor = dist / base;
          g.pinchDist = dist;
          const scale = Math.max(1, Math.min(4, visual.scale * factor));
          const [width, height] = vp();
          // Contacts are in layout coordinates. Apply the zoom around
          // their midpoint relative to the visible corner exactly once.
          const mx = (a.x + b.x) / 2 - visual.x, my = (a.y + b.y) / 2 - visual.y;
          const shift = 1 - visual.scale / scale;
          const clamp = (offset, anchor, size) => Math.max(0, Math.min(size - size / scale, offset + Math.round(anchor * shift)));
          const left = clamp(visual.x, mx, width), top = clamp(visual.y, my, height);
          const resized = scale !== visual.scale, moved = left !== visual.x || top !== visual.y;
          visual.scale = scale;
          K.zoomScale = scale; visual.x = left; visual.y = top;
          if (resized) fireSimple(G.visualViewport, 'resize');
          if (moved) { g.vvScrolled = true; fireSimple(G.visualViewport, 'scroll'); }
        }
      }
    }
    if (single?.slider && single.allowed && $.connected(single.slider)) {
      if (!working && g.barred) working = { slider:single.slider, was:single.slider.value };
      if (working?.slider === single.slider) slide(single);
    }
    if (single?.allowed && (dx || dy)) {
      cancelPointer(single);
      [dx,dy] = wholeSteps(g,dx,dy);
      if (dx || dy) scrollFrom(single.t,dx,dy,g);
    }
    // The next CDP contact is relative to the new visible corner. Keep
    // the drag delta independent of the pan that this move just caused.
    if (visual.x !== beforeX || visual.y !== beforeY) for (const q of g.points.values()) {
      const x = visual.x - beforeX, y = visual.y - beforeY;
      q.x += x; q.lastX += x; q.startX += x;
      q.y += y; q.lastY += y; q.startY += y;
    }
  } else if (p.type === 'touchCancel') {
    const changed = [], targets = new Set();
    for (const q of g.points.values()) {
      cancelPointer(q);
      targets.add(q.t);
      changed.push(q.contact);
    }
    g.points.clear();
    letGo();
    for (const t of targets) touchEvent(g,'touchcancel',t,changed);
    finishPan(g);
  } else if (p.type === 'touchEnd') {
    // The fingers that it names go up at once. Without any all of them do, one by one.
    const named = [...new Set(pts.map((pt,i) => pt.id ?? i))].filter(id => g.points.has(id));
    for (const ids of pts.length ? [named] : Array.from(g.points.keys(),id => [id])) {
      const up = ids.map(id => g.points.get(id)).filter(Boolean);
      for (const id of ids) g.points.delete(id);
      let shut = false;
      for (const [i, q] of up.entries()) {
        const at = touchPlace(q,{x:q.lastX,y:q.lastY},'mouseReleased',false);
        let to = null;
        if (!q.canceled && p.away && ids[i] in p.away) pointerEnds(q,at);
        else if (!q.canceled) {
          to = applyCapture(q.who,at) || fingerUnder(at);
          pointerCrosses(q.who,to,at);
          fire(to,pointer('pointerup',at));
          pointerEnds(q,at);
        }
        if (q.slider && working?.slider === q.slider) letGo();
        // One that this closed keeps the click from what is behind it.
        if (q.primary) shut = lightUp(to || q.t,q);
      }
      let ok = true;
      for (const t of new Set(up.map(q => q.t))) if (!touchEvent(g,'touchend',t,up.map(q => q.contact))) ok = false;
      const [q] = up;
      if (q && ok && !shut && q.allowed && !g.multi && !q.far) {
        const now = K.now(), again = lastTap && now - lastTap.at <= 300 && Math.hypot(q.startX - lastTap.x,q.startY - lastTap.y) <= 100;
        const n = again ? lastTap.count % 3 + 1 : 1;
        lastTap = { at:now, x:q.startX, y:q.startY, count:n };
        const tap = () => ({ x:q.lastX, y:q.lastY, clickCount:n, touched:true, quiet:q.quiet, who:q.who, modifiers:q.modifiers });
        K.mouse({...tap(),type:'mouseMoved',button:'none',buttons:0});
        K.mouse({...tap(),type:'mousePressed',button:'left',buttons:1});
        K.mouse({...tap(),type:'mouseReleased',button:'left',buttons:0});
      }
    }
    if (!g.points.size) finishPan(g);
  }
};
// A finger that no element holds goes from frame to frame. The host asks
// which do, and tells the other frames: `key` is the frame inside this one
// that it is over, `type` move, up or leave.
K.touchState = () => [...K.touching?.points || []].map(([id, q]) => ({ id, who:{ id:q.who.id, kind:q.who.kind, primary:q.who.primary }, free:!q.canceled && !q.who.next }));
K.roam = ({ who:{ id, kind, primary }, key, x, y, type, by }) => {
  let who = pointers.get(id);
  if (!who) {
    if (type === 'leave') return;
    pointers.set(id, who = newPointer(id, kind, primary));
    nextPointer = Math.max(nextPointer, id + 1);
  }
  const q = { who, modifiers:0 }, at = touchPlace(q, { x, y }, type === 'move' ? 'mouseMoved' : 'mouseReleased', type === 'move');
  who.down = type === 'move';
  if (type === 'leave') { pointerEnds(q, at); return; }
  if (key) { pointerCrosses(who, K.frameElement(key), at); return; }
  const to = applyCapture(who, at) || fingerUnder(at);
  pointerCrosses(who, to, at);
  fire(to, pointer(type === 'up' ? 'pointerup' : 'pointermove', at, type === 'up' ? null : { movementX:by[0], movementY:by[1] }));
  if (type === 'up') pointerEnds(q, at);
};
// Choosing nothing, or the same files again, is the same as closing the picker.
K.setFiles = (n, files) => {
  const had = n[FILES] || [];
  if (!files || had.length === files.length && had.every((f, i) => f[FILE_META].from === files[i].from)) { fireSimple(n, 'cancel', true); return; }
  hide(n, FILES, files.map(f => { const file = makeFile(f.bytes, f.name, f.type || '', Date.now(), f.path); file[FILE_META].from = f.from; return file; }));
  toggleInput(n);
};
// A desktop pinch is cancellable at the anchor. Deliver one wheel
// update and finish the gesture synchronously, without a momentum phase.
K.viewportZoom = ({x=0, y=0, factor, absolute, touch, read}) => {
  if (read) return visual;
  if (touch) {
    // Match the desktop touch path. The page handles two contacts,
    // without automatically turning their motion into desktop zoom.
    if (K.touching) return visual;
    const points = dist => [-1,1].map((sign,id) => ({id,x:visual.x+x,y:visual.y+y+sign*dist}));
    const start = 40 / Math.max(1,factor);
    K.touch({type:'touchStart',touchPoints:points(start)});
    K.touch({type:'touchMove',touchPoints:points(start*factor),noPinch:true});
    K.touch({type:'touchEnd',touchPoints:[]});
    return visual;
  }
  const scale = Math.max(1, Math.min(4, absolute ?? visual.scale * factor));
  const [width,height] = vp();
  if (factor !== undefined) {
    const at = { x:visual.x+x, y:visual.y+y, modifiers:2 };
    const t = K.hitTest(at.x,at.y) || document.documentElement;
    if (!fire(t,new WheelEvent('wheel',mouseInit(at,{deltaY:-100*Math.log(factor)})))) return visual;
  }
  const shift = 1 - visual.scale / scale;
  const clamp = (offset, anchor, size) => Math.max(0, Math.min(
    size - size/scale, offset + Math.round(anchor * shift)));
  const left = clamp(visual.x,x,width), top = clamp(visual.y,y,height);
  const resized = scale !== visual.scale, moved = left !== visual.x || top !== visual.y;
  visual.scale = scale;
  K.zoomScale = scale;
  visual.x = left;
  visual.y = top;
  if (resized) fireSimple(G.visualViewport,'resize');
  if (moved) fireSimple(G.visualViewport,'scroll');
  return visual;
};
K.resized = () => { fireSimple(G, 'resize'); K.frame(); K.imagesFitSoon(); };
