// -------------------------------------------------------------- frames
// A frame's document lives in this process while it is of the same origin as
// this one, and has the frame's place here; others are in processes of their
// own.
const FRAME = $.symbol('frame');
// The keeper of the document in a frame of this process. A page that replaces
// the methods of Map gets the records, so what is in here must be unseen.
const INNER = $.symbol('inner keeper');
const frames = new Map(); // key -> {el, place, win, [INNER], remote, loading, size}
let frameSeq = 0;
K.frameCount = () => K.left ? 0 : frames.size;
// Window indices follow browsing context creation order, including
// when a new element is inserted before an existing sibling.
K.frameElements = () => K.left ? [] : Array.from(frames.values(), f => f.el);
K.frameElement = key => { const f = frames.get(key); return f ? f.el : null; };
K.frameKey = n => (n && n[FRAME] && frames.has(n[FRAME]) && frames.get(n[FRAME]).el === n ? n[FRAME] : 0);
const frameOf = n => frames.get(K.frameKey(n)) || null;
// An iframe adopted by another local document keeps its original
// prototype. Its browsing context belongs to the new document's frame map.
const FRAME_VIEW = $.symbol('frame view');
const FRAMES_GONE = $.symbol('frames gone');
const frameView = (n, win) => {
  const f = frameOf(n);
  if (!f || K.left) return null;
  if (!f.place || f.remote) return win ? windowFor(`frame:${K.frameKey(n)}`, n.src) : null;
  fillFrame(f);
  if (f[INNER] && !sameDomain(f[INNER])) return win ? windowFor(`frame:${K.frameKey(n)}`, n.src) : null;
  return win ? f.win : f[INNER] ? f[INNER].document : null;
};
hide(Document.prototype, FRAME_VIEW, frameView);
const frameAccess = (n, win) => {
  const view = docOf(n)[FRAME_VIEW];
  return view ? view(n, win) : null;
};
K.frameWindow = n => frameAccess(n, true);
K.frameDocument = n => frameAccess(n, false);
// What the document in a frame may know of the origins around it. The host has
// the same rule for the documents that it loads.
const elementPolicy = n => ($.name(n) === 'iframe' ? referrerPolicy($.attr(n, 'referrerpolicy')) : '');
const ancestorsIn = (n, own) => {
  const policy = elementPolicy(n), outer = K.originHere();
  let hidden = policy === 'no-referrer' || (policy === 'same-origin' && own !== outer);
  const rest = (K.ancestors || []).map(o => ((hidden &&= o === outer) ? 'null' : o));
  return [policy === 'no-referrer' || (policy === 'same-origin' && own !== outer) ? 'null' : outer, ...rest];
};
// Makes the empty document that a frame has until it loads another.
const fillFrame = f => {
  if (!f || !f.place || f[INNER] || f.remote) return;
  f[INNER] = $.realm(f.place, f.size);
  const srcAttr = $.attr(f.el, 'src');
  const initialPending = srcAttr !== null && srcAttr.trim() !== '' && !/^about:blank(?:[?#]|$)/i.test(srcAttr.trim());
  f[INNER].start(f.blank || 'about:blank', '', { tabHistory:K.tabHistory, frame: { name: frameName(f.el), ancestors: ancestorsIn(f.el, K.originHere()) }, ...f.initial, initialPending });
  f[INNER].boot();
  f[INNER].readyState = 'complete';
  if (K.starts) $.startWith(f.place, K.starts);
};
// The window in a frame can take another name than its element gives it.
// An id alone, which `name` tells too, still leads to the element.
K.namesFrame = (n, name) => $.attr(n, 'name') === name || (name !== '' && $.attr(n, 'id') !== name && frameOf(n)?.[INNER]?.windowName?.() === name);
const frameName = n => $.attr(n, 'name') || $.attr(n, 'id') || '';
// What documents in the frames ask.
K.elementAt = place => { for (const f of frames.values()) if (f.place === place) return f.el; return null; };
K.window = () => G;
K.hasFrames = () => frames.size > 0;
K.homeOf = d => {
  if (K.left) return null;
  if (K.document === d) return K;
  for (const f of frames.values()) { const k = f[INNER]?.homeOf(d); if (k) return k; }
  return null;
};
// The same for a document anywhere in this process's pages.
K.keeperOf = d => { let k = K; while (k.frameParent?.homeOf) k = k.frameParent; return k.homeOf(d); };
K.childFrames = () => [...frames.values()].map(f => f[INNER]).filter(Boolean);
K.checkChildMedia = () => { for (const f of frames.values()) f[INNER]?.checkMedia?.(); };
K.top = () => (K.remoteParent ? embedder.top() : K.frameParent ? K.frameParent.top() : K.inFrame ? windowFor('top', '') : G);
// Child windows below a remote frame, in browsing context creation order.
// Only the host can commit a document to a reserved same-origin place.
const outerPlaces = new Map(), nestedWindows = new Map();
const remoteParentId = id => K.inFrame && !embedder && (id === 'parent' || (id === 'top' && K.frameParentIsTop));
K.outerParent = id => {
  const number = Number(id.slice(7));
  for (const [parent, children] of nestedWindows) if (children.has(number)) return windowNamed(parent);
  return null;
};
K.remoteLength = id => remoteParentId(id) ? K.ask('parentFrameIndex', {}) : nestedWindows.get(id)?.size || 0;
K.remoteIndex = (id, index) => {
  if (remoteParentId(id)) {
    const name = K.ask('parentFrameIndex', {index});
    return name === 'self' ? G : name ? windowFor(name, '') : undefined;
  }
  const children = nestedWindows.get(id);
  if (!children || index >= children.size) return undefined;
  const entry = Array.from(children.values())[index];
  return entry[INNER] && sameDomain(entry[INNER]) ? entry.win : windowFor(entry.id, '');
};
// A grandchild sees the same parent window as the outer document. Send
// the message from the calling realm so the parent can reply to its source.
K.nestedSender = (id, caller) => {
  const children = nestedWindows.get(id);
  if (children) for (const entry of children.values()) {
    if (entry.win === caller && entry[INNER] && !entry[INNER].left) return entry[INNER];
  }
};
K.messageParent = payload => $.post('window', JSON.stringify({to:'parent', type:'message', ...payload}));
const outerWindow = ({action,key,number}) => {
  const id = 'frame:' + key;
  let children = nestedWindows.get(id);
  if (action === 'reserve') {
    if (!frames.has(key) || K.left) return 0;
    if (!children) nestedWindows.set(id, children = new Map());
    const [place, win] = $.place(true);
    const entry = { place, win, id:'nested:' + number, [INNER]:null };
    windowFor(entry.id, '', win);
    outerPlaces.set(place, entry);
    children.set(number, entry);
    return place;
  }
  const entry = children?.get(number);
  if (!entry) return;
  const remove = action === 'remove';
  entry[INNER]?.leave(true);
  $.realmGone(entry.place, remove);
  if (remove) {
    outerPlaces.delete(entry.place);
    children.delete(number);
    if (!children.size) nestedWindows.delete(id);
    K.gone.add(entry.id);
    windows.delete(entry.id);
  } else {
    entry[INNER] = null;
    $.wipe(entry.win);
    windowFor(entry.id, '', entry.win);
  }
};
K.frameRealm = (place, hooks) => {
  const nested = outerPlaces.get(place);
  if (nested) {
    nested[INNER] = hooks;
    windows.delete(nested.id);
    return;
  }
  for (const f of frames.values()) if (f.place === place) {
    if (!focusOwner.current && f[INNER]?.leftFocused) focusOwner.current = hooks;
    if (f.remote) windows.delete('frame:' + K.frameKey(f.el));
    f.initial = null;
    f[INNER] = hooks;
    f.remote = false;
  }
};
// A same-process frame tree has one focused window. Its ancestors report
// focus too, with each document exposing its own immediate child as the
// active element. Focusing a child window does not give its frame :focus.
let focusOwner = K.focusOwner = { current: K };
K.focusedFrame = () => {
  for (let child = focusOwner.current || focusOwner.entering; child && child !== K; child = child.frameParent) {
    if (child.frameParent === K) return child.remoteKey ? K.frameElement(child.remoteKey) : K.elementAt(child.framePlace);
  }
  return null;
};
K.hasWindowFocus = () => !K.left && !K.tabBlurred && (focusOwner.current === K || focusOwner.leaving === K || !!K.focusedFrame());
// Losing the tab focus leaves the active control in place. Its events
// surround those on the window, while visibility changes independently.
const tabFocus = blurred => {
  K.tabBlurred = blurred;
  if (focusOwner.current !== K) return;
  if (!blurred) fire(G, new FocusEvent('focus', { view: G, composed: true }));
  const active = $.focus();
  if (active) {
    fire(active, new FocusEvent(blurred ? 'blur' : 'focus', { view: G, composed:true }));
    if ($.focus() === active)
      fire(active, new FocusEvent(blurred ? 'focusout' : 'focusin', { view: G, bubbles:true, composed:true }));
  }
  if (blurred) fire(G, new FocusEvent('blur', { view: G, composed: true }));
};
K.visibility = state => {
  const {hidden, blurred, emulation} = state;
  if (K.left || (K.hidden === hidden && K.tabBlurred === blurred)) return;
  if (blurred && !emulation && !K.tabBlurred) tabFocus(true);
  if (hidden !== K.hidden) {
    K.hidden = hidden;
    K.visibilityEntry(K.now());
    fireSimple(document, 'visibilitychange', true);
    if (!hidden) K.screenTurned();
  }
  if (K.tabBlurred !== blurred) tabFocus(blurred);
  // Synchronous about:blank children may have no host frame yet.
  for (const f of frames.values()) f[INNER]?.visibility(state);
};
K.focusFrame = n => {
  const f = frameOf(n);
  fillFrame(f);
  f?.[INNER]?.focusWindow();
};
K.blurWindow = next => {
  const active = $.focus();
  if (active && frameOf(active)?.[INNER] !== next) {
    // The control blurs before its window loses focus.
    focusOwner.leaving = K;
    K.focus(null);
    focusOwner.leaving = null;
  }
  if (!K.tabBlurred && !K.left && !focusOwner.current) {
    focusOwner.entering = next;
    fire(G, new FocusEvent('blur', { view: G, composed: true }));
    focusOwner.entering = null;
  }
};
K.focusWindow = () => {
  if (K.left || focusOwner.current === K) return;
  const old = focusOwner.current;
  focusOwner.current = null;
  old?.blurWindow(K);
  // A blur handler may remove the frame or focus another document.
  if (K.left || focusOwner.current) return;
  focusOwner.current = K;
  $.post('focus', '{}');
  if (!K.tabBlurred) fire(G, new FocusEvent('focus', { view: G, composed: true }));
};
K.frameRemote = key => {
  const f = frames.get(key);
  if (!f || !f.place || f.remote) return;
  if (f[INNER]) f[INNER].leave();
  f.remote = true; f[INNER] = null;
  $.realmGone(f.place);
  $.wipe(f.win);
  f.win = windowFor(`frame:${key}`, f.el.src, f.win);
};
K.askFrames = wants => { for (const f of [...frames.values()]) if (f[INNER] && !f[INNER].left) wants = f[INNER].askBeforeUnload() || wants; return wants; };
// Tells this document and those in its frames that they go away. They stay after
// all with `dropped`, when yet another navigation came in between.
K.tellLeave = (dropped = false) => {
  const told = K.toldLeave;
  if (dropped) {
    if (told) { K.toldLeave = null; K.hidden = told.hidden; for (const arrive of told.late) queueTask(arrive, 'postMessage'); }
  } else if (!K.left && !told) {
    K.toldLeave = { hidden: K.hidden, late: [] };
    const was = K.leaving;
    K.leaving = true;
    if (hasWinListener('pagehide')) fireDocument(new PageTransitionEvent('pagehide', { bubbles:true, cancelable:true }));
    if (!K.hidden) { K.hidden = true; K.visibilityEntry(K.now()); fireSimple(document, 'visibilitychange', true); }
    if (hasWinListener('unload')) fireDocument(new Event('unload'));
    K.leaving = was;
  }
  // This one comes before those in its frames, which can reach it.
  for (const f of [...frames.values()]) if (f[INNER] && !f[INNER].left) f[INNER].tellLeave(dropped);
};
// This document goes away.
K.leave = (destroy = false) => {
  if (K.left || K.leaving) return;
  K.leaving = true;
  // From here on nobody tells it what observers want: see own_window in ks_web.goose.
  if (K.domWatch) { watches.doms.delete(K.domWatch); K.domWatch[4] = true; }
  K.cancelTraversals?.();
  K.dropURL(false);
  if (ownedURLs) for (const url of ownedURLs) { blobs.delete(url); treeState.sources.delete(url); }
  cancelRefresh();
  // The host discards child frames with their parent. Their elements
  // can still be connected to the old document, so framesGone won't run.
  for (const f of frames.values()) {
    if (f[INNER]) f[INNER].leave(destroy);
    if (f.place) $.realmGone(f.place, true);
  }
  if (!destroy) K.tellLeave();
  if (PIP.el) leavePip();
  // Only the nodes still in the outgoing tree lose their listeners.
  clearDocumentListeners(document);
  // Release the outgoing document's observers without removing a parent
  // window's registrations on nodes adopted from this frame.
  for (const observer of ownObservers) stopObserving(observer);
  K.cancelScrolls();
  K.dropCasts();
  K.left = true;
  if (focusOwner.current === K) {
    K.leftFocused = true;
    focusOwner.current = null;
    $.focus(null);
  }
};
const frameSize = (n, previous) => {
  const size = $.metrics(n, 0);
  // Losing the embedding box suspends child layout. The window keeps
  // its last viewport until the embedding box is laid out again.
  if (size) return size[3] && previous ? [previous[0], previous[1], previous[2], true] : size;
  // Approximate layout has no full box tree.
  if (!$.rects(n).length) return [0, 0, 1, true];
  const m = $.metrics(n), pad = s => parseFloat($.style(n, 'padding-' + s)) || 0;
  return [m[0] - pad('left') - pad('right'), m[1] - pad('top') - pad('bottom'), 1, false];
};
// The margins that the attributes of a frame ask of the page in it, -1 for none.
const wholeAttr = (n, name) => { const m = /^[ \t\n\f\r]*\+?(\d+)/.exec($.attr(n, name) ?? ''); return m ? +m[1] : -1; };
const frameMargins = n => [wholeAttr(n, 'marginwidth'), wholeAttr(n, 'marginheight')];
const ownSandbox = n => {
  if ($.name(n) !== 'iframe') return null;
  const text = $.attr(n, 'sandbox');
  if (text === null) return null;
  const words = lc(text).split(/[ \t\n\f\r]+/).filter(w => w.startsWith('allow-'));
  // Like CSP sandbox, this also grants navigation with activation.
  if (words.includes('allow-top-navigation')) words.push('allow-top-navigation-by-user-activation');
  return words;
};
const sandboxed = n => { const own = ownSandbox(n); return own && K.sandbox ? own.filter(w => K.sandbox.includes(w)) : own || K.sandbox; };
K.sandboxChanged = n => { const key = K.frameKey(n); if (key) $.post('frameSandbox', JSON.stringify({ key, sandbox: ownSandbox(n) })); };
K.cspChanged = n => { const key = K.frameKey(n); if (key) $.post('frameCSP', JSON.stringify({ key, csp: $.attr(n, 'csp') })); };
K.allowChanged = n => { const key = K.frameKey(n); if (key) $.post('frameAllow', JSON.stringify({ key, allow: $.attr(n, 'allow'), allowfullscreen: $.attr(n, 'allowfullscreen') !== null })); };
K.findFrameWindow = id => {
  if (!id) return null;
  let root = K;
  while (root.frameParent) root = root.frameParent;
  const walk = k => {
    if (!k || k.left) return null;
    if (k.frameId === id) return k.window();
    for (const el of k.frameElements()) {
      const f = k.frameWindow(el);
      const inner = f && k.frameInner?.(el);
      const hit = inner && walk(inner);
      if (hit) return hit;
    }
    return null;
  };
  return walk(root);
};
K.frameInner = el => frameOf(el)?.[INNER] || null;
let frameIndexCount = 0;
const syncFrameIndices = () => {
  const n = frames.size;
  for (let i = frameIndexCount; i < n; i++) {
    Object.defineProperty(G, String(i), {
      get() { checkGlobal(this); const f = K.frameElements()[i]; return f ? K.frameWindow(f) : undefined; },
      enumerable: true, configurable: true,
    });
  }
  for (let i = n; i < frameIndexCount; i++) delete G[String(i)];
  frameIndexCount = n;
};
const loadFrame = (n, url, html, o, quiet) => {
  // A targeted link or form submission supersedes any deferred src.
  // A deferred load keeps the referrer policy of when it was asked for.
  const deferred = lazyFrames.get(n), policy = !o && deferred ? deferred.policy : elementPolicy(n);
  if (lazyFrames.delete(n)) lazyWatch.unobserve(n);
  let key = K.frameKey(n), first = !key;
  if (first) {
    key = hide(n, FRAME, ++frameSeq);
    // The initial document is materialized lazily, but its policy is
    // fixed at insertion. Attribute edits apply on the next navigation.
    const initial = { sandbox: sandboxed(n), allow: $.attr(n, 'allow') };
    frames.set(key, { el: n, initial, place: 0, win: null, [INNER]: null, remote: false, loading: false, size: null });
    syncFrameIndices();
  }
  const f = frames.get(key), size = frameSize(n, f.size), [width, height, zoom, hidden] = size;
  if (!f.place) {
    const flags = sandboxed(n);
    if (!flags || flags.includes('allow-same-origin')) {
      // Removing sandbox can make the next document local. The current
      // opaque document stays remote until the host commits its successor.
      f.remote = !first;
      [f.place, f.win] = $.place(true, n);
      K.realms = K.docs = true;
    }
  }
  const byScript = o?.byScript;
  if (!o && f[INNER] && !f[INNER].initialBlank && !f[INNER].left) {
    const replace = url === f[INNER].url || !f[INNER].loadComplete;
    if (!f[INNER].prepareFrame(url,replace) || frameOf(n) !== f) return;
    if (replace) o = {replace:true};
  } else if (!o && f[INNER]?.initialBlank && !first) o = {replace:true};
  // The initial document invokes beforeunload itself before delegating
  // a navigation to the parent while it has no host context.
  if (o?.fromInitial || byScript) f[INNER]?.dropURL();
  else if (f[INNER] && (!f[INNER].beforeUnload() || frameOf(n) !== f)) return;
  if (f.dropForm) { const drop = f.dropForm; f.dropForm = null; drop(); }
  f.size = size;
  if (url.startsWith('blob:') && blobs.has(url.split('#')[0])) { const b = blobs.get(url.split('#')[0]); html = unutf8(b[BLOB_BYTES]); o = { ...o, mime: b.type }; }
  // Its text comes with the frame, so what the policies say about it has to.
  if (policies.length && url.startsWith('blob:') && !o?.object && !mayLoad('frame', url, n)) o = { ...o, refused: true };
  // the empty document a frame starts with is there at once
  const blank = first && !o?.object && f.place && html === null && isBlank(url);
  if (blank) f.blank = url;
  if (!blank && !f.loading && !quiet) { f.loading = true; K.pending++; }
  // What the element asks for is timed here, what the page in it goes on to isn't.
  f.timed = !byScript && !blank && html === null && /^https?:/i.test(url) ? { url, at: K.now() } : null;
  $.post('frame', JSON.stringify({ container: $.name(n), timed: !!f.timed || undefined, sandbox: ownSandbox(n), csp: $.name(n) === 'iframe' ? $.attr(n, 'csp') ?? undefined : undefined, allow: $.attr(n, 'allow'), allowfullscreen: $.attr(n, 'allowfullscreen') !== null, key, url, html, place: f.place, first, policy, ...o, elementPolicy: elementPolicy(n), name: frameName(n), width, height, zoom, hidden, margins: f.margins = frameMargins(n) }));
  if (blank && !quiet) fireSimple(n, 'load');
};
// Frames with loading=lazy, which load once they are near what is shown.
const lazyFrames = new Map();
let lazyWatch = null;
K.lazyFrame = place => lazyFrames.has(K.elementAt(place));
K.navigateInitialFrame = (place, url, options) => {
  const n = K.elementAt(place);
  if (!n) return false;
  loadFrame(n, url, null, {...options, fromInitial:true});
  return true;
};
K.stopInitialFrame = (place, rewritten = true) => {
  const f = frameOf(K.elementAt(place));
  if (!f?.loading) return false;
  $.post('frameStop', JSON.stringify({ key: K.frameKey(f.el), rewritten }));
  finishFrame(f, true);
  return true;
};
K.frameNavigating = place => {
  const n = K.elementAt(place);
  if (n && lazyFrames.delete(n)) lazyWatch.unobserve(n);
};
K.frameDue = n => {
  if (!lazyFrames.has(n) || lc($.attr(n, 'loading') || '') === 'lazy') return;
  frameNow(n);
};
const runJSFrame = (n, code, forceLoad = false) => {
  const initial = !K.frameKey(n);
  code = K.scriptURLAllowed(code, n);
  const blocked = code === null;
  if (initial) loadFrame(n, 'about:blank', null, {uncommitted:blocked}, true);
  if (blocked) return;
  const f = frameOf(n);
  if (f && f.place && !f.remote) {
    fillFrame(f);
    const fireLoad = initial || forceLoad;
    if (fireLoad) { f.loading = true; K.pending++; }
    if (!f[INNER].inlineAllowed(code)) { if (fireLoad) finishFrame(f, false); return; }
    f[INNER].runURL(code, fireLoad);
  }
};
const frameNow = n => {
  const pending = lazyFrames.get(n);
  if (!pending) return;
  if (pending.html === null && pending.url.startsWith('javascript:')) {
    lazyFrames.delete(n);
    lazyWatch?.unobserve(n);
    runJSFrame(n, pending.url, true);
    return;
  }
  loadFrame(n, pending.url, pending.html, null, true);
};
const frameLater = (n, url, html) => {
  // Resolve the source when it is assigned. A later change of the
  // document's base URL cannot change a queued navigation.
  lazyFrames.set(n, {url, html, policy: elementPolicy(n)});
  lazyWatch ??= new IntersectionObserver(l => { for (const e of l) if (e.isIntersecting && lazyFrames.has(e.target)) frameNow(e.target); }, { rootMargin: '1250px', scrollMargin: '1250px' });
  lazyWatch.observe(n);
};
// Active object content replaces the subtree in layout. An image has
// no browsing context. A document uses the ordinary frame machinery.
const OBJECT_DOCUMENT = 8192, OBJECT_IMAGE = 16384, OBJECT_ACTIVE = OBJECT_DOCUMENT | OBJECT_IMAGE;
const hiddenObjects = new Set(), pendingObjects = new WeakMap(), objectImages = new WeakMap();
let pendingObjectTasks = 0;
const objectState = (n, kind) => {
  const old = $.state(n);
  if ((old & OBJECT_ACTIVE) !== kind) $.setState(n, (old & ~OBJECT_ACTIVE) | kind);
};
const underObject = n => {
  for (let p = $.parent(n); p; p = $.parent(p)) {
    if ($.name(p) === 'object' && ($.state(p) & OBJECT_ACTIVE)) return true;
  }
  return false;
};
const clearObject = n => {
  const f = frameOf(n);
  if (f) discardFrame(f, true);
  if (objectImages.delete(n) || f?.image !== undefined) $.showImage(n, -1);
  objectState(n, 0);
};
// Fall back to the children only while there is no replacement. An
// embedded document in that subtree must stop when it becomes inactive.
const hideFallback = n => {
  if (($.state(n) & OBJECT_ACTIVE) || !$.first(n)) return;
  for (const child of $.query(n, 'object,iframe,frame,embed', true)) {
    if ($.name(child) === 'object') {
      hiddenObjects.delete(child);
      pendingObjects.delete(child);
      clearObject(child);
    } else {
      const f = frameOf(child);
      if (f) discardFrame(f);
    }
  }
};
const objectFallback = (n, error) => {
  const active = $.state(n) & OBJECT_ACTIVE;
  clearObject(n);
  if (active) {
    for (const child of $.query(n, 'object,iframe,frame,embed', true)) if ($.name(child) !== 'embed' || K.isEmbedFrame(child)) K.frameChanged(child); else K.image(child);
  }
  if (error) fireSimple(n, 'error');
};
const objectImage = (n, url) => {
  clearObject(n);
  objectState(n, OBJECT_IMAGE);
  const job = {};
  objectImages.set(n, job);
  K.pending++;
  K.cssPending++;
  loadImage(url, r => {
    try {
      if (objectImages.get(n) !== job || !$.connected(n)) return;
      if (!r.error && r.status < 400 && !r.image && /^(text\/|application\/(xml|xhtml\+xml|json)$|image\/svg\+xml$)/.test(r.mime)) {
        // The image hint disagreed with the server. Navigate using the
        // document loader, which checks the response's frame policies.
        clearObject(n);
        objectState(n, OBJECT_DOCUMENT);
        loadFrame(n, url, null, {object:true});
        return;
      }
      if (!r.image || r.error || r.status >= 400) { objectFallback(n, true); return; }
      $.natural(n, r.image[1], r.image[2]);
      $.showImage(n, r.image[0], undefined, r.opaque);
      fireSimple(n, 'load');
    } finally { K.cssPending--; K.settle(); }
  }, undefined, n, $.name(n));
};
// Coalesce changes to type and data. A document being replaced stays
// live until the task runs, including when display changes in between.
K.objectChanged = n => {
  if ($.connected(n)) queueObject(n, $.name(n) === 'embed' ? embedResource : objectResource);
};
const queueObject = (n, callback) => {
  const last = pendingObjects.get(n);
  if (last && last.callback === callback) return;
  const request = {callback};
  pendingObjects.set(n, request);
  K.pending++;
  pendingObjectTasks++;
  setTimeout(() => {
    try {
      if (pendingObjects.get(n) !== request) return;
      pendingObjects.delete(n);
      if ($.connected(n) && docOf(n) === document) callback(n);
    } finally { pendingObjectTasks--; K.settle(); }
  }, 0);
};
K.isEmbedFrame = n => {
  const src = $.attr(n, 'src');
  if (!src) return false;
  let type = lc(($.attr(n, 'type') || '').split(';')[0].trim());
  const url = resolved(src, n);
  if (!type && url?.startsWith('data:')) type = lc(url.slice(5).split(/[,;]/, 1)[0].trim()) || 'text/plain';
  if (type) return /^(?:text\/|audio\/|video\/|image\/svg\+xml$|application\/(?:xml|xhtml\+xml|json)$)/.test(type);
  return url !== null && !/\.(?:png|apng|jpe?g|jfif|gif|webp|bmp|ico|avif)$/i.test(new URL(url).pathname);
};
const embedResource = (n, rendered = false) => {
  if (underObject(n) || $.closest(n, 'audio,video')) return;
  const src = $.attr(n, 'src');
  if (!src || !K.isEmbedFrame(n)) {
    const f = frameOf(n);
    if (!src) emptyPlugin(n); else K.image(n, true);
    if (f) discardFrame(f, true);
    return;
  }
  let u;
  try { u = new URL(resolved(src, n)); } catch { return; }
  if (!/^(?:https?|about|blob|data):$/.test(u.protocol) || (u.protocol === 'about:' && u.pathname !== 'blank') || !allowed(n, 'object', u.href)) return;
  // It loads once it is rendered.
  if (!rendered && !frameOf(n) && !$.rects(n).length) { hiddenObjects.add(n); return; }
  loadFrame(n, u.href, null, { object: 'embed' });
};
const objectResource = (n, rendered = false) => {
  K.hasObjects = true;
  pendingObjects.delete(n);
  hiddenObjects.delete(n);
  if (underObject(n) || $.closest(n, 'audio,video')) return;
  const src = $.attr(n, 'data');
  if (!src) { emptyPlugin(n); objectFallback(n, false); return; }
  let u;
  try { u = new URL(resolved(src, n)); } catch {}
  const type = lc(($.attr(n, 'type') || '').split(';')[0].trim());
  const hint = type || (u?.protocol === 'data:' ? lc(u.pathname.split(/[,;]/,1)[0]) : '');
  const image = hint ? /^image\/(png|apng|jpeg|gif|webp|bmp|x-icon|avif)$/.test(hint) : /\.(png|jpe?g|gif|webp|bmp|ico|avif)$/i.test(u?.pathname);
  if (!rendered && !$.rects(n).length && (image || !frameOf(n))) { hiddenObjects.add(n); return; }
  hideFallback(n);
  if (!u || !/^(?:https?|about|blob|data):$/.test(u.protocol) || (u.protocol === 'about:' && u.pathname !== 'blank') ||
      (!image && hint && !/^(?:text\/|image\/svg\+xml$|application\/(?:xml|xhtml\+xml|json|javascript)$)/.test(hint)) ||
      !allowed(n, 'object', u.href)) {
    objectState(n, OBJECT_DOCUMENT);
    queueObject(n, el => objectFallback(el, true));
    return;
  }
  if (image) { objectImage(n, u.href); return; }
  if (objectImages.has(n)) clearObject(n);
  objectState(n, OBJECT_DOCUMENT);
  loadFrame(n, u.href, null, {object:true});
};

// A frame element became connected, or its source changed.
K.frameChanged = n => {
  if (K.left || K.leaving || !$.connected(n) || $.root(n) !== document && $.kind($.root(n)) !== 11) return;
  if ($.name(n) === 'object') { objectResource(n); return; }
  if ($.name(n) === 'embed') { embedResource(n); return; }
  if (K.hasObjects && underObject(n)) return;
  const html = $.attr(n, 'srcdoc'), src = $.attr(n, 'src');
  // Use the owning document’s query encoding, just as the src getter does.
  let url = (src && resolved(src, n)) || 'about:blank';
  if (html !== null) url = 'about:srcdoc';
  if (lc($.attr(n, 'loading') || '') === 'lazy' && K.may('scripts')) {
    if (!K.frameKey(n)) loadFrame(n, 'about:blank', null, null, true);
    frameLater(n, url, html);
    return;
  }
  const code = html === null && url.startsWith('javascript:') ? url : null;
  if (code) {
    runJSFrame(n, code, false);
    return;
  }
  loadFrame(n, url, html, null);
};
// `told` is when its page hears that it goes, which removing the frame doesn't tell.
const discardFrame = (f, told = false) => {
  const key = K.frameKey(f.el);
  if (!key) return;
  if (f.svgSize || f.natural) $.natural(f.el, null);
  if (focusOwner.current?.frameParent === K && focusOwner.current.remoteKey === key) focusOwner.current = K;
  if (lazyFrames.delete(f.el)) lazyWatch.unobserve(f.el);
  f.dropForm?.();
  f.dropForm = null;
  frames.delete(key);
  syncFrameIndices();
  // No script runs while a frame is removed, except for an update from the parser.
  if (f[INNER]) f[INNER].leave(!told && !parser.updating);
  if (f.place) $.realmGone(f.place, true);
  $.post('frameGone', JSON.stringify({ key }));
  if (f.loading) K.settle();
};
K.framesGone = (movingRoot, node) => {
  if (!movingRoot) K.motionLeft(node);
  if (!hiddenObjects.size && !frames.size) return;
  for (const n of hiddenObjects) if (!$.connected(n)) hiddenObjects.delete(n);
  for (const f of frames.values()) {
    if (docOf(f.el) === document) {
      if ($.connected(f.el)) continue;
      // moveBefore temporarily unlinks a subtree in the same document.
      // Keep the existing entry (including its window index) only for a
      // settled local iframe with an already accessible document.
      if (movingRoot && $.name(f.el) === 'iframe' && encloses(movingRoot, f.el) &&
          f[INNER] && !f[INNER].left && !f.loading && !lazyFrames.has(f.el) &&
          !sandboxed(f.el) && !f[INNER].sandbox && frameView(f.el, false)) continue;
    }
    discardFrame(f);
  }
};
hide(Document.prototype, FRAMES_GONE, K.framesGone);
K.stopFrameLoads = () => {
  let stopped = false;
  for (const f of frames.values()) if (f.loading) {
    f.loading = false;
    K.pending--;
    stopped = true;
  }
  return stopped;
};
const finishFrame = (f, stopped) => {
  const was = f.loading, told = f.timed?.end;
  f.loading = false;
  if (told) { f.timed = null; told(); }
  f.telling = true;
  try { if (!stopped) fireSimple(f.el, 'load'); } finally { f.telling = false; }
  if (was) K.settle(false, stopped);
};
K.frameTimed = (key, timed) => {
  const f = frames.get(key), asked = f?.timed;
  if (!asked) return;
  // One that may not tell of itself is timed by the load event of the frame,
  // which any page can see.
  if (!timed?.pass && f.loading) { asked.end = () => K.recordResource($.name(f.el), asked.url, asked.at, { timed: timed ? { ...timed, end: undefined } : undefined }); return; }
  f.timed = null;
  K.recordResource($.name(f.el), asked.url, asked.at, { timed: timed || undefined });
};
K.frameLoaded = (key, stopped, failed) => {
  const f = frames.get(key);
  if (!f) return;
  if (failed) { const told = f.timed?.end; f.timed = null; told?.(); objectFallback(f.el, true); return; }
  finishFrame(f, stopped);
};
// Shared realms finish the iframe element's load in the same turn,
// after the child's window load and before its pageshow.
K.localFrameLoaded = (place, child, stopped = false) => {
  const f = frameOf(K.elementAt(place));
  if (f?.[INNER] === child) finishFrame(f, stopped);
};
// What is written into a frame's document holds up the load of the one around
// it, until the frame has loaded. What the listeners of its load write doesn't.
K.frameReopened = (place, child) => {
  const f = frameOf(K.elementAt(place));
  if (f?.[INNER] === child && !f.loading && !f.telling && !K.loadedSoon) { f.loading = true; K.pending++; }
};
K.initialFrameLoaded = place => {
  const f = frameOf(K.elementAt(place));
  if (f?.loading) finishFrame(f, false);
};
K.replaceFrame = (place, url, html) => {
  const el = K.elementAt(place);
  if (el) loadFrame(el, url, html, {replace:true, byScript:true});
};
K.planFrameForm = (name, drop, script) => {
  const n = K.frameElements().find(x => K.namesFrame(x, name)), f = n && frameOf(n);
  if (!f) return;
  // A later Location write or stop() may be the first access to this
  // window. Register on the same initial document it will see.
  fillFrame(f);
  if (f[INNER] && !f[INNER].left) return f[INNER].planForm(drop, script);
  f.dropForm?.();
  f.dropForm = drop;
  return () => { if (f.dropForm === drop) f.dropForm = null; };
};
// The frame a link or form targets by name; with a URL, also loads it there.
K.frameNamed = (name, url, o, source = null, user = false, entries = null) => {
  const n = K.frameElements().find(x => K.namesFrame(x, name));
  if (n && url !== undefined) {
    // The target window owns the navigate event. A remote frame has
    // no accessible inner window in this realm.
    const inner = frameOf(n)?.[INNER];
    if (url.startsWith('javascript:')) runJSFrame(n,url,false);
    else if (inner && !inner.initialBlank && !inner.left) inner.navigateTarget(url,o,source,user,entries);
    else loadFrame(n,url,null,o);
  }
  return n || null;
};
// Each DevTools session sees just the DOM nodes pushed to its client.
// Keep the previous computed values so entering and leaving a requested
// value both produce an update, including changes due to inheritance.
const styleObservers = new Map();
const observedValues = (element, filters) => filters.map(p => COMPUTED.get(element, p.name, ''));
function observeStyles({session, selected, properties, ids}) {
  styleObservers.delete(session);
  if (!selected && !ids.length) return;
  const target = selected && $.inspectedNode(selected);
  const snapshot = target && K.inspectStyle(target, false);
  const rows = new Map();
  if (properties.length) for (const id of ids) {
    const element = $.inspectedNode(id);
    if (element) rows.set(id, {element, values:observedValues(element, properties)});
  }
  styleObservers.set(session, {selected, target, snapshot, properties, rows});
}
function styleChanges() {
  for (const [session, observer] of styleObservers) {
    const {target, properties, rows} = observer;
    let selected = 0;
    const ids = [];
    if (target) {
      const current = K.inspectStyle(target, false);
      if (current !== observer.snapshot) selected = observer.selected;
      observer.snapshot = current;
    }
    for (const [id, row] of rows) {
      const next = observedValues(row.element, properties);
      for (let i=0; i<properties.length; i++) {
        const wanted = properties[i].value;
        if (next[i] !== row.values[i] && (next[i] === wanted || row.values[i] === wanted)) {
          ids.push(id);
          break;
        }
      }
      row.values = next;
    }
    if (selected || ids.length) $.post('styleUpdate', JSON.stringify({session,selected,ids}));
  }
}
// Nothing more to run for now: tell the host of frames that changed size.
let settledVersion = -1, inspectingStyles = false, inspectedVersion = -1, inspectedView = '', watchingDom = false;
K.settled = () => {
  // Every document gets this hook after every reply. Measuring an idle
  // frame would evict the other document's style and layout.
  const version = $.renderVersion();
  if (watchingDom) {
    const muts = $.takeDomMuts();
    if (muts) $.post('domMuts', muts);
  }
  if (K.updateAX) K.updateAX(version);
  if (K.svgObject && K.loaded && K.contentType === 'image/svg+xml' && version !== settledVersion) K.sendIntrinsic();
  if (hiddenObjects.size && version !== settledVersion) {
    for (const n of hiddenObjects) if ($.rects(n).length) {
      hiddenObjects.delete(n);
      K.objectChanged(n);
    }
  }
  const vNow = inspectingStyles && styleObservers.size ? vp() : null;
  const viewKey = vNow ? `${vNow[0]},${vNow[1]},${vNow[2]},${vNow[3]},${K.zoomScale || 1}` : '';
  if (inspectingStyles && (version !== inspectedVersion || (styleObservers.size && viewKey !== inspectedView))) {
    inspectedVersion = version;
    inspectedView = viewKey;
    inspectSheets.refresh();
    if (styleObservers.size) styleChanges();
  }
  if (!live.size && !painted.size && !fireSoon.length) {
    if (version === settledVersion || (K.sheets && !frames.size)) return;
  }
  settledVersion = version;
  K.motion(true);
  if (K.loaded) K.cssImages();
  K.syncFrameSights();
  if (frames.size) K.stillFrames();
  for (const [key, f] of frames) {
    const size = frameSize(f.el, f.size), [width, height, zoom, hidden] = size;
    if (!f.size || f.untold || width !== f.size[0] || height !== f.size[1] || zoom !== f.size[2] || hidden !== f.size[3] ||
        f.margins && String(f.margins) !== String(frameMargins(f.el))) {
      f.size = size;
      f.margins = frameMargins(f.el);
      f.untold = false;
      $.post('frameSize', JSON.stringify({ key, width, height, zoom, hidden, margins: f.margins }));
    }
  }
};
const sightWanted = new Set();
K.syncFrameSights = () => {
  if (!K.frameSightFor || !sightWanted.size || K.awaitingParentSight?.()) return;
  for (const key of sightWanted) {
    const f = frames.get(key);
    if (!f) { sightWanted.delete(key); continue; }
    const s = K.frameSightFor(f.el);
    const sig = JSON.stringify(s);
    if (sig !== f.sightSig) {
      f.sightSig = sig;
      if (f[INNER]) { f[INNER].setFrameSight?.(s); f[INNER].lookAtSight?.(); }
      else $.post('frameSight', JSON.stringify({ key, ...s }));
    }
  }
};
K.hasFrames = () => frames.size > 0;
K.hasSightFrames = () => sightWanted.size > 0;
const forHost = {
  // May the frame show the URL, or the form's answer come from there?
  frameAllowed: ({ key, url, asked, object }) => !policies.length || mayLoad(object ? 'object' : 'frame', url, K.frameElement(key), { asked }),
  mayFollow: ({ id, url }) => follows.get(id)?.(url) ?? true,
  formAllowed: ({ url, asked }) => !policies.length || mayLoad('form-action', url, null, { asked }),
  pageSwap: data => K.swap(data),
  moveHistory: ({delta,...options}) => K.traverse(delta,options),
  historyChanged: update => K.historyChanged(update),
  blob: ({url,method,range}) => blobResponse(url,method,range),
  asyncDepth: $.asyncDepth,
  debugMask: $.debugMask,
  watchViolations: K.watchViolations,
  stopLoading: K.stopLoading,
  visibility: K.visibility,
  pageState() {
    const v = vp();
    return {seq:$.version(), scrollX:v[2], scrollY:v[3], href:G.location.href, title:document.title};
  },
  fontFamilies() { return registeredFonts(); },
  inspectDom,
  docUrls() { return [K.url || 'about:blank', K.baseURL ? K.baseURL() : (K.url || 'about:blank')]; },
  watchDom(enabled) { watchingDom = !!enabled; $.domInspect(watchingDom); },
  inspectCss(p) { return inspectSheets.edit(p); },
  customPreviews,
  observeStyles,
  watchStyles(enabled) {
    inspectingStyles = enabled;
    inspectSheets.watch(enabled);
    if (!enabled) styleObservers.clear();
  },
  usedRules(names) { return inspectSheets.used(names); },
  styleText(id) { return inspectSheets.text(id); },
  watchScripts(enabled) { watchingScripts = enabled; return enabled ? recentScripts : []; },
  composition: K.composition,
  externalDrag: K.externalDrag,
  heldMove(p) { return K.mouse(p,true); },
  endDrag: K.endDrag,
  viewportZoom: K.viewportZoom,
  // A controller changed what the page is to believe: K.emulated, see host/emulation.mjs.
  emulate(settings) {
    const before = K.emulated;
    K.emulated = settings;
    // A document that starts gets these two by themselves.
    if (settings.userAgent !== before.userAgent && settings.userAgent) K.userAgent = settings.userAgent;
    if (settings.touch !== before.touch && settings.touch !== undefined) K.touchPoints = settings.touch;
    for (const changed of K.emulationWatchers) changed(settings, before);
  },
  mediaChanged() { K.mediaTurned?.(); K.scheduleMediaCheck?.(); },
  clearImageCache: K.clearImageCache,
  images(print) {
    const paper = print && typeof print === 'object' ? print : undefined;
    const hidden = paper && hiddenObjects.size ? [...hiddenObjects] : undefined;
    K.cssImages(true, paper, hidden);
    if (hidden) {
      const queued = new Set(hidden.filter(n => n && $.connected(n)));
      const load = n => {
        if (!queued.delete(n) || !hiddenObjects.has(n) || !$.connected(n)) return;
        for (let p = $.parent(n); p; p = $.parent(p)) if (queued.has(p)) load(p);
        if (!hiddenObjects.has(n) || !$.connected(n)) return;
        hiddenObjects.delete(n);
        if ($.name(n) === 'embed') embedResource(n, true);
        else objectResource(n, true);
      };
      for (const n of hidden) if (n) load(n);
    }
    let pending = K.cssPending;
    if (print) {
      pending += pendingObjectTasks;
      for (const f of frames.values()) if (f.loading && ($.name(f.el) === 'object' || $.name(f.el) === 'embed')) pending++;
    }
    return pending;
  },
  frameImage({ key, data }) { const f = frames.get(key); if (!f) return; const i = $.decodeImage(atob(data), f.image === undefined ? -1 : f.image); if (i) { f.image = i[0]; $.showImage(f.el, i[0]); } },
  framesDrawn() { K.framesDrawn?.(); },
  framePoints({key,points,inverse}) {
    const n = K.frameElement(key);
    return n && $.framePoints(n, points, inverse);
  },
  frameSight(data) { K.setFrameSight?.(data); },
  watchFrameSight({ key, on }) {
    const had = sightWanted.size > 0;
    $.stir();
    if (on) sightWanted.add(key); else sightWanted.delete(key);
    if ((sightWanted.size > 0) !== had) K.syncSightDemand?.();
    if (on && K.frameSightFor && !K.awaitingParentSight?.()) {
      const f = frames.get(key);
      if (f) {
        const s = K.frameSightFor(f.el);
        f.sightSig = JSON.stringify(s);
        if (f[INNER]) { f[INNER].setFrameSight?.(s); f[INNER].lookAtSight?.(); }
        else $.post('frameSight', JSON.stringify({ key, ...s }));
      }
    }
  },
  frameHover({key,leave,p}) { K.frameHover(leave ? null : K.frameElement(key), p); },
  touchState() { return K.touchState(); },
  roam(p) { K.roam(p); },
  frameBlur() {
    const old = focusOwner.current;
    focusOwner.current = null;
    old?.blurWindow(null);
  },
  frameFocus({ key }) {
    const f = frames.get(key);
    if (!f || f[INNER] || K.left) return;
    const old = focusOwner.current;
    if (old?.frameParent === K && old.remoteKey === key) return;
    // Keep activeElement on the embedding frame without applying :focus
    // to it. A local focus change will replace this owner as usual.
    const remote = {frameParent: K, remoteKey: key, blurWindow() {}};
    K.realms = true;
    focusOwner.current = null;
    old?.blurWindow(remote);
    if (!focusOwner.current && frames.get(key) === f) focusOwner.current = remote;
  },
  outerWindow,
  beforeUnload: () => !K.left && K.beforeUnload(),
  mayLeave: () => K.left || K.mayLeave(),
  controlsToKeep: () => K.left || !K.loadComplete ? undefined : K.controlsToKeep(),
  frameAt({ x, y }) {
    const n = K.hitTest(x, y), key = K.frameKey(n);
    const point = key && $.framePoints(n, [x,y], 'hit');
    return point ? {key, x:point[0], y:point[1]} : null;
  },
  frameReveal({ key }) { const n = K.frameElement(key); if (n) K.reveal(n, { ifNeeded: true, block: 'center', inline: 'center' }); },
  tabInto({ backward }) { K.keyed = true; K.advanceTab(null, backward, true); },
  tabFrom({ key, backward }) { const n = K.frameElement(key); if (n) { K.keyed = true; K.advanceTab(n, backward); } },
  frameScroll({ key, dx, dy }) { const n = K.frameElement(key); if (n) scrollFrom(n, dx, dy); },
  leave(destroy) { K.leave(destroy); },
  tellLeave(dropped) { K.tellLeave(dropped); },
};
K.docUrls = () => [K.url || 'about:blank', K.baseURL ? K.baseURL() : (K.url || 'about:blank')];
K.captureImages = () => { K.lazyImagesShown(); return forHost.images(); };
K.hostCall = ({ name, argument }) => JSON.stringify(forHost[name](argument) ?? null);
// A standalone SVG document provides its own intrinsic dimensions.
// Only the dimensions travel between the two documents.
let lastIntrinsic;
K.sendIntrinsic = () => {
  const root = document.documentElement;
  if (!root || $.name(root) !== 'svg') return;
  const s = root.style;
  const size = $.natural(null, root, s.width, s.height, s.fontSize);
  if (!size || (lastIntrinsic && size.every((v,i) => v === lastIntrinsic[i]))) return;
  lastIntrinsic = size;
  const direct = !!K.frameParent && !K.frameParent.left;
  $.post('frameIntrinsic', JSON.stringify({ size, direct }));
  if (direct) K.frameParent.frameIntrinsic(K.frameParent.frameKey(K.frameParent.elementAt(K.framePlace)), size);
};
// A document can let some origins size the frame it is in by its contents.
// What says so has to be there before the body.
const SIZING = 'responsive-embedded-sizing';
let sizedFor = null, sizedFrame = false;
K.sizingMeta = (n, parsed) => {
  if ($.attr(n, 'name') !== SIZING || !document.documentElement) return;
  const body = document.body;
  if (body && (!parsed || $.contains(body, n))) return;
  const m = /^allow-origins=(.*)$/s.exec(($.attr(n, 'content') || '').trim());
  sizedFor = m ? m[1].split(/[ \t\n\f\r]+/).filter(Boolean) : [];
};
const maySize = () => {
  if (!sizedFor || !K.inFrame) return false;
  if (sizedFor.includes('*')) return true;
  if (!/^https?:/.test(K.embedderOrigin || '')) return false;
  const u = new URL(K.embedderOrigin);
  return sizedFor.some(s => s !== "'none'" && K.sourceAllows(s, u));
};
// A frame's document tells its size when it is parsed, when it has loaded
// and when a script asks for it. One that may not clears that of the last.
K.sizeFrame = ended => {
  if (!K.inFrame || K.svgObject) return;
  const size = maySize() ? $.framedSize() : null;
  if (!size && !(ended && sizedFrame)) return;
  sizedFrame = !!size;
  const direct = !!K.frameParent && !K.frameParent.left;
  $.post('frameIntrinsic', JSON.stringify({ size, direct }));
  if (direct) K.frameParent.frameIntrinsic(K.frameParent.frameKey(K.frameParent.elementAt(K.framePlace)), size);
};
expose('requestResize', function requestResize() {
  checkGlobal(this);
  if (!K.inFrame || !sizedFor) fail('NotAllowedError', "Failed to execute 'requestResize' on 'Window': The document is not in a frame that it sizes.");
  K.sizeFrame();
});
K.frameIntrinsic = (key, size) => {
  const f = frames.get(key), n = f?.el;
  if (n && $.name(n) === 'iframe') {
    if (size ? f.natural && size[0] === f.natural[0] && size[1] === f.natural[1] : !f.natural) return;
    f.natural = size;
    if (size) $.natural(n, size[0], size[1]);
    else { $.natural(n, null); f.untold = true; }
    // Nothing else may be about to happen that looks at sizes.
    K.frameSoon();
    return;
  }
  if (n && ($.name(n) === 'object' || $.name(n) === 'embed')) {
    f.svgSize = !!size;
    if (size) $.natural(n, size[0], size[1], size[2], size[3]);
    else $.natural(n, null);
    if ($.name(n) === 'object') objectState(n, size ? OBJECT_IMAGE : OBJECT_DOCUMENT);
  }
};
// This document is in a frame.
K.enterFrame = f => {
  K.inFrame = true;
  K.remoteParent = !!f.remoteParent;
  K.svgObject = f.object;
  K.embedderOrigin = f.parentOrigin;
  K.ancestors = f.ancestors || [];
  sizedFrame = !!f.sized;
  K.frameParentIsTop = !!f.parentIsTop;
  K.topHasOpener = !!f.topHasOpener;
  if (embedder && !K.remoteParent) {
    // Bind the live focus state after restoring the reusable realm.
    // Capturing the parent's object during setup would tie the image
    // to the first tree that created a frame.
    K.shareCrypto(embedder.cryptoReceivers, embedder.subtleReceivers);
    focusOwner = K.focusOwner = embedder.focusOwner;
    K.constructing = embedder.constructing;
    K.frameParent = embedder;
    K.framePlace = $.embedder()[1];
    // Observers and shared tree flags can be older than the frame.
    domWatch[4] = !!treeState.editLog;
    domWatch[5] = !!treeState.faceReactions;
    domWatch[6] = !!treeState.prefixes;
    watches.doms.add(domWatch);
    tellWatched();
  } else {
    // A remote frame becomes focused only when focus enters its process.
    focusOwner.current = null;
    K.realms = true;
  }
  windowName = f.name;
  // A replaced document can still refer to the current outer window.
  // Removing an ancestor detaches every descendant, even while the old
  // document still contains the frame element.
  const detached = () => K.left && (embedder.left || !embedder.elementAt(K.framePlace));
  getter('parent', () => {
    if (K.remoteParent) {
      const owner = embedder.frameElement(f.remoteParent);
      return owner ? embedder.frameWindow(owner) : null;
    }
    if (embedder && detached()) return null;
    if (embedder && sameDomain(embedder)) return embedder.window();
    return windowFor(f.parentIsTop ? 'top' : 'parent', '');
  });
  K.setTopGetter(() => {
    if (!embedder) return windowFor('top', '');
    if (detached()) return null;
    if (!embedder.inFrame && !sameDomain(embedder)) return windowFor('top', '');
    return embedder.top();
  });
};

// ------------------------------------------------------------- workers
const workers = new Map();
let workerSeq = 0;
const refuseWorker = (w, id) => queueTask(() => { if (workers.delete(id)) fire(w, new Event('error', { cancelable: true })); });
// What a worker is asked to be, from the second argument of its constructor.
const CREDENTIALS = ['omit', 'same-origin', 'include'];
const workerOptions = (o, what) => {
  if (o === undefined || o === null) o = {};
  else if (typeof o !== 'object' && typeof o !== 'function') throw new TypeError(`Failed to construct '${what}': The provided value is not of type 'WorkerOptions'.`);
  const one = (key, words) => {
    const v = o[key];
    if (v === undefined) return words[0];
    const s = str(v);
    if (!words.includes(s)) throw new TypeError(`Failed to construct '${what}': Failed to read the '${key}' property from 'WorkerOptions': The provided value '${s}' is not a valid enum value.`);
    return s;
  };
  const credentials = one('credentials', ['same-origin', 'omit', 'include']);
  const name = o.name === undefined ? '' : str(o.name);
  return { credentials, name, module: one('type', ['classic', 'module']) === 'module' };
};
// The script's address, and its text where only the page has that. A blob that
// is gone has none.
const workerScript = (u, what) => {
  const found = resolveURL(str(u));
  if (!found) fail('SyntaxError', `Failed to construct '${what}': '${u}' is not a valid URL.`);
  const url = hrefOf(found), scheme = found.scheme;
  const origin = scheme === 'data' ? null : scheme === 'blob' ? new URL(url).origin : scheme === 'http' || scheme === 'https' ? new URL(url).origin : '';
  if (origin !== null && origin !== K.originHere() && !(scheme === 'blob' && blobs.has(url)))
    fail('SecurityError', `Failed to construct '${what}': Script at '${url}' cannot be accessed from origin '${K.originHere()}'.`);
  if (scheme === 'data') { const data = dataURL(url); return { url, text: data ? unutf8(data.body) : null, gone: !data }; }
  if (scheme === 'blob') { const blob = blobs.get(url); return { url, text: blob ? unutf8(blob[BLOB_BYTES]) : null, gone: !blob }; }
  return { url, text: null, gone: false };
};
const WORKER_ID = $.symbol('worker id');
const WORKER_OPAQUE = $.symbol('worker opaque');
const workerId = worker => {
  if (!_hasOwn.call(worker, WORKER_ID)) throw new TypeError('Illegal invocation');
  return worker[WORKER_ID];
};
class Worker extends EventTarget {
  constructor(u, o = undefined) {
    super();
    need(1, arguments, "'Worker'");
    if (K.typesNeeded) u = K.compliant('TrustedScriptURL', u, 'Worker constructor');
    const options = workerOptions(o, 'Worker'), { url, text, gone } = workerScript(u, 'Worker'), id = ++workerSeq;
    hide(this, WORKER_ID, id);
    hide(this, WORKER_OPAQUE, url.startsWith('data:'));
    workers.set(id, this);
    hide(this, '_from', K.now());
    if (gone || policies.length && !mayLoad('worker', url)) { refuseWorker(this, id); return; }
    $.post('worker', JSON.stringify({ __proto__: null, id, url, text, ...options, ...(policies.length ? { csp: K.policyList() } : {}) }));
  }
  postMessage(message, options = undefined) {
    const id = workerId(this);
    need(1, arguments, "'postMessage' on 'Worker'");
    const live = workers.has(id);
    const [head, bytes] = workerRecord(message, options, id, live, this[WORKER_OPAQUE]);
    if (live && head) $.post('workerMessage', JSON.stringify({ __proto__: null, id, ...head }), bytes);
  }
  terminate() {
    const id = workerId(this);
    if (workers.delete(id)) $.post('workerGone', JSON.stringify({ __proto__: null, id }));
  }
}
onHandlers(Worker.prototype, ['message', 'messageerror', 'error']);
tag(Worker, 'Worker');
class SharedWorker extends EventTarget {
  constructor(input, o = undefined) {
    super();
    need(1,arguments,"'SharedWorker'");
    if (K.typesNeeded) input = K.compliant('TrustedScriptURL', input, 'SharedWorker constructor');
    const isName = o !== undefined && o !== null && typeof o !== 'object' && typeof o !== 'function';
    const options = workerOptions(isName ? { name: o } : o, 'SharedWorker'), extended = !isName && !!o?.extendedLifetime;
    const { url, text, gone } = workerScript(input, 'SharedWorker');
    const channel = new MessageChannel(), id = ++workerSeq;
    const port = wire(serialize(null,[channel.port2],"'SharedWorker'"));
    weakSet(treeState.liveBrands, this, 'SharedWorker');
    hide(this,'_port',channel.port1);
    workers.set(id,this);
    if (policies.length && !mayLoad('worker', url)) { refuseWorker(this, id); return; }
    $.post('sharedWorker',JSON.stringify({id,url,text,gone,...options,extended,port,...(policies.length ? { csp: K.policyList() } : {})}));
  }
  get port() { if (weakGet(treeState.liveBrands, this) !== 'SharedWorker') throw new TypeError('Illegal invocation'); return this._port; }
}
onHandlers(SharedWorker.prototype,['error']);
tag(SharedWorker,'SharedWorker');
K.workerEvent = (m, bytes) => {
  const w = workers.get(m.id);
  if (!w) return;
  if (m.type === 'policy') mayLoad('worker', m.url, null, { asked: m.asked });
  else if (m.type === 'timed') { if (w._from !== undefined) K.recordResource('other', m.url, w._from, m); } // a shared worker isn't the page's
  else if (m.type === 'message') deliver(w, receivedRecord(m, bytes), {}, false, null, true);
  else if (m.plain) fire(w, new Event('error', { cancelable: true }));
  else if (fire(w, new ErrorEvent('error', { message: m.message, filename: m.filename, lineno: m.lineno, colno: m.colno, error: null, cancelable: true }))) fire(G, new ErrorEvent('error', { message: m.message, filename: m.filename, lineno: m.lineno, colno: m.colno, error: null, cancelable: true }));
};
// Errors of scripts that importScripts could not read, and where those are.
const unread = new WeakMap();
const unreadPlace = e => { const from = e !== null && typeof e === 'object' && unread.get(e); return from ? [from, 1, 1] : null; };
const SCRIPT_TYPE = /^(?:(?:text|application)\/(?:x-)?(?:java|ecma)script|text\/(?:javascript1\.[0-5]|jscript|livescript))$/i;
// This global is a worker's.
K.enterWorker = o => {
  const name = o.worker.name;
  K.isWorker = true;
  K.unreadPlace = unreadPlace;
  if (!o.worker.service) K.tellCreator = (e, place, said = ['Uncaught ' + (e && e.message !== undefined ? (e.name || 'Error') + ': ' + e.message : String(e)), place || errorPlace(e)]) => {
    const [message, at] = said;
    $.post('workerError', JSON.stringify({ message, filename: at[0] || K.url || '', lineno: at[1], colno: at[2] }));
  };
  delete G.SharedWorker;
  delete Performance.prototype.eventCounts;
  delete Performance.prototype.interactionCount;
  // Workers share the window prelude. Remove window-only interfaces
  // before worker code can observe the global, keeping CSS Typed OM values.
  for (const k of [
    'CanvasPaintEvent', 'ElementGeometryUpdateEvent', 'document', 'window', 'parent', 'top', 'frames', 'alert', 'confirm', 'prompt', 'open', 'localStorage',
    'sessionStorage', 'history', 'Window', 'Image', 'Option', 'Audio', 'opener', 'frameElement',
    'getComputedStyle', 'matchMedia', 'scrollTo', 'scrollBy', 'visualViewport', 'screen', 'webkitURL',
    'Plugin', 'PluginArray', 'MimeType', 'MimeTypeArray',
    'WebKitMutationObserver', 'webkitRequestAnimationFrame', 'webkitCancelAnimationFrame',
    'PerformancePaintTiming', 'LargestContentfulPaint', 'PerformanceElementTiming', 'LayoutShift', 'LayoutShiftAttribution', 'PerformanceEventTiming', 'EventCounts', 'PerformanceLongTaskTiming', 'TaskAttributionTiming',
    'PerformanceLongAnimationFrameTiming', 'PerformanceScriptTiming',
    'PerformanceNavigationTiming', 'PerformanceTiming', 'PerformanceNavigation',
    'PerformanceTimingConfidence', 'VisibilityStateEntry', 'NotRestoredReasonDetails', 'NotRestoredReasons', 'Worklet', 'Navigator', 'clientInformation', 'Geolocation', 'GeolocationPosition',
    'GeolocationCoordinates', 'GeolocationPositionError', 'Clipboard', 'ClipboardItem', 'MediaDevices',
    'UserActivation', 'WakeLock', 'MediaSession', 'MediaMetadata', 'ChapterInformation', 'CredentialsContainer', 'BarProp', 'External', 'Screen',
    'ScreenOrientation', 'VisualViewport', 'SpeechSynthesis', 'SpeechSynthesisUtterance', 'speechSynthesis',
    'SpeechSynthesisEvent', 'SpeechSynthesisErrorEvent', 'PictureInPictureWindow', 'PictureInPictureEvent', 'VideoPlaybackQuality', 'RemotePlayback',
    'MutationRecord', 'XMLDocument', 'CharacterData', 'DOMImplementation', 'RadioNodeList',
    'ProcessingInstruction', 'CDATASection', 'DocumentType', 'NamedNodeMap', 'DOMTokenList', 'DOMStringMap',
    'TreeWalker', 'NodeIterator', 'NodeFilter', 'StaticRange', 'NodeRange', 'AbstractRange', 'CustomElementRegistry',
    'ElementInternals', 'CustomStateSet', 'VTTCue', 'VTTRegion', 'TrackEvent', 'XPathResult', 'XPathEvaluator',
    'XPathExpression', 'XSLTProcessor', 'MediaList', 'StyleSheet', 'StyleSheetList', 'ResizeObserver',
    'IntersectionObserver', 'IntersectionObserverEntry', 'ResizeObserverEntry', 'ResizeObserverSize',
    'InputEvent', 'KeyboardEvent', 'MouseEvent', 'PointerEvent', 'WheelEvent', 'TouchEvent', 'FocusEvent',
    'DragEvent', 'DataTransfer', 'UIEvent', 'CompositionEvent', 'ClipboardEvent', 'AnimationEvent',
    'TransitionEvent', 'HashChangeEvent', 'PageTransitionEvent', 'PopStateEvent', 'StorageEvent',
    'BeforeUnloadEvent', 'InstallResultEvent', 'oninstallresult', 'SubmitEvent', 'FormDataEvent', 'ToggleEvent', 'InterestEvent', 'CommandEvent',
    'ContentVisibilityAutoStateChangeEvent', 'DataTransferItem', 'DataTransferItemList', 'ValidityState',
    'CanvasRenderingContext2D', 'Location', 'History', 'Storage', 'Navigation', 'NavigationTransition',
    'NavigationHistoryEntry', 'NavigationActivation', 'NavigateEvent', 'NavigationPrecommitController',
    'NavigationDestination', 'NavigationCurrentEntryChangeEvent', 'PageSwapEvent', 'PageRevealEvent',
    'Animation', 'AnimationEffect', 'AnimationNodeList', 'AnimationPlaybackEvent', 'AnimationTimeline', 'CSSAnimation', 'CSSColor', 'CSSColorValue',
    'CSSFontFaceDescriptors', 'CSSFontFeatureValuesMap', 'CSSFunctionDeclarations', 'CSSFunctionDescriptors', 'CSSNestedDeclarations', 'CSSPageDescriptors',
    'CSSPositionTryDescriptors', 'CSSPseudoElement', 'CSSRuleList', 'CSSTransition', 'CaretPosition', 'CloseWatcher', 'DeviceMotionEvent', 'DeviceOrientationEvent',
    'DocumentTimeline', 'FontFaceSetLoadEvent', 'FragmentDirective', 'GamepadEvent', 'GroupEffect', 'Highlight', 'HighlightRegistry', 'IdleDeadline',
    'KeyframeEffect', 'MediaError', 'MediaQueryList', 'MediaQueryListEvent', 'ModelContext', 'OpaqueRange', 'Sanitizer', 'Scheduling', 'ScrollTimeline', 'SequenceEffect',
    'ShadowAnimation', 'SnapEvent', 'TextEvent', 'TimeEvent', 'TimeRanges', 'Tool', 'ToolActivatedEvent', 'ToolCancelEvent', 'Touch', 'TouchList',
    'ViewTimeline', 'ViewTransition', 'ViewTransitionTypeSet',
    'blur', 'cancelIdleCallback', 'captureEvents', 'closed', 'credentialless', 'customElements', 'devicePixelRatio', 'event', 'external', 'find', 'focus',
    'getSelection', 'innerHeight', 'innerWidth', 'length', 'locationbar', 'menubar', 'moveBy', 'moveTo', 'navigation', 'offscreenBuffering',
    'originAgentCluster', 'outerHeight', 'outerWidth', 'pageXOffset', 'pageYOffset', 'personalbar', 'print', 'releaseEvents', 'requestIdleCallback',
    'requestResize', 'resizeBy', 'resizeTo', 'screenLeft', 'screenTop', 'screenX', 'screenY', 'scroll', 'scrollX', 'scrollY', 'scrollbars', 'status',
    'statusbar', 'stop', 'toolbar',
  ]) delete G[k];
  if (G.Performance) { delete G.Performance.prototype.timing; delete G.Performance.prototype.navigation; }
  if (G.XMLHttpRequest) delete G.XMLHttpRequest.prototype.responseXML;
  // Typed OM constructors and conversions are available in workers. Both
  // the numeric parser and the static parsers it inherits belong to Window.
  delete G.CSSNumericValue.parse;
  delete G.CSSStyleValue.parse;
  delete G.CSSStyleValue.parseAll;
  if (G.FontFaceSet) Object.defineProperty(G, 'fonts', Object.getOwnPropertyDescriptor({ get fonts() { return pageFonts(); } }, 'fonts'));
  delete G.FetchLaterResult; delete G.fetchLater;
  delete G.DOMRectList; delete G.WebKitCSSMatrix; if (G.DOMMatrix) { delete G.DOMMatrix.prototype.setMatrixValue; delete G.DOMMatrixReadOnly.prototype.toString; }
  for (const k of Object.getOwnPropertyNames(G)) {
    if (/^on[a-z]/.test(k)) { delete G[k]; continue; }
    if (k === 'CSSStyleValue') continue;
    if (/^(HTML|SVG|MathML|CSSStyle|CSS[A-Z].*Rule$|TextTrack)|^(Element|Document|DocumentFragment|Node|Text|Comment|Attr|ShadowRoot|NodeList|MutationObserver|DOMParser|XMLSerializer|Range|Selection)$/.test(k)) delete G[k];
  }
  for (const k of K.audioInterfaces) delete G[k]; // Web Audio is for windows
  if (o.worker.service || o.worker.shared) {
    for (const k of ['MediaSource', 'MediaSourceHandle', 'SourceBuffer', 'SourceBufferList']) delete G[k];
    delete G.VideoColorSpace;
    for (const type of mediaTypes) {
      delete G[type];
      delete CLONES[type];
    }
  }
  else K.exposeSourceHandle();
  if (o.worker.service) delete G.Worker;
  else {
    for (const k of ['CookieStore', 'cookieStore', 'CookieStoreManager', 'CookieChangeEvent']) delete G[k];
    if (G.ServiceWorkerRegistration) delete G.ServiceWorkerRegistration.prototype.cookies;
    Object.defineProperty(G, 'FileReaderSync', { value: K.FileReaderSync, writable: true, configurable: true });
    if (!o.worker.shared && G.isSecureContext) K.exposeSyncAccess();
  }
  const workerNav = K.setupWorkerNavigator(o.worker.service ? true : G.isSecureContext);
  delete G.navigator;
  class WorkerGlobalScope extends EventTarget { constructor() { illegal(); } }
  class DedicatedWorkerGlobalScope extends WorkerGlobalScope {}
  K.WorkerGlobalScope = WorkerGlobalScope;
  tag(WorkerGlobalScope, 'WorkerGlobalScope'); tag(DedicatedWorkerGlobalScope, 'DedicatedWorkerGlobalScope');
  Object.defineProperty(WorkerGlobalScope.prototype, 'navigator', Object.getOwnPropertyDescriptor({ get navigator() { checkGlobal(this); return workerNav; } }, 'navigator'));
  delete G.indexedDB;
  Object.defineProperty(WorkerGlobalScope.prototype, 'indexedDB', Object.getOwnPropertyDescriptor({ get indexedDB() { checkGlobal(this); return K.indexedDB(); } }, 'indexedDB'));
  delete G.crypto;
  Object.defineProperty(WorkerGlobalScope.prototype, 'crypto', Object.getOwnPropertyDescriptor({ get crypto() { checkGlobal(this); return K.crypto; } }, 'crypto'));
  delete G.performance;
  Object.defineProperty(WorkerGlobalScope.prototype, 'performance', Object.getOwnPropertyDescriptor({
    get performance() { checkGlobal(this); return K.performance; },
    set performance(v) { checkGlobal(this); Object.defineProperty(this, 'performance', { value: v, writable: true, enumerable: true, configurable: true }); },
  }, 'performance'));
  const fetchFn = G.fetch;
  delete G.fetch;
  Object.defineProperty(WorkerGlobalScope.prototype, 'fetch', { value: fetchFn, writable: true, configurable: true, enumerable: true });
  onHandlers(WorkerGlobalScope.prototype, ['error', 'languagechange', 'unhandledrejection', 'rejectionhandled', 'online', 'offline']);
  // What every worker has is its class's, not its own.
  for (const k of ['atob', 'btoa', 'caches', 'clearInterval', 'clearTimeout', 'createImageBitmap', 'crossOriginIsolated', 'fonts', 'isSecureContext',
    'queueMicrotask', 'reportError', 'scheduler', 'setInterval', 'setTimeout', 'structuredClone', 'trustedTypes']) {
    const d = Object.getOwnPropertyDescriptor(G, k);
    if (d && delete G[k]) Object.defineProperty(WorkerGlobalScope.prototype, k, { ...d, enumerable: true });
  }
  delete G.self;
  Object.defineProperty(WorkerGlobalScope.prototype, 'self', Object.getOwnPropertyDescriptor({ get self() { checkGlobal(this); return G; } }, 'self'));
  Object.setPrototypeOf(G, DedicatedWorkerGlobalScope.prototype);
  let workerLocation, locationParts;
  class WorkerLocation { constructor() { illegal(); } toString() { return isLocation(this).href; } }
  const isLocation = o => { if (o !== workerLocation) throw new TypeError('Illegal invocation'); return locationParts; };
  const PARTS = ['href', 'origin', 'protocol', 'host', 'hostname', 'port', 'pathname', 'search', 'hash'];
  getters(WorkerLocation.prototype, Object.fromEntries(PARTS.map(k => [k, function() { return isLocation(this)[k]; }])));
  $.interfaceNames(WorkerLocation.prototype);
  tag(WorkerLocation, 'WorkerLocation');
  workerLocation = Object.create(WorkerLocation.prototype);
  const setWorkerLocation = url => {
    const parsed = new URL(url);
    locationParts = {};
    for (const k of PARTS) locationParts[k] = k === 'origin' ? o.origin : parsed[k];
  };
  Object.defineProperty(WorkerGlobalScope.prototype, 'location', Object.getOwnPropertyDescriptor({ get location() { checkGlobal(this); return workerLocation; } }, 'location'));
  delete G.location;
  K.setWorkerLocation = setWorkerLocation;
  setWorkerLocation(K.url);
  // WorkerLocation.prototype and self.origin can be replaced by worker code.
  K.originRecord = originRecord(o.origin);
  delete G.origin;
  Object.defineProperty(WorkerGlobalScope.prototype, 'origin', {
    get() { checkGlobal(this); return o.origin; },
    set(v) { checkGlobal(this); Object.defineProperty(G, 'origin', { value: v, writable: true, enumerable: true, configurable: true }); },
    enumerable: true, configurable: true,
  });
  // A worker's name can be replaced, which `var name` does.
  const own = (key, value, call) => {
    if (call) {
      Object.defineProperty(G, key, { value, writable: true, configurable: true, enumerable: true });
      return;
    }
    Object.defineProperty(G, key, Object.getOwnPropertyDescriptor({
      get [key]() { checkGlobal(this); return value; },
      set [key](v) { checkGlobal(this); Object.defineProperty(G, key, { value: v, writable: true, enumerable: true, configurable: true }); },
    }, key));
  };
  if (o.worker.shared) {
    class SharedWorkerGlobalScope extends WorkerGlobalScope {}
    tag(SharedWorkerGlobalScope,'SharedWorkerGlobalScope');
    onHandlers(SharedWorkerGlobalScope.prototype,['connect']);
    Object.setPrototypeOf(G,SharedWorkerGlobalScope.prototype);
    delete G.DedicatedWorkerGlobalScope;
    K.inSharedWorker = true;
    own('name', name);
    own('close', function close() { checkGlobal(this); K.workerClosing = true; $.dropTimers(); $.post('close', '{}'); }, true);
  } else if (o.worker.service) K.serviceGlobal(o.worker.service,WorkerGlobalScope);
  else {
    own('name', name);
    onHandlers(G, ['message', 'messageerror']);
    for (const key of ['requestAnimationFrame', 'cancelAnimationFrame'])
      Object.defineProperty(G, key, { enumerable: true });
    own('postMessage', function postMessage(message, options = undefined) { checkGlobal(this); need(1, arguments, "'postMessage' on 'DedicatedWorkerGlobalScope'"); const [head, bytes] = workerRecord(message, options); if (head) $.post('workerSays', JSON.stringify({ __proto__: null, ...head }), bytes); }, true);
    own('close', function close() { checkGlobal(this); K.workerClosing = true; $.dropTimers(); $.post('close', '{}'); }, true);
  }
  const importScripts = { importScripts(...list) {
    checkGlobal(this);
    if (K.typesNeeded) list = list.map(u => K.compliant('TrustedScriptURL', u, 'WorkerGlobalScope importScripts'));
    const urls = list.map(u => { try { return new URL(str(u), K.baseURL()).href; } catch { fail('SyntaxError', `Failed to execute 'importScripts' on 'WorkerGlobalScope': The URL '${u}' is invalid.`); } });
    for (const url of urls) {
      const bad = () => fail('NetworkError', `Failed to execute 'importScripts' on 'WorkerGlobalScope': The script at '${url}' failed to load.`);
      const startTime = K.now();
      let r;
      if (policies.length && !mayLoad('script', url, null, { parsed: false })) bad();
      if (url.startsWith('data:')) r = dataURL(url); else if (url.startsWith('blob:')) r = blobResponse(url, 'GET'); else r = K.ask('load', { kind: 'worker', dest: 'script', url });
      if (!r || r.error || r.status >= 300) bad();
      if (/^https?:/i.test(url)) {
        const type = (r.headers ?? []).filter(([k]) => lc(k) === 'content-type').pop()?.[1] ?? '';
        if (!SCRIPT_TYPE.test(type.split(';')[0].trim())) bad();
      }
      if (policies.length && r.redirected && r.url !== url && !mayLoad('script', r.url, null, { parsed: false, asked: url })) bad();
      if (/^https?:/i.test(url)) K.recordResource('other', url, startTime, r);
      let started = false;
      try { $.run(/^(data|blob):/.test(url) ? unbom(r.body) : r.body, url, 1, (...a) => { started = true; return rememberScript(...a); }, scriptHost(r.redirected && r.url || url, PLAIN)); }
      catch (e) { if (!started && e instanceof SyntaxError) unread.set(e, url); throw e; }
    }
  } }.importScripts;
  Object.defineProperty(WorkerGlobalScope.prototype, 'importScripts', { value: importScripts, writable: true, configurable: true, enumerable: true });
  // Worker interfaces are installed after the window prelude names its accessors.
  $.interfaceNames(WorkerGlobalScope.prototype);
  $.immutableProto(G);
};
// What arrives before the script has run waits for it.
let unheard = [];
K.workerMessage = (m, bytes) => {
  if (unheard) unheard.push([m, bytes]);
  else if (!K.workerClosing) {
    if (K.inSharedWorker) {
      const {ports} = deserialize(unwire(m.data));
      const event = new MessageEvent('connect',{ports,source:ports[0],origin:G.origin,data:''});
      hide(event, MESSAGE_ORIGIN, K.comparisonOrigin());
      fire(G, event);
    } else deliver(G, receivedRecord(m, bytes), {}, false, null, true);
  }
};
const listening = () => { const l = unheard; unheard = null; l.forEach(([m, bytes]) => setTimeout(() => K.workerMessage(m, bytes), 0)); };
K.workerRun = async ({ text, module, credentials, url, csp, endpoints, outside, upgradeInsecure, outsideUpgradeInsecure }) => {
  if (url && url !== K.url) { K.url = url; K.setWorkerLocation?.(url); }
  K.inheritedUpgradeInsecure = !!upgradeInsecure;
  K.outsideUpgradeInsecure = !!outsideUpgradeInsecure;
  if (csp?.length) K.setPolicies(csp, endpoints);
  let ran = false;
  try {
    if (module) {
      K.outside(outside);
      K.importsAhead = true;
      const m = inlineModule(text, undefined, { ...PLAIN, credentials: credentials ?? 'same-origin', parsed: false });
      if (K.inServiceWorker && m.async) throw new TypeError('Top-level await is not available in a service worker');
      try { await loadGraph(m); } finally { K.outside(null); K.importsAhead = undefined; K.outsideUpgradeInsecure = false; }
      ran = true;
      await runModule(m);
    } else $.run(text, K.url, 1, rememberScript);
  } catch (f) {
    if (K.inServiceWorker) { $.post('service', '{"type":"failed"}'); return; }
    const e = f && f.e ? f.e : f;
    // a script that can't be parsed or loaded fails the worker itself
    if (!K.unreadPlace(e) && (f && f.fetch || !ran && e instanceof SyntaxError && !/:\d+:\d+\)?$/m.test(e.stack))) $.post('workerFailed', '{}'); else report(e);
  }
  if (K.inServiceWorker) $.post('service', '{"type":"loaded"}');
  listening();
};

const bindWindow = realmMembers(G, 'Window', [
  'window', 'location', 'top', 'customElements', 'originAgentCluster',
  'onmouseenter', 'onmouseleave', 'history', 'navigation', 'navigator', 'external', 'close', 'stop', 'focus', 'blur',
  'open', 'alert', 'confirm', 'prompt', 'print', 'postMessage', 'captureEvents', 'releaseEvents',
], { __proto__: null, window: G, location, customElements: defaultRegistry, history: historyObj, navigator: navigatorObj });
const bindNavigator = realmMembers(Navigator.prototype, 'Navigator', [
  'userAgent', 'appVersion', 'platform', 'vendor', 'language', 'languages', 'onLine',
  'cookieEnabled', 'hardwareConcurrency', 'maxTouchPoints', 'webdriver', 'product', 'appName',
  'appCodeName', 'doNotTrack', 'javaEnabled', 'vibrate', 'sendBeacon',
  'registerProtocolHandler', 'unregisterProtocolHandler',
]);
const bindExternal = realmMembers(External.prototype, 'External');

// Standalone JavaScript-shell global: pure ECMAScript + WebAssembly + shell
// identity/reporter without Window, DOM, or WorkerGlobalScope interfaces.
K.enterJsShell = o => {
  K.isJsShell = true;
  K.originRecord = originRecord(o.origin);
  Object.setPrototypeOf(G, Object.prototype);
  for (const k of Object.getOwnPropertyNames(G)) {
    if (!JSSHELL_KEEP.has(k)) delete G[k];
  }
  for (const sym of Object.getOwnPropertySymbols(G)) delete G[sym];
  Object.defineProperty(G, 'self', { value: G, writable: true, enumerable: true, configurable: true });
  const globalHelper = {
    isWindow() { return false; },
    isWorker() { return false; },
    isShadowRealm() { return false; },
    isJsshell() { return true; },
  };
  Object.defineProperty(G, 'GLOBAL', { value: globalHelper, writable: true, enumerable: true, configurable: true });
};

K.jsShellRun = ({ url, harness, scripts = [], test, metaTitle = null }) => {
  K.url = url;
  const identity = {
    environment: 'jsshell',
    hasWindow: 'window' in G,
    hasDocument: 'document' in G,
    hasWindowCtor: 'Window' in G,
    hasDocumentCtor: 'Document' in G,
    hasWorkerGlobalScope: 'WorkerGlobalScope' in G,
    hasDedicatedWorkerGlobalScope: 'DedicatedWorkerGlobalScope' in G,
    hasSharedWorkerGlobalScope: 'SharedWorkerGlobalScope' in G,
    hasServiceWorkerGlobalScope: 'ServiceWorkerGlobalScope' in G,
    hasNavigator: 'navigator' in G,
    hasLocation: 'location' in G,
    hasFetch: 'fetch' in G,
    hasEventTarget: 'EventTarget' in G,
    hasAddEventListener: 'addEventListener' in G,
    selfIsGlobalThis: G.self === G,
    globalProtoIsObjectProto: Object.getPrototypeOf(G) === Object.prototype,
    globalIsWindow: typeof G.GLOBAL?.isWindow === 'function' ? G.GLOBAL.isWindow() : null,
    globalIsWorker: typeof G.GLOBAL?.isWorker === 'function' ? G.GLOBAL.isWorker() : null,
    globalIsShadowRealm: typeof G.GLOBAL?.isShadowRealm === 'function' ? G.GLOBAL.isShadowRealm() : null,
    globalIsJsshell: typeof G.GLOBAL?.isJsshell === 'function' ? G.GLOBAL.isJsshell() : null,
  };
  if (metaTitle) G.META_TITLE = metaTitle;
  const statusNames = ['pass', 'fail', 'timeout', 'notrun', 'precondition_failed'];
  const harnessNames = ['OK', 'ERROR', 'TIMEOUT', 'PRECONDITION_FAILED'];
  const safeStr = v => {
    try { return String(v); } catch { return '[unprintable]'; }
  };
  const formatErr = e => {
    try {
      if (e && typeof e === 'object') {
        const name = e.name ? safeStr(e.name) : 'Error';
        const msg = e.message !== undefined ? safeStr(e.message) : '';
        return msg ? `${name}: ${msg}` : name;
      }
      return safeStr(e);
    } catch {
      return 'Error';
    }
  };
  let finished = false;
  let pendingCompletion = null;
  const executedScripts = [];
  const observed = [];
  const uncaughtErrors = [];
  const finish = payload => {
    if (finished) return;
    finished = true;
    K.jsShellError = null;
    $.dropTimers();
    $.post('jsshellDone', JSON.stringify({ identity, executedScripts, uncaughtErrors, ...payload }));
  };
  K.jsShellError = (kind, err) => {
    const message = formatErr(err);
    uncaughtErrors.push({ kind, message });
    if (!finished) {
      const prefix = kind === 'unhandledrejection' ? 'Unhandled rejection: ' : 'Uncaught ';
      finish({
        harness: { status: 1, statusName: 'ERROR', message: prefix + message },
        assertions: pendingCompletion ? pendingCompletion.assertions : observed,
        errorPhase: kind,
      });
    }
  };
  try {
    $.run(harness.text, harness.url, 1, rememberScript, scriptHost(harness.url, PLAIN));
    executedScripts.push(harness.url);
  } catch (e) {
    finish({ harness: { status: 1, statusName: 'ERROR', message: formatErr(e) }, assertions: [], errorPhase: 'harness' });
    return;
  }
  if (typeof G.add_completion_callback !== 'function' || typeof G.add_result_callback !== 'function') {
    finish({ setupError: 'testharness-api-missing', harness: null, assertions: [] });
    return;
  }
  G.add_result_callback(t => {
    observed.push({
      name: safeStr(t.name),
      status: statusNames[t.status] || 'error',
      message: t.message == null ? null : safeStr(t.message),
    });
  });
  G.add_completion_callback((tests, harnessStatus) => {
    const hStatus = harnessStatus ? harnessStatus.status : 1;
    const assertions = [];
    for (let i = 0; i < tests.length; i++) {
      const t = tests[i];
      assertions.push({
        name: safeStr(t.name),
        status: statusNames[t.status] || 'error',
        message: t.message == null ? null : safeStr(t.message),
      });
    }
    pendingCompletion = {
      harness: {
        status: hStatus,
        statusName: harnessNames[hStatus] || 'ERROR',
        message: harnessStatus?.message == null ? null : safeStr(harnessStatus.message),
      },
      assertions,
    };
    // Defer one timer turn so end-of-microtask unhandled rejections run first.
    setTimeout(() => {
      if (!finished) finish(pendingCompletion);
    }, 0);
  });
  for (let i = 0; i < scripts.length; i++) {
    const s = scripts[i];
    try {
      $.run(s.text, s.url, 1, rememberScript, scriptHost(s.url, PLAIN));
      executedScripts.push(s.url);
    } catch (e) {
      finish({ harness: { status: 1, statusName: 'ERROR', message: formatErr(e) }, assertions: observed, errorPhase: 'helper', errorScript: s.url });
      return;
    }
  }
  try {
    $.run(test.text, test.url, 1, rememberScript, scriptHost(test.url, PLAIN));
    executedScripts.push(test.url);
  } catch (e) {
    finish({ harness: { status: 1, statusName: 'ERROR', message: formatErr(e) }, assertions: observed, errorPhase: 'test', errorScript: test.url });
  }
};
