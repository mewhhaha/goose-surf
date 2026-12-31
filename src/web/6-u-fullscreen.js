// Fullscreen: elements that fill the page. There is no screen around it, so its size stays.
// `full` holds them in the order they came, the last is the fullscreen element. `byUser` holds frames that asked themselves.
const full = [], fullJobs = [], byUser = new Set();
const FULL_STATE = 768; // matches :fullscreen
const isFull = n => full.includes(n);
const fullTop = () => full[full.length - 1] ?? null;
const fullLater = f => { fullJobs.push(f); G.requestAnimationFrame(() => {}); };
const fullFrame = () => { for (const f of fullJobs.splice(0)) { try { f(); } catch (e) { report(e); } $.checkpoint(); } };
const fullSay = (type, n) => {
  const to = n && $.connected(n) && docOf(n) === document ? n : document;
  fire(to, new Event(type, { bubbles: true, composed: true }));
};
const fullDown = n => {
  dropFrom(full, n);
  byUser.delete(n);
  $.setState(n, $.state(n) & ~FULL_STATE);
};
// It left the document. The rest of what was fullscreen goes too, once the page has been told.
const fullGone = n => {
  const top = fullTop() === n;
  fullDown(n);
  if (top) fullLater(() => leaveNow(true));
};
K.fullElement = fullTop;
K.fullCount = () => full.length;
K.fullAsked = () => byUser.has(fullTop());
K.parentFrame = () => { const p = K.frameParent; return p?.enterFull && !K.left ? { home: p, el: p.elementAt(K.framePlace) } : null; };
// Puts an element on top of the page. Gives what tells the page of it.
K.enterFull = (n, asked) => {
  if (fullTop() === n) { if (asked) byUser.add(n); return null; }
  if (popAuto.length || popHint.length) hidePopsTo(popParent(n, popHint, null, false) || popParent(n, popAuto, null, false), false, true);
  const was = isFull(n);
  dropFrom(full, n);
  full.push(n);
  if (asked && $.name(n) === 'iframe') byUser.add(n);
  $.setState(n, $.state(n) | FULL_STATE);
  if (n !== document.documentElement) { if (was) $.top(n, false); K.changeOverlay(n, true); }
  return () => fullSay('fullscreenchange', n);
};
// Takes the last or all of them away.
K.dropFull = (all, gone) => {
  const n = fullTop();
  for (const e of all ? [...full] : [n]) {
    if (!e) continue;
    fullDown(e);
    if (e !== document.documentElement) K.changeOverlay(e, false);
  }
  return () => fullSay('fullscreenchange', gone ? null : n);
};
K.fullInside = () => { const l = []; for (const f of frames.values()) { const k = f[INNER]; if (!k?.fullInside) continue; if (k.fullElement()) l.push(k); l.push(...k.fullInside()); } return l; };
const leaveNow = gone => {
  if (K.left) return;
  // The documents around this one that show nothing else leave with it.
  const here = [K];
  while (here[here.length - 1].fullCount() <= 1) {
    const up = here[here.length - 1].parentFrame();
    if (!up || up.home.fullElement() !== up.el || up.home.fullAsked()) break;
    here.push(up.home);
  }
  const last = here[here.length - 1], whole = !last.parentFrame() && last.fullCount() <= 1;
  const inside = K.fullInside(), tell = [];
  for (const k of here.reverse()) if (k === K ? gone || full.length : k.fullElement()) tell.push(k.dropFull(whole, gone && k === K));
  for (const k of inside) tell.push(k.dropFull(true));
  for (const f of tell) f();
};
K.exitFull = () => new Promise((done, no) => {
  if (!fullTop()) { no(new TypeError("Failed to execute 'exitFullscreen' on 'Document': Document not active")); return; }
  fullLater(() => { if (fullTop()) leaveNow(false); done(); });
});
// What the user does to get out of it leaves all of it.
K.leaveFull = () => {
  let k = K;
  for (let up = k.parentFrame(); up; up = k.parentFrame()) k = up.home;
  const l = [k, ...k.fullInside()].filter(e => e.fullElement());
  if (!l.length) return false;
  fullLater(() => { for (const tell of l.map(e => e.dropFull(true))) tell(); });
  return true;
};
const fullReady = n => {
  const ns = $.ns(n), name = $.name(n);
  return $.connected(n) && (ns === 0 ? name !== 'dialog' : ns === 1 ? name === 'svg' : ns === 2 && name === 'math') && !!K.fullscreenAllowed && !popShows(n);
};
K.requestFull = n => new Promise((done, no) => {
  const refuse = why => new TypeError(`Failed to execute 'requestFullscreen' on 'Element': ${why}`);
  const doc = docOf(n);
  let bad = !fullReady(n) ? 'The element can\'t be shown in fullscreen.' : fullTop() === n || K.consumeActivation() ? '' : 'API can only be initiated by a user gesture.';
  fullLater(() => {
    if (!bad && (docOf(n) !== doc || !fullReady(n))) bad = 'The element has moved.';
    if (bad) { no(refuse(bad)); $.checkpoint(); fullSay('fullscreenerror', n); return; }
    // The documents around it show the frame that holds this one.
    const way = [[K, n]];
    for (let up = K.parentFrame(); up; up = up.home.parentFrame()) way.unshift([up.home, up.el]);
    const tell = way.map(([k, e]) => k.enterFull(e, k === K)).filter(Boolean);
    done();
    $.checkpoint();
    for (const f of tell) f();
  });
});
mixin(Element, {
  requestFullscreen(options = {}) {
    if (!$.isNode(this) || $.kind(this) !== 1) return Promise.reject(new TypeError("Failed to execute 'requestFullscreen' on 'Element': Illegal invocation"));
    if (options !== null && options !== undefined && typeof options !== 'object' && typeof options !== 'function') return Promise.reject(new TypeError("Failed to execute 'requestFullscreen' on 'Element': The provided value is not of type 'FullscreenOptions'."));
    try {
      const ui = options?.navigationUI;
      if (ui !== undefined && !/^(auto|show|hide)$/.test(str(ui))) throw new TypeError(`Failed to execute 'requestFullscreen' on 'Element': Failed to read the 'navigationUI' property from 'FullscreenOptions': The provided value '${ui}' is not a valid enum value of type FullscreenNavigationUI.`);
    } catch (e) { return Promise.reject(e); }
    const home = K.keeperOf(docOf(this));
    return home ? home.requestFull(this) : Promise.reject(new TypeError("Failed to execute 'requestFullscreen' on 'Element': Document not active"));
  },
});
onHandlers(Element.prototype, ['fullscreenchange', 'fullscreenerror']);
const fullIn = root => {
  const d = $.kind(root) === 9 ? root : docOf(root), home = d === document ? K : K.keeperOf(d), n = home?.fullElement();
  if (!n) return null;
  const to = retarget(n, root);
  return to && $.root(to) === root ? to : null;
};
const fullRoot = n => { if (!$.isNode(n) || ($.kind(n) !== 9 && !isRoot(n))) throw new TypeError('Illegal invocation'); return n; };
const fullscreenElementGet = {
  get fullscreenElement() { return fullIn(fullRoot(this)); },
  set fullscreenElement(_) { fullRoot(this); },
};
mixin(Document, {
  exitFullscreen() {
    if (!$.isNode(this) || $.kind(this) !== 9) return Promise.reject(new TypeError("Failed to execute 'exitFullscreen' on 'Document': Illegal invocation"));
    const home = K.keeperOf(this);
    return home ? home.exitFull() : Promise.reject(new TypeError("Failed to execute 'exitFullscreen' on 'Document': Document not active"));
  },
  get fullscreen() { return !!fullIn(fullRoot(this)); },
  set fullscreen(_) { fullRoot(this); },
  get webkitIsFullScreen() { return !!fullIn(fullRoot(this)); },
});
mixin(Document, fullscreenElementGet);
mixin(ShadowRoot, fullscreenElementGet);
