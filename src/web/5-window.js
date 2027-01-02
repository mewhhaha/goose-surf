// -------------------------------------------------------------- window
K.readyState = 'loading';
K.url = 'about:blank';
const isBlank = url => /^about:blank(?:[?#]|$)/.test(url);
K.siteURL = () => (/^about:/.test(K.url) && embedder ? embedder.siteURL() : K.url);
K.origin = Date.now();
// Durations and frame times share the timer clock. The wall clock and
// user replacements of Date.now affect neither the origin nor the rate.
let originTicks = $.clockTicks();
K.now = () => ($.clockTicks() - originTicks) / 10;
K.baseURL = () => { const own = K.base || K.url; const b = G.document && $.query(G.document, 'base[href]', false); if (b && (!policies.length || baseAllowed(b, own))) try { return new URL($.attr(b, 'href'), own).href; } catch {} return own; };
class Window extends EventTarget { constructor() { illegal(); } }
tag(Window, 'Window');
Object.setPrototypeOf(G, Window.prototype);
// Isolated globals inherit from this window. Create its listener map before
// the first registration so a capture listener cannot shadow it on an overlay.
hide(G, LIST, new Map());
const WINDOW_EVENTS = ['afterprint', 'beforeprint', 'hashchange', 'popstate', 'beforeunload', 'unload', 'pagehide', 'pagereveal', 'pageshow', 'pageswap', 'message', 'messageerror', 'storage', 'unhandledrejection', 'rejectionhandled', 'online', 'offline', 'languagechange'];
onHandlers(G, [...ON, ...WINDOW_EVENTS]);
// With a touch screen, what it does has handlers too.
const touchHandlers = () => { for (const p of [G, Document.prototype, HTMLElement.prototype, SVGElement.prototype, MathMLElement.prototype]) onHandlers(p, ON_TOUCH); onHandlers(G, ['orientationchange']); };
onHandlers(G.HTMLBodyElement.prototype, WINDOW_EVENTS);
onHandlers(G.HTMLFrameSetElement.prototype, WINDOW_EVENTS);
// The VM checks these private live collections before entering a native
// DOM method. The collector compacts ranges and iterators in place
// after tracing their owning wrappers and any current selection.
// The flags after them say that an edit logs all changes, that an ID or a
// legend may matter to a custom form control, and whether any element has an
// XML namespace prefix. The last one is for registries that pages make.
// WATCH_RANGES and the like in ks_web.goose are the places in this list.
// K.directStyles has the names of computed styles that the host reads itself.
// Shared mixin templates close over different interfaces. Keep the original
// getters so native calls can check the receiver against the right one.
const elementGetters = C => ['firstElementChild', 'lastElementChild', 'childElementCount'].map(k => Object.getOwnPropertyDescriptor(C.prototype, k).get);
const siblingGetters = C => ['nextElementSibling', 'previousElementSibling'].map(k => Object.getOwnPropertyDescriptor(C.prototype, k).get);
const domWatch = K.domWatch = [
  observers, ranges, iterators, customs, !!treeState.editLog, !!treeState.faceReactions, !!treeState.prefixes,
  watches.flags, watches.names && watches.names.size > 0 ? [...watches.names] : null, -1,
  K.cssStylePropsProto, K.cssStyleProxy, K.cssCsElSym, CSSStyleDeclaration.prototype.getPropertyValue,
  NodeList.prototype, HTMLCollection.prototype, K.cssCsPeSym, 'before', 'after', K.domCacheSym, false,
  UP, ATTRS, ARIA_REFS, OWNER, THOST, !!K.scoped, Node.prototype, K.directStyles,
  ...elementGetters(Element), ...elementGetters(Document), ...elementGetters(DocumentFragment),
  ...siblingGetters(Element), ...siblingGetters(CharacterData),
];
watches.doms.add(domWatch);
let document = $.document();
K.document = document;
const roGetter = (n, get) => {
  const fn = function () { checkGlobal(this); return get(); };
  _defProp(fn, 'name', { value: 'get ' + n, configurable: true });
  givenBy.set(fn, get);
  return _defProp(G, n, { get: fn, configurable: true, enumerable: true });
};
const getter = (n, get, set) => {
  const gfn = function () { checkGlobal(this); return get(this); };
  _defProp(gfn, 'name', { value: 'get ' + n, configurable: true });
  if (!get.length) givenBy.set(gfn, get);
  const sfn = set ? function (v) { checkGlobal(this); set(v, this); } : function (v) { checkGlobal(this); _defProp(this == null ? G : this, n, { value: v, writable: true, enumerable: true, configurable: true }); };
  _defProp(sfn, 'name', { value: 'set ' + n, configurable: true });
  return _defProp(G, n, { get: gfn, set: sfn, configurable: true, enumerable: true });
};
const exposeEnum = (name, value) => _defProp(G, name, { value, writable: true, configurable: true, enumerable: true });
const selfOf = () => G;
let topOf = selfOf;
K.setTopGetter = fn => { topOf = fn; };
roGetter('window', selfOf);
// Pages read this one all the time. The engine knows it by its code, and then
// answers `document` and a plain createElement itself (Es.dom_doc_getter). So it
// has code of its own, and neither roGetter nor realmMembers makes it.
_defProp(G, 'document', { get: Object.getOwnPropertyDescriptor({ get document() {
  if (this === G || this === undefined || this === null) return document;
  // A window of the same tree, whose own getter says which one is there.
  if (weakGet(treeState.bindings, this)?.type === 'Window') return this.document;
  checkGlobal(this);
  return document;
} }, 'document').get, configurable: true, enumerable: true });
roGetter('top', () => topOf());
for (const n of ['self', 'frames', 'parent']) getter(n, selfOf);
// Elements are reachable from the global scope by id (and some by name).
const wpNamed = k => {
  if (typeof k !== 'string' || k === '' || !_hasOwn.call(G, 'document')) return null;
  const framed = K.frameCount() && K.frameElements().find(f => K.namesFrame(f, k));
  if (framed) return K.frameWindow(framed);
  if (!$.hasName(k)) return null;
  return $.byId(document, k) || $.query(document, `:is(form,img,embed,object)[name="${CSS.escape(k)}"]`, false);
};
const wpTarget = Object.create(EventTarget.prototype);
Object.defineProperty(wpTarget, Symbol.toStringTag, { value: 'WindowProperties', writable: false, enumerable: false, configurable: true });
let wpProxy;
wpProxy = new Proxy(wpTarget, Object.assign(Object.create(null), {
  getPrototypeOf() { return EventTarget.prototype; },
  setPrototypeOf(t, p) { return p === EventTarget.prototype; },
  isExtensible() { return true; },
  preventExtensions() { return false; },
  defineProperty() { return false; },
  deleteProperty() { return false; },
  ownKeys() { return [Symbol.toStringTag]; },
  getOwnPropertyDescriptor(t, k) {
    if (k === Symbol.toStringTag) return Reflect.getOwnPropertyDescriptor(t, k);
    if (typeof k !== 'string' || k in EventTarget.prototype) return undefined;
    const v = wpNamed(k);
    return v ? { value: v, writable: true, enumerable: false, configurable: true } : undefined;
  },
  has(t, k) {
    if (k === Symbol.toStringTag || k in EventTarget.prototype) return true;
    return typeof k === 'string' && wpNamed(k) !== null;
  },
  get(t, k, r) {
    if (k === Symbol.toStringTag || k in EventTarget.prototype) return Reflect.get(t, k, r);
    return typeof k === 'string' ? (wpNamed(k) ?? undefined) : undefined;
  },
  set(t, k, v, r) {
    if (r === wpProxy) {
      if (k === '__proto__') {
        if (v !== EventTarget.prototype) throw new TypeError('Cannot set prototype of WindowProperties');
        return true;
      }
      return false;
    }
    if (k === Symbol.toStringTag || k in EventTarget.prototype) return Reflect.set(EventTarget.prototype, k, v, r);
    if (r === null || (typeof r !== 'object' && typeof r !== 'function')) return false;
    const d = Reflect.getOwnPropertyDescriptor(r, k);
    if (d) {
      if ('get' in d || 'set' in d) return d.set ? (d.set.call(r, v), true) : false;
      if (!d.writable) return false;
      return Reflect.defineProperty(r, k, { value: v });
    }
    return Reflect.defineProperty(r, k, { value: v, writable: true, enumerable: true, configurable: true });
  },
}));
Object.setPrototypeOf(Window.prototype, wpProxy);
const vp = () => $.viewport();
let vpRv = -1, vpDimCache = null, vpInCache = null;
const vpDim = () => {
  if (K.inFrame) return $.viewport(false, 0);
  const rv = $.renderVersion(2);
  if (rv !== vpRv) { vpRv = rv; vpDimCache = null; vpInCache = null; }
  return vpDimCache || (vpDimCache = $.viewport(false, 0));
};
const vpIn = () => {
  if (K.inFrame) return $.viewport(true, 0);
  const rv = $.renderVersion(2);
  if (rv !== vpRv) { vpRv = rv; vpDimCache = null; vpInCache = null; }
  return vpInCache || (vpInCache = $.viewport(true, 0));
};
getter('innerWidth', () => vpIn()[0]); getter('innerHeight', () => vpIn()[1]); getter('outerWidth', () => vpDim()[0]); getter('outerHeight', () => vpDim()[1]);
getter('scrollX', () => vp()[2]); getter('scrollY', () => vp()[3]); getter('pageXOffset', () => vp()[2]); getter('pageYOffset', () => vp()[3]); getter('devicePixelRatio', () => vpDim()[4]);
// Where the window is on the screen is only ever what a controller says.
const windowX = () => K.emulated.place?.x ?? 0, windowY = () => K.emulated.place?.y ?? 0;
getter('screenX', windowX); getter('screenY', windowY); getter('screenLeft', windowX); getter('screenTop', windowY); getter('length', () => K.frameCount()); roGetter('closed', () => !!K.left || !!K.closing);
getter('event', () => K.currentEvent);
getter('origin', () => K.originHere());
const secureContext = () => {
  // The host knows all the pages above this one.
  if (K.secure !== undefined) return K.secure;
  if (embedder && !localPopup && !embedder.secureContext()) return false;
  let url = K.url;
  if (/^(about|blob|data):/.test(url)) {
    if (embedder) return embedder.secureContext();
    url = K.base || 'https:';
  }
  return /^(https|wss|file):|^http:\/\/(?:(?:[^/:]+\.)?localhost\.?|127(?:\.\d+){3}|\[::1\])(?:[:/]|$)/.test(url);
};
K.secureContext = secureContext;
roGetter('isSecureContext', secureContext);
roGetter('frameElement', () => (K.frameParent && !K.left && sameDomain(K.frameParent) ? K.frameParent.elementAt(K.framePlace) : null));
getter('opener', () => K.opener && !K.gone.has('opener') ?
  (localPopup && !popupOwner.left ? popupOwner.window() : windowFor('opener', K.opener)) : null);
let windowName = '', windowStatus = '';
// It outlives the document, so the host keeps it.
const nameWindow = name => {
  if (name === windowName) return;
  windowName = name;
  $.post('windowName', JSON.stringify({ name }));
};
K.windowName = () => windowName;
getter('name', () => windowName, v => { nameWindow(str(v)); });
getter('status', () => windowStatus, v => { windowStatus = str(v); });
const screenSize = () => {
  if (K.emulated.screen) return [K.emulated.screen.width, K.emulated.screen.height];
  return K.frameParent ? K.frameParent.screenSize() : vpDim();
};
K.screenSize = screenSize;
const screenObj = { get width() { return screenSize()[0]; }, get height() { return screenSize()[1]; }, get availWidth() { return screenSize()[0]; }, get availHeight() { return screenSize()[1]; }, colorDepth: 24, pixelDepth: 24, orientation: { type: 'landscape-primary', angle: 0, addEventListener() {} } };
getter('screen', () => screenObj);
// Page scale clips a smaller window out of the layout viewport. Keep it
// separate from devicePixelRatio and CSS pixels used by layout.
const visual = { x:0, y:0, scale:1 };
const visualViewportObj = new EventTarget();
getter('visualViewport', () => visualViewportObj);
// The console: what counts and times is kept here.
{
  // Wrap the native methods once per window. Mutating the shared console
  // would capture the previous frame's counters and timer callbacks.
  const c = own({}, G.console), say = {}, counts = new Map(), timers = new Map();
  expose('console', c);
  for (const k of ['count', 'timeEnd', 'log', 'warn']) { const f = c[k]; say[k] = (...a) => f.apply(c, a); }
  const named = l => (l === undefined ? 'default' : str(l));
  const took = l => { const ms = performance.now() - timers.get(l); return `${l}: ${ms >= 1000 ? (ms / 1000).toFixed(3) + ' s' : ms.toFixed(3).replace(/\.?0+$/, '') + ' ms'}`; };
  const taskRun = { run(f) { return f(); } }.run;
  const more = {
    count(label = undefined) { label = named(label); counts.set(label, (counts.get(label) || 0) + 1); say.count(`${label}: ${counts.get(label)}`); },
    countReset(label = undefined) { label = named(label); if (counts.has(label)) counts.set(label, 0); else say.warn(`Count for '${label}' does not exist`); },
    time(label = undefined) { label = named(label); if (timers.has(label)) say.warn(`Timer '${label}' already exists`); else timers.set(label, performance.now()); },
    timeLog(label = undefined, ...data) { label = named(label); if (timers.has(label)) say.log(took(label), ...data); else say.warn(`Timer '${label}' does not exist`); },
    timeEnd(label = undefined) { label = named(label); if (timers.has(label)) { say.timeEnd(took(label)); timers.delete(label); } else say.warn(`Timer '${label}' does not exist`); },
    timeStamp() {}, profile() {}, profileEnd() {},
    context() { return G.console; },
    createTask(name) { if (typeof name !== 'string' || !name) throw new TypeError('First argument must be a non-empty string.'); return { run: taskRun }; },
  };
  for (const k of Object.keys(more)) c[k] = more[k];
  if (K._prejit) K._prejit.push(c.createTask, taskRun);
  c.memory = { jsHeapSizeLimit: 2248146944, totalJSHeapSize: 10000000, usedJSHeapSize: 10000000 };
  for (const k of Object.getOwnPropertyNames(c)) Object.defineProperty(c, k, { enumerable: true });
  Object.setPrototypeOf(c, Object.create(Object.prototype));
  Object.defineProperty(c, Symbol.toStringTag, { value: 'console', configurable: true });
}
roGetter('crossOriginIsolated', () => !!K.crossOriginIsolated);
// A controller's list may have weights, as the header has: de-DE,de;q=0.9
const defaultLanguages = Object.freeze(['en-US']);
let languagesFor, languageList = defaultLanguages;
const navigatorLanguages = () => {
  const wanted = K.emulated.acceptLanguage;
  if (wanted !== languagesFor) {
    languagesFor = wanted;
    languageList = wanted ? Object.freeze(wanted.split(',').map(l => l.split(';')[0].trim())) : defaultLanguages;
  }
  return languageList;
};
class Navigator {
  constructor() { illegal(); }
  get userAgent() { if (!(this instanceof Navigator)) throw new TypeError('Illegal invocation'); return K.userAgent || 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/140.0.0.0 Safari/537.36'; }
  get appVersion() { if (!(this instanceof Navigator)) throw new TypeError('Illegal invocation'); return this.userAgent.slice(8); }
  get platform() { if (!(this instanceof Navigator)) throw new TypeError('Illegal invocation'); return 'Linux x86_64'; }
  get vendor() { if (!(this instanceof Navigator)) throw new TypeError('Illegal invocation'); return 'Google Inc.'; }
  get language() { if (!(this instanceof Navigator)) throw new TypeError('Illegal invocation'); return navigatorLanguages()[0]; }
  get languages() { if (!(this instanceof Navigator)) throw new TypeError('Illegal invocation'); return navigatorLanguages(); }
  get onLine() { if (!(this instanceof Navigator)) throw new TypeError('Illegal invocation'); return !K.offline; }
  get cookieEnabled() { if (!(this instanceof Navigator)) throw new TypeError('Illegal invocation'); return true; }
  get hardwareConcurrency() { if (!(this instanceof Navigator)) throw new TypeError('Illegal invocation'); return 4; }
  get maxTouchPoints() { if (!(this instanceof Navigator)) throw new TypeError('Illegal invocation'); return K.touchPoints || 0; }
  get webdriver() { if (!(this instanceof Navigator)) throw new TypeError('Illegal invocation'); return true; }
  get product() { if (!(this instanceof Navigator)) throw new TypeError('Illegal invocation'); return 'Gecko'; }
  get appName() { if (!(this instanceof Navigator)) throw new TypeError('Illegal invocation'); return 'Netscape'; }
  get appCodeName() { if (!(this instanceof Navigator)) throw new TypeError('Illegal invocation'); return 'Mozilla'; }
  get doNotTrack() { if (!(this instanceof Navigator)) throw new TypeError('Illegal invocation'); return null; }
  get clipboard() { if (!(this instanceof Navigator)) throw new TypeError('Illegal invocation'); return { writeText(t) { K.copied([['text/plain', str(t)]]); return Promise.resolve(); }, readText() { return Promise.resolve(K.clipText()); } }; }
  get permissions() { if (!(this instanceof Navigator)) throw new TypeError('Illegal invocation'); return { query() { return Promise.resolve({ state: 'prompt', addEventListener() {} }); } }; }
  sendBeacon(u, b = null) { if (!(this instanceof Navigator)) throw new TypeError('Illegal invocation'); need(1, arguments, "'sendBeacon' on 'Navigator'"); const url = resolveURL(usv(str(u))); if (!url || !/^https?$/.test(url.scheme)) throw new TypeError("Failed to execute 'sendBeacon' on 'Navigator': Beacons are only supported over HTTP(S)."); fetchAs('beacon', hrefOf(url), { method: 'POST', body: b, credentials: 'include', keepalive: true, ...(plainBeacon(b) ? { mode: 'no-cors' } : {}) }).catch(() => {}); return true; }
  vibrate() { if (!(this instanceof Navigator)) throw new TypeError('Illegal invocation'); return false; }
  javaEnabled() { if (!(this instanceof Navigator)) throw new TypeError('Illegal invocation'); return false; }
  get scheduling() { if (!(this instanceof Navigator)) throw new TypeError('Illegal invocation'); return inputScheduling; }
}
tag(Navigator, 'Navigator');
// Input comes as a task of its own, and what waits outside can't be seen here.
class Scheduling {
  constructor() { illegal(); }
  isInputPending(options = undefined) { if (!(this instanceof Scheduling)) throw new TypeError('Illegal invocation'); return false; }
}
tag(Scheduling, 'Scheduling');
const inputScheduling = Object.create(Scheduling.prototype);
// Another site has to agree first to a type that no form could send.
const plainBeacon = b => !(b instanceof Blob) || !b.type || /^(?:text\/plain|multipart\/form-data|application\/x-www-form-urlencoded)(?:;|$)/i.test(b.type);
const navigatorObj = Object.create(Navigator.prototype);
roGetter('navigator', () => navigatorObj);
getter('clientInformation', () => navigatorObj);
getter('trustedTypes', () => trustedTypes_);
Object.defineProperty(G, 'getSelection', { value: { getSelection() { if (this !== undefined && this !== null && this !== G && !(this instanceof Window)) throw new TypeError('Illegal invocation'); return theSelection; } }.getSelection, writable: true, configurable: true, enumerable: true });
const ANY_PSEUDO = /^(?:before|after|first-l(?:ine|etter)|marker|selection|target-text|search-text|spelling-error|grammar-error|placeholder|backdrop|file-selector-button|details-content|checkmark|picker-icon|column|scroll-marker(?:-group)?|scroll-button\([^()]*\)?|picker\(\s*select\s*\)?|highlight\(\s*-?(?:-|[a-z_]|\\[^\n]|[^\0-\x7f])(?:[-\w]|\\[^\n]|[^\0-\x7f])*\s*\)?|view-transition(?:-[a-z-]+\(\s*-?(?:-|[a-z_]|\\[^\n]|[^\0-\x7f])(?:[-\w]|\\[^\n]|[^\0-\x7f])*\s*\)?)?|cue(?:\(.*)?|-.*)$/i;
expose('getComputedStyle', function getComputedStyle(el, pseudo = null) {
  checkWindow(this);
  if (!$.isNode(el) || $.kind(el) !== 1) throw new TypeError("Failed to execute 'getComputedStyle' on 'Window': parameter 1 is not of type 'Element'.");
  if (!pseudo) return COMPUTED.style(el, '');
  const ps = str(pseudo);
  if (!ps || ps.charCodeAt(0) !== 58) return COMPUTED.style(el, '');
  const [, colons, name] = /^(:*)([^]*)$/.exec(ps);
  // Without colons it isn't taken for one, whatever it is.
  if (colons && !(colons === ':' ? /^(?:before|after|first-l(?:ine|etter))$/i : colons === '::' ? ANY_PSEUDO : /^$/).test(name)) return COMPUTED.nothing();
  if (!colons) return COMPUTED.style(el, '');
  // Only the pseudo-element name is ASCII case-insensitive.
  const pe = /^highlight\(/i.test(name) ? `highlight(${CSSV.idText(CSSV.tokenize(name)[0].a[0].v)})` : lc(name);
  if (pe.startsWith('view-transition')) { const n = vtStyleNode(el, name); if (n) return COMPUTED.style(n, ''); }
  return COMPUTED.style(el, pe);
});
Object.defineProperty(G, 'getComputedStyle', { enumerable: true });
$.lowerDOM(domWatch, Document.prototype.createElement, Node.prototype.appendChild,
  Element.prototype.append, Object.getOwnPropertyDescriptor(Node.prototype, 'textContent').set,
  Object.getOwnPropertyDescriptor(NodeList.prototype, 'length').get,
  Object.getOwnPropertyDescriptor(HTMLCollection.prototype, 'length').get,
  Element.prototype.setAttribute, Object.getOwnPropertyDescriptor(Element.prototype, 'className').set,
  Object.getOwnPropertyDescriptor(Element.prototype, 'id').set,
  Object.getOwnPropertyDescriptor(TypedArray.prototype, 'length').get,
  Object.getOwnPropertyDescriptor(G, 'document').get,
  Object.getOwnPropertyDescriptor(Node.prototype, 'firstChild').get,
  Object.getOwnPropertyDescriptor(Node.prototype, 'nodeType').get,
  Object.getOwnPropertyDescriptor(Node.prototype, 'nextSibling').get,
  Object.getOwnPropertyDescriptor(Node.prototype, 'parentNode').get,
  Object.getOwnPropertyDescriptor(Node.prototype, 'lastChild').get,
  Object.getOwnPropertyDescriptor(Node.prototype, 'previousSibling').get,
  Object.getOwnPropertyDescriptor(Element.prototype, 'shadowRoot').get,
  Object.getOwnPropertyDescriptor(Node.prototype, 'nodeName').get,
  Object.getOwnPropertyDescriptor(Element.prototype, 'tagName').get,
  Element.prototype.getAttribute,
  Element.prototype.hasAttribute,
  Object.getOwnPropertyDescriptor(Node.prototype, 'parentElement').get,
  Object.getOwnPropertyDescriptor(Element.prototype, 'localName').get,
  Object.getOwnPropertyDescriptor(Node.prototype, 'isConnected').get,
  Node.prototype.hasChildNodes,
  Object.getOwnPropertyDescriptor(Element.prototype, 'id').get,
  Object.getOwnPropertyDescriptor(Element.prototype, 'className').get,
  Object.getOwnPropertyDescriptor(Element.prototype, 'firstElementChild').get,
  Object.getOwnPropertyDescriptor(Element.prototype, 'lastElementChild').get,
  Object.getOwnPropertyDescriptor(Element.prototype, 'nextElementSibling').get,
  Object.getOwnPropertyDescriptor(Element.prototype, 'previousElementSibling').get,
  Object.getOwnPropertyDescriptor(Element.prototype, 'childElementCount').get,
  Object.getOwnPropertyDescriptor(Document.prototype, 'documentElement').get,
  Object.getOwnPropertyDescriptor(Document.prototype, 'body').get,
  G.getComputedStyle,
  CSSStyleDeclaration.prototype.getPropertyValue,
  Object.getOwnPropertyDescriptor(Node.prototype, 'childNodes').get,
  Object.getOwnPropertyDescriptor(Node.prototype, 'ownerDocument').get,
  Object.getOwnPropertyDescriptor(Element.prototype, 'attributes').get,
  Object.getOwnPropertyDescriptor(NamedNodeMap.prototype, 'length').get,
  Object.getOwnPropertyDescriptor(DOMTokenList.prototype, 'length').get,
  Document.prototype.getElementById,
  Element.prototype.removeAttribute,
  Element.prototype.setAttributeNS,
  Object.getOwnPropertyDescriptor(Document.prototype, 'head').get,
  Node.prototype.contains,
  Object.getOwnPropertyDescriptor(Node.prototype, 'nodeValue').get,
  Object.getOwnPropertyDescriptor(Node.prototype, 'textContent').get,
  Element.prototype.matches,
  Element.prototype.closest,
  Object.getOwnPropertyDescriptor(Element.prototype, 'assignedSlot').get,
  Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop').get,
  Object.getOwnPropertyDescriptor(Element.prototype, 'scrollLeft').get,
  Element.prototype.checkVisibility);
const raf = new Map(), rafOff = new Set();
let rafSeq = 0, presented = 1;
// A positive number identifies a completed frame with a successor due.
K.captureFrame = () => K.rafOn ? presented : 0;
// Async scripts of the parser that haven't arrived.
const awaitedScripts = new Set();
// Does something in the head keep the page from being shown yet?
const heldBack = () => {
  if (K.readyState === 'complete' || !document.head) return false;
  for (const n of $.kids(document.head, true)) {
    if ($.ns(n) !== 0 || !lc($.attr(n, 'blocking') || '').split(WS).includes('render')) continue;
    const t = $.name(n);
    if (t === 'script') { if (awaitedScripts.has(n) || lc($.attr(n, 'type') || '') === 'module') return true; continue; }
    if (t !== 'link' || K.readyState !== 'loading' || !lc($.attr(n, 'rel') || '').split(WS).includes('expect')) continue;
    const m = $.attr(n, 'media'), h = resolved($.attr(n, 'href') || '');
    if (m && !matchMedia(m).matches) continue;
    const at = h === null ? -1 : h.indexOf('#');
    if (at < 0 || h.slice(0, at) !== document.URL.split('#')[0]) continue;
    const id = fragmentId(h.slice(at + 1));
    if (id && !document.getElementById(id)) return true;
  }
  return false;
};
// A callback that queues the next frame has already spent part of the
// interval sampling styles and running script. Count that time once.
let inFrame = false, rafDue = 0;
// The first frame of a document: before anything else in it the page is told,
// and a transition from the page before takes hold.
const reveal = () => {
  K.revealed = true;
  K.lookForSwap(true);
  const from = K.inbound;
  K.inbound = null;
  if (K.left) return;
  const t = from ? vtArrive(from) : null;
  if (hasWinListener('pagereveal')) fire(G, new PageRevealEvent('pagereveal', { viewTransition:t }));
  $.checkpoint();
  if (t) { vtBegin(t); $.checkpoint(); }
};
const showFrame = () => {
  if (heldBack() || K.inbound && !K.parsed && K.now() < 4000) { setTimeout(showFrame, 8); return; }
  if (!K.revealed && !K.renderHeld && (K.inbound || K.readyState !== 'loading')) reveal();
  // While a view transition waits for the page, no frame is shown.
  if (K.renderHeld) return;
  K.rafOn = false;
  K.renderBegins?.();
  K.motionFrame();
  const t = motionNow();
  inFrame = true;
  try {
    K.flushAutofocus();
    if (openPickers.size) checkPickers();
    K.checkMedia();
    K.advanceScrolls(t);
    if (videoPresentations.size) presentVideos();
    if (fullJobs.length) fullFrame();
    const l = [...raf];
    raf.clear();
    rafOff.clear();
    for (const [id, f] of l) {
      if (rafOff.has(id)) continue;
      K.scriptTimed('user-callback', 'FrameRequestCallback', f, () => { try { f(t); } catch (e) { reportOf(f, e); } });
      $.checkpoint();
    }
    K.frame();
    if (vtRunning.size) K.transitionFrame();
    presented++;
  } finally { inFrame = false; K.renderEnds?.(); }
};
const scheduleFrame = () => {
  if (!K.rafOn) {
    K.rafOn = true;
    const now = K.now(), step = 1000 / 60;
    if (inFrame && rafDue > 0) rafDue = Math.max(now + 1, rafDue + step);
    else if (rafDue > 0 && now < rafDue + step) rafDue = Math.max(now + 1, rafDue + step);
    else rafDue = now + 1;
    setTimeout(showFrame, Math.max(1, Math.round(rafDue - now)));
  }
};
K.captureFlush = () => { for (let i = 0; i < 2 && K.rafOn; i++) showFrame(); $.scrollStates(); if (reels.length) runPictures(); };
exposeMethods({
  requestAnimationFrame(cb) {
    checkWindow(this);
    if (typeof cb !== 'function') throw new TypeError("Failed to execute 'requestAnimationFrame' on 'Window': parameter 1 is not of type 'Function'.");
    const id = ++rafSeq;
    raf.set(id, cb);
    scheduleFrame();
    return id;
  },
  cancelAnimationFrame(id) {
    checkWindow(this);
    need(1, arguments, "'cancelAnimationFrame'");
    id = toULong(id);
    raf.delete(id);
    rafOff.add(id);
  },
});
expose('reportError', function reportError(e) {
  checkWindow(this);
  if (!arguments.length) throw new TypeError('reportError requires an argument');
  (this && this !== G && keeperOf(this)?.report || report)(e, true);
});
// What postMessage of a window was asked: [origin, objects to move].
const postArgs = (args, what) => {
  need(1, args, "'postMessage' on 'Window'");
  let target = '/', transfer = [];
  const o = args[1], list = args[2];
  if (args.length >= 3 || (o !== undefined && o !== null && typeof o !== 'object' && typeof o !== 'function')) { target = usv(str(o)); transfer = transferList(list); }
  else if (o !== undefined && o !== null) { if (o.targetOrigin !== undefined) target = usv(str(o.targetOrigin)); transfer = transferList(o.transfer); }
  if (target !== '*' && target !== '/') { try { target = new URL(target).origin; } catch { fail('SyntaxError', `Failed to execute 'postMessage' on 'Window': Invalid target origin '${target}' in a call to 'postMessage'.`); } }
  return [target === '/' ? K.originHere() : target, transfer];
};
exposeEnum('postMessage', function postMessage(message, options = undefined) {
  checkWindow(this);
  const [target, transfer] = postArgs(arguments), source = $.incumbent(K.invokeListener), record = serialize(message, transfer, '', false, true), origin = K.originHere();
  // A saved window can outlive its document. Transfer the payload at
  // send time, but only a fully active target can receive the event.
  if (K.left) return;
  queueTask(function arrive() {
    // One that was told that it goes away gets it only if it stays after all.
    if (K.toldLeave) { K.toldLeave.late.push(arrive); return; }
    if (!K.left && (target === '*' || target === K.originHere())) deliver(G, record, { origin, source }, false, K.comparisonOrigin());
  }, 'postMessage');
});
const dialog = (kind, m, d) => { K.inputHeld?.(); const from = K.now(), v = $.dialog(kind, m, d); K.paused?.(K.now() - from); return v; };
// A document that goes away can't hold up the next one.
const mayAsk = () => K.may('modals') && !going();
exposeEnum('alert', function alert(m = undefined) { checkWindow(this); if (mayAsk()) dialog('alert', m === undefined ? '' : str(m), ''); });
exposeEnum('confirm', function confirm(m = undefined) { checkWindow(this); return mayAsk() && dialog('confirm', m === undefined ? '' : str(m), '') !== null; });
exposeEnum('prompt', function prompt(m = undefined, d = undefined) { checkWindow(this); return mayAsk() ? dialog('prompt', m === undefined ? '' : str(m), d === undefined ? '' : str(d)) : null; });
exposeEnum('print', function print() { checkGlobal(this); });
exposeEnum('stop', function stop() { checkGlobal(this); if (!going()) K.stopLoading(true); });
exposeEnum('focus', function focus() { checkGlobal(this); K.focusWindow(); });
exposeEnum('blur', function blur() { checkGlobal(this); });
K.closeTop = () => {
  if (K.frameParent) return K.frameParent.closeTop();
  // A script may close what a script opened, and a tab that never showed anything else.
  if (localPopup || K.opener || K.historyGroup.length === 1) K.closing = true;
  $.post('close', '{}');
};
exposeEnum('close', function close() {
  checkWindow(this);
  // A child can call its own close method with the popup as receiver.
  if (!K.frameParent || this === K.top()) K.closeTop();
});
// Another page's window, as far as a page in another process can see it.
const CROSS_SAFE = new Set(['window', 'self', 'frames', 'parent', 'top', 'location', 'closed', 'opener', 'close', 'focus', 'blur', 'postMessage', 'length', 'then', Symbol.toStringTag, Symbol.hasInstance]);
const mayNavigateTop = k => k.may('top-navigation') ||
  (k.may('top-navigation-by-user-activation') && k.userActive());
const checkRemoteNavigation = (id, u) => {
  const sibling = id.startsWith('sibling:');
  if (id.startsWith('popup:')) checkPopupNavigation(G);
  const caller = treeState.sandboxed && treeState.sandboxed.get($.incumbent(K.invokeListener));
  if (caller && caller !== K) {
    if (id === 'top' || id === 'parent' && K.frameParentIsTop) {
      if (!mayNavigateTop(caller)) fail('SecurityError', 'This sandboxed document cannot navigate the top window.');
    } else if (id === 'parent' || sibling || id === 'opener') {
      fail('SecurityError', 'This sandboxed document cannot navigate the target window.');
    }
  }
  if (K.sandbox) {
    if (id === 'top' || (id === 'parent' && K.frameParentIsTop)) {
      if (!mayNavigateTop(K)) {
        fail('SecurityError', 'The frame attempting navigation of the top-level window is sandboxed without allow-top-navigation.');
      }
    } else if (id === 'parent' || id === 'opener' || sibling) {
      fail('SecurityError', 'The frame attempting navigation is sandboxed.');
    }
  }
  // A page may lead the page around all others elsewhere, but not a frame
  // between, unless one further out is of its own origin.
  if (id === 'parent' && !K.frameParentIsTop && !G.location.ancestorOrigins.contains(K.originHere()))
    fail('SecurityError', `The current window does not have permission to navigate the target frame to '${str(u)}'.`);
};
const otherWindow = (id, url, w) => {
  const existing = !!w;
  const inside = id.startsWith('frame:'), nested = id.startsWith('nested:'), sibling = id.startsWith('sibling:');
  if (!w) w = {};
  Object.setPrototypeOf(w, Window.prototype);
  const tell = (type, data) => $.post('window', JSON.stringify({ to: id, type, ...data }));
  const go = (u, replace = false) => {
    checkRemoteNavigation(id, u);
    tell('navigate', { url: new URL(str(u), K.baseURL()).href, replace, userActivation: K.userActive() });
  };
  const deny = () => fail('SecurityError', `Blocked a frame with origin "${K.originHere()}" from accessing a cross-origin frame.`);
  // Whether it is known to be of another origin.
  const foreign = () => inside || sibling || nested || id === 'parent' || id === 'top';
  const loc = new Proxy({
    get href() {
      if (foreign()) fail('SecurityError', 'Cannot read the location of a cross-origin frame');
      return url;
    },
    set href(v) { go(v); }, get assign() { return foreign() ? deny() : v => go(v); }, replace(v) { go(v, true); },
    get reload() { return foreign() ? deny() : () => tell('reload'); }, toString() { return this.href; },
  }, {
    get(t, k, r) {
      if (k === 'href' || k === 'assign' || k === 'replace' || k === 'reload' || k === 'toString' || k === 'valueOf' || typeof k === 'symbol') return Reflect.get(t, k, r);
      deny();
    },
    set(t, k, v, r) {
      if (k === 'href') { go(v); return true; }
      deny();
    },
  });
  Object.defineProperties(w, {
    location: { get: () => loc, set: go, configurable: true }, closed: { get: () => K.gone.has(id), configurable: true }, opener: { value: id === 'top' && K.topHasOpener ? windowFor('top-opener', '') : inside || nested || sibling || /^(opener|parent|top|top-opener)$/.test(id) ? null : G, writable: true, configurable: true },
    close: { value() {
      // A sandbox decides about the page around it as for its navigation.
      const around = id === 'top' || id === 'parent';
      if (around && (K.sandbox && !K.may('top-navigation') || !K.topHasOpener || id === 'parent' && !K.frameParentIsTop)) return;
      K.gone.add(id);
      tell('close');
    } }, focus: { value() {} }, blur: { value() {} },
    length: { get: () => K.remoteLength(id), configurable: true },
    postMessage: { value(message, options) {
      const [target, transfer] = postArgs(arguments);
      const payload = { data: wire(serialize(message, transfer, "'postMessage' on 'Window'", false, false, false)), origin: K.originHere(), targetOrigin: target };
      if (payload.origin === 'null') payload.opaqueId = K.comparisonOrigin().key;
      const sender = inside && K.nestedSender(id, $.incumbent());
      const send = () => sender ? sender.messageParent(payload) : tell('message', payload);
      if (K.leaving) send();
      else queueTask(send, 'postMessage');
    } },
  });
  // A sibling behind a remote parent has no local DOM owner. Resolve
  // its relation on each access, including after either frame navigates.
  let owner;
  const siblingOwner = () => {
    const tag = K.ask('siblingOwner', {id});
    if (tag === null) return null;
    if (tag !== 'iframe' && tag !== 'frame') deny();
    if (!owner) {
      let cls = G.HTMLIFrameElement;
      if (tag === 'frame') cls = G.HTMLFrameElement;
      const name = tag.toUpperCase();
      owner = new Proxy(Object.create(cls.prototype), {
        get(t, key) {
          if (key === 'constructor') return cls;
          if (key === 'localName') return tag;
          if (key === 'tagName' || key === 'nodeName') return name;
          if (key === 'contentWindow') return proxy;
          deny();
        },
        set: deny, defineProperty: deny, deleteProperty: deny,
      });
    }
    return owner;
  };
  const proxy = existing ? w : new Proxy(w, {
    get(t, k) {
      if (typeof k === 'string' && /^\d+$/.test(k)) return K.remoteIndex(id, Number(k));
      if (k === 'frameElement' && sibling) return siblingOwner();
      if (CROSS_SAFE.has(k)) return Reflect.get(t, k, t);
      deny();
    },
    set(t, k, v) {
      if (k === 'location') { go(v); return true; }
      deny();
    },
    getOwnPropertyDescriptor(t, k) {
      if (CROSS_SAFE.has(k)) return Reflect.getOwnPropertyDescriptor(t, k);
      deny();
    },
    defineProperty: deny,
    deleteProperty: deny,
  });
  for (const n of ['window', 'self', 'frames', 'parent', 'top']) Object.defineProperty(w, n, {
    configurable: true,
    get() {
      if (n === 'top') return inside || nested || sibling ? K.top() : windowFor('top', '');
      if (n !== 'parent') return proxy;
      if (nested) return K.outerParent(id);
      if (sibling) return G.parent;
      return inside ? G : id === 'parent' ? windowFor('top', '') : proxy;
    },
  });
  if (existing) {
    Object.defineProperty(w, Symbol.toStringTag, { value: 'Window', configurable: true });
    Object.setPrototypeOf(w, new Proxy(Object.create(null), {
      get(t, k) {
        if (typeof k === 'string' && /^\d+$/.test(k)) return K.remoteIndex(id, Number(k));
        if (CROSS_SAFE.has(k)) return undefined;
        deny();
      },
      set: deny,
      has(t, k) { return CROSS_SAFE.has(k) || (typeof k === 'string' && /^\d+$/.test(k)); },
    }));
  }
  return proxy;
};
K.gone = new Set(); // windows that have closed
const windows = new Map();
const windowFor = (id, url, w) => { if (w || !windows.has(id)) windows.set(id, otherWindow(id, url, w)); return windows.get(id); };
const windowNamed = id => {
  if (id === 'parent' && K.inFrame) return G.parent;
  const f = id.startsWith('frame:') && K.frameElement(Number(id.slice(6)));
  return f ? K.frameWindow(f) : windowFor(id, '');
};
const popupPlaces = new Map();
// The page's own document makes the places for the windows that its frames
// open too, so that they stay when such a frame goes.
const popupOwners = Object.create(null); // no methods that a page can replace
const popupWindows = Object.create(null);
K.popupOwner = slot => popupOwners[slot];
K.placePopup = owner => {
  const [slot, win] = $.place();
  popupOwners[slot] = owner;
  popupWindows[slot] = win;
  K.realms = K.docs = true;
  return { slot, win, make:(w, h) => $.realm(slot, w || G.innerWidth, h || G.innerHeight), gone:() => { delete popupOwners[slot]; delete popupWindows[slot]; } };
};
K.placesPopups = () => !embedder && !K.inFrame;
const popupOwner = embedder?.popupOwner($.embedder()[1]);
const localPopup = !!popupOwner;
// The page around this document, if scripts here can reach all the way up.
const popupPlacer = () => {
  let k = K;
  while (k.frameParent && !k.left && k.frameParent.originHere() === K.originHere()) k = k.frameParent;
  return k.placesPopups() ? k : null;
};
// A remote WindowProxy rejects even a private symbol lookup. Only
// windows still registered in a local slot can have a keeper here.
const popupKeeper = id => {
  for (const p of popupPlaces.values()) if (p.id === id) return keeperOf(windows.get(id));
  return null;
};
const dropPopup = (slot, w) => {
  keeperOf(w)?.leave?.(true);
  $.realmGone(slot); // its things move out of the window, which stays in use
  $.wipe(w);
  $.realmGone(slot, true);
};
K.windowEvent = m => {
  if (m.type === 'navigationEnded') {
    if (K.navigating === m.serial) K.navigating = false;
    return;
  }
  if (m.from && (m.type === 'remote' || m.type === 'closed')) {
    for (const [slot,{id,gone}] of popupPlaces) if (id === m.from) {
      const w = windows.get(id);
      dropPopup(slot,w);
      windowFor(id,m.url || '',w);
      popupPlaces.delete(slot);
      gone();
      break;
    }
  }
  // The document that opened it is gone, so this one takes it down.
  if (m.place && popupWindows[m.place]) {
    const w = popupWindows[m.place];
    dropPopup(m.place,w);
    windowFor(m.from, m.url || '', w);
    delete popupOwners[m.place]; delete popupWindows[m.place];
  }
  if (m.type === 'closing') {
    const k = m.from && popupKeeper(m.from);
    if (k) k.closing = true; else K.gone.add(m.from);
  } else if (m.type === 'closed') { if (m.from) { K.gone.add(m.from); windows.delete(m.from); } }
  else if (m.type === 'fragment' && m.url.split('#')[0] === K.url.split('#')[0]) hashTo(m.url,m.replace,null,false,true);
  else if (m.type === 'message' && (m.targetOrigin === '*' || m.targetOrigin === K.originHere())) {
    const ev = { origin: usv(m.origin), source: m.from ? windowNamed(m.from) : null };
    queueTask(() => {
      const record = unwire(m.data), sender = originRecord(m.origin, m.opaqueId);
      // A module is tied to its agent cluster, even inside another object.
      if (m.differentCluster && record.list.some(e => e[0] === 'X' && e[1] === 'WasmModule')) {
        const error = new MessageEvent('messageerror', ev);
        hide(error, MESSAGE_ORIGIN, sender);
        fire(G, error);
      } else deliver(G, record, ev, false, sender);
    }, 'postMessage');
  }
};
let windowSeq = 0;
const named = new Map();
const windowOpen = (u, t, f) => {
  let url;
  try { url = u === undefined || str(u) === '' ? 'about:blank' : new URL(str(u), entryBase()).href; } catch { fail('SyntaxError', `Failed to execute 'open' on 'Window': Unable to open a window with invalid URL '${u}'.`); }
  return openWindow(url, t === undefined ? '_blank' : str(t), f);
};
exposeEnum('open', function open(u = undefined, t = undefined, f = undefined) {
  checkWindow(this);
  return windowOpen(u, t, f);
});
// The window that has the name, which this one opened.
const openedAs = t => {
  const w = windows.get(named.get(t));
  if (w && !w.closed) return w;
  return null;
};
// A local realm can still be inaccessible after a document.domain change.
const localAncestor = t => {
  if (K.left || !K.inFrame) return null;
  let k = K.frameParent;
  if (t === '_top') {
    while (k && !k.left && k.inFrame) k = k.frameParent;
  }
  if (!k || k.left || !sameDomain(k)) return null;
  if (K.sandbox && (k.inFrame || !mayNavigateTop(K))) return null;
  return k;
};
// Popups that open popups would go on until there is no memory for any page.
const POPUP_CHAIN = 20;
// `by` is the link or form that asks for it, and `sent` what comes along.
const openWindow = (url, t, f, by = null, sent = null, user = false, entries = null) => {
  const noopener = by ? opensAlone(by, t) : /\bno(opener|referrer)\b/.test(str(f === undefined ? '' : f));
  const policy = by ? linkPolicy(by) : f !== undefined && /\bnoreferrer\b/.test(str(f)) ? 'no-referrer' : undefined;
  if (t === '_self' || (!K.inFrame && (t === '_top' || t === '_parent'))) {
    if (entries) K.navigateTarget(url, sent, by, user, entries);
    else goTo(url, !!sent?.replace, by, user, true);
    return G;
  }
  if (K.inFrame && K.sandbox && (t === '_top' || t === '_parent') &&
      (!mayNavigateTop(K) || t === '_parent' && G.parent !== G.top)) return null;
  // Local targets own the navigate event. Remote targets receive the
  // request through the host, never a DOM node or a script to evaluate.
  const target = (w, id, k) => {
    if (K.left || !w || w.closed) return null;
    if (k) k.navigateTarget(url, sent, by, user, entries);
    else {
      if (url.startsWith('javascript:')) return null;
      checkRemoteNavigation(id, url);
      plannedForms.delete(t);
      $.post('window', JSON.stringify({ to:id, type:'navigate', url, ...sent, policy, userActivation:K.userActive() }));
    }
    return w;
  };
  if (t === '_top' || t === '_parent') {
    const id = t.slice(1);
    return target(G[id], id, localAncestor(t));
  }
  const near = windowNear(t);
  if (near === K) { if (url !== 'about:blank') goTo(url,false,null,false,true); return G; }
  if (near) { if (url !== 'about:blank') near.navigateTarget(url, null, null, false, null); return near.window(); }
  const known = openedAs(t);
  if (known) {
    if (url === 'about:blank' && !by) return known;
    const id = named.get(t);
    return target(known, id, popupKeeper(id));
  }
  let holder = K;
  if (!K.sandbox) while (holder && (holder.left || !holder.frameNamed(t))) holder = holder.frameParent;
  if (holder?.frameNamed(t, url, sent, by, user, entries)) return holder.frameWindow(holder.frameNamed(t));
  if (!K.may('popups') || going()) return null;
  const gesture = K.userActive();
  if (!gesture && K.popupChain >= POPUP_CHAIN) return null;
  // A new named window has no document to cancel an earlier form for it.
  if (t && lc(t) !== '_blank' && !url.startsWith('javascript:')) plannedForms.delete(t);
  // Features with a size ask for a window apart, of that size.
  let size = null;
  if (f !== undefined) {
    const want = k => { const m = new RegExp(`(?:^|[\\s,])(?:inner)?${k}\\s*=\\s*(\\d+)`, 'i').exec(str(f)); return m && +m[1] > 0 ? Math.min(1e4, Math.max(100, +m[1])) : 0; };
    const w = want('width'), h = want('height');
    if (w || h) size = [w || G.innerWidth, h || G.innerHeight];
  }
  const id = `popup:${++windowSeq}`;
  if (t !== '_blank' && t !== '' && !noopener) named.set(t, id);
  // A same-origin auxiliary window shares JavaScript objects with the
  // opener. Reserve a place before returning so even the initial blank
  // document is synchronously accessible. The host checks the final URL.
  let slot = 0, win, made;
  const initialURL = isBlank(url) || url.startsWith('javascript:');
  const cspSandboxed = policies.some(p => !p.report && p.said.has('sandbox'));
  const escapeSandbox = K.may('popups-to-escape-sandbox') && !cspSandboxed;
  const placer = noopener ? null : popupPlacer();
  if (placer && (!K.sandbox || escapeSandbox) &&
      ((/^https?:/.test(K.url) && (initialURL || escapeSandbox || new URL(url).origin === K.originHere())) ||
       (/^about:(?:blank|srcdoc)(?:#|$)/.test(K.url) && (initialURL || escapeSandbox)))) {
    made = placer.placePopup(K);
    ({slot, win} = made);
    windows.set(id,win);
    popupPlaces.set(slot,{id, gone:made.gone});
    K.realms = K.docs = true;
  }
  K.consumeActivation();
  $.post('open', JSON.stringify({ url: slot && !isBlank(url) && initialURL ? 'about:blank' : url, id: noopener ? 0 : windowSeq, noopener, place:slot, size, ...sent, ...(by ? {link:true} : {}), policy, gesture, features:f === undefined ? '' : str(f), ...(lc(t) !== '_blank' && t !== '' ? { name:t } : {}), ...askedBy(true) }));
  if (slot) {
    const inner = made.make(size?.[0], size?.[1]);
    inner.start(isBlank(url) ? url : 'about:blank','',{opener:K.url,popupChain:gesture ? 0 : K.popupChain + 1,csp:K.policyList(),...(lc(t) !== '_blank' ? { windowName:t } : {}),tabHistory:K.tabHistory,referrer:/^https?:/.test(K.url) ? K.url : ''});
    inner.boot();
    inner.readyState = 'complete';
    const starts = K.starts?.popup;
    if (starts) $.startWith(slot, { ...starts, popup: starts });
    if (url.startsWith('javascript:')) { const code = K.scriptURLAllowed(url, by); if (code !== null) inner.runURL(code, true); }
    return win;
  }
  return noopener ? null : windowFor(id, url);
};
const opensAlone = (n, t) => { const rel = $.attr(n, 'rel') || ''; return /\bno(?:opener|referrer)\b/i.test(rel) || lc(t) === '_blank' && !/\bopener\b/i.test(rel); };
expose('moveTo', () => {});
for (const [name, by] of [['scrollTo', false], ['scroll', false], ['scrollBy', true]]) exposeEnum(name, { [name](...a) { if (this != null && !isGlobal(this)) return Promise.reject(new TypeError('Illegal invocation')); return K.scrolls(a, by); } }[name]);
const MQL_LAST = $.symbol('mql last');
const MQL_BORN = $.symbol('mql born');
let mediaBorn = 0;
const mediaLists = new Set();
K.checkMedia = () => {
  if (K.left) return;
  imagesFit();
  for (const mql of [...mediaLists].sort((a, b) => a[MQL_BORN] - b[MQL_BORN])) {
    if (!listOf(mql, 'change').length) { mediaLists.delete(mql); continue; }
    const now = $.media(mql.media);
    if (now !== mql[MQL_LAST]) {
      mql[MQL_LAST] = now;
      fire(mql, new MediaQueryListEvent('change', { media: mql.media, matches: now }));
    }
  }
  K.checkChildMedia?.();
};
K.scheduleMediaCheck = () => { if (!K.left) scheduleFrame(); };
const MQL_MEDIA = $.symbol('mql media');
const mqlBrand = o => { if (!o || !(MQL_MEDIA in o)) throw new TypeError("Illegal invocation"); return o; };
class MediaQueryList extends EventTarget {
  constructor() { illegal(); }
  get media() { return mqlBrand(this)[MQL_MEDIA]; }
  get matches() { return $.media(mqlBrand(this)[MQL_MEDIA]); }
  addEventListener(type, cb, opts) {
    mqlBrand(this);
    super.addEventListener(type, cb, opts);
    if (str(type) === 'change' && listOf(this, 'change').length) mediaLists.add(this);
  }
  addListener(f) { mqlBrand(this); need(1, arguments, "'addListener' on 'MediaQueryList'"); if (typeof f === 'function') this.addEventListener('change', f); }
  removeListener(f) { mqlBrand(this); need(1, arguments, "'removeListener' on 'MediaQueryList'"); if (typeof f === 'function') this.removeEventListener('change', f); }
}
const makeMQL = q => {
  const o = Object.create(MediaQueryList.prototype);
  const text = K.mediaText ? K.mediaText(q) : q;
  hide(o, MQL_MEDIA, text);
  hide(o, MQL_LAST, $.media(text));
  hide(o, MQL_BORN, mediaBorn++);
  return o;
};
onHandlers(MediaQueryList.prototype, ['change']);
{
  const desc = Object.getOwnPropertyDescriptor(MediaQueryList.prototype, 'onchange');
  Object.defineProperty(MediaQueryList.prototype, 'onchange', {
    configurable: true, enumerable: true,
    get: desc.get,
    set(v) { desc.set.call(this, v); if (listOf(this, 'change').length) mediaLists.add(this); },
  });
}
tag(MediaQueryList, 'MediaQueryList');
exposeEnum('matchMedia', function matchMedia(q) { checkGlobal(this); need(1, arguments, "'matchMedia' on 'Window'"); return makeMQL(str(q)); });
const CSS = { escape(s) { need(1, arguments, "'escape' on 'CSS'"); s = str(s); let o = ''; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if (c === 0) o += '�'; else if ((c >= 1 && c <= 31) || c === 127 || (i === 0 && c >= 48 && c <= 57) || (i === 1 && c >= 48 && c <= 57 && s[0] === '-')) o += '\\' + c.toString(16) + ' '; else if (i === 0 && c === 45 && s.length === 1) o += '\\-'; else if (c >= 128 || c === 45 || c === 95 || (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122)) o += s[i]; else o += '\\' + s[i]; } return o; }, supports(p, v) { need(1, arguments, "'supports' on 'CSS'"); if (arguments.length < 2) return supportsText(str(p)); p = str(p); v = str(v); if (!p.startsWith('--')) p = lc(p); if (p === 'size' || p === 'page-orientation') return /^\s*(auto|upright|initial|inherit|unset|revert|revert-layer)\s*$/i.test(v); return CSSP.parse(p, v) !== null && !/!\s*important\s*$/i.test(v); } };
Object.assign(CSS, CSSFACTORIES);
CSS.registerProperty = function registerProperty(o) {
  need(1, arguments, "'registerProperty' on 'CSS'");
  const F = "Failed to execute 'registerProperty' on 'CSS': ";
  if (o === null || typeof o !== 'object') throw new TypeError(F + "The provided value is not of type 'PropertyDefinition'.");
  if (o.name === undefined) throw new TypeError(F + "Failed to read the 'name' property from 'PropertyDefinition': Required member is undefined.");
  const name = str(o.name), syntax = o.syntax === undefined ? '*' : propertySyntax(str(o.syntax)), init = o.initialValue === undefined ? null : str(o.initialValue);
  if (!name.startsWith('--')) fail('SyntaxError', F + 'Custom property names must start with \'--\'.');
  if ($.registered(name) !== null && registeredHere.has(name)) fail('InvalidModificationError', F + 'The name provided has already been registered.');
  if (syntax === null) fail('SyntaxError', F + 'The syntax provided is not a valid custom property syntax.');
  if (init !== null && !initialFits(syntax, init)) fail('SyntaxError', F + 'The initial value provided does not parse for the given syntax, or is not computationally independent.');
  registeredHere.add(name);
  $.registered(name, syntax, o.inherits === undefined || !!o.inherits, init === null ? null : CSSP.trimCSSWhitespace(init));
};
const registeredHere = new Set();
Object.defineProperty(CSS, Symbol.toStringTag, { value: 'CSS', configurable: true });
expose('CSS', CSS);
const PARSER_URL = $.symbol('parser url');
class DOMParser {
  constructor() { hide(this, PARSER_URL, () => K.url); }
  parseFromString(s, t) {
    if (!this || !this[PARSER_URL]) throw new TypeError('Illegal invocation');
    need(2, arguments, "'parseFromString' on 'DOMParser'");
    if (K.typesNeeded) s = K.compliant('TrustedHTML', s, 'DOMParser parseFromString');
    s = usv(s); t = str(t);
    const url = this[PARSER_URL]();
    if (t === 'text/html') return htmlDocument(s, url);
    if (!/^(text\/xml|application\/xml|application\/xhtml\+xml|image\/svg\+xml)$/.test(t)) throw new TypeError(`Failed to execute 'parseFromString' on 'DOMParser': The provided value '${t}' is not a valid enum value of type SupportedType.`);
    return xmlDocument(s, t, url);
  }
}
tag(DOMParser, 'DOMParser');
$.proto('DOMParser', DOMParser.prototype, DOMParser);
class XMLSerializer {
  constructor() { weakSet(treeState.liveBrands, this, 'XMLSerializer'); }
  serializeToString(n) {
    if (weakGet(treeState.liveBrands, this) !== 'XMLSerializer') throw new TypeError('Illegal invocation');
    need(1, arguments, "'serializeToString' on 'XMLSerializer'");
    if (!$.isNode(n)) throw new TypeError("Failed to execute 'serializeToString' on 'XMLSerializer': parameter 1 is not of type 'Node'.");
    return xmlOf(n);
  }
}
tag(XMLSerializer, 'XMLSerializer');
roGetter('customElements', () => defaultRegistry);
class Worklet {
  constructor() { illegal(); }
  addModule(moduleURL, options = undefined) {
    if (weakGet(treeState.liveBrands, this) !== 'Worklet') return Promise.reject(new TypeError('Illegal invocation'));
    try {
      need(1, arguments, "'addModule' on 'Worklet'");
      usv(moduleURL);
      if (options !== undefined && options !== null) {
        if (typeof options !== 'object' && typeof options !== 'function') throw new TypeError("Failed to execute 'addModule' on 'Worklet': The provided value is not of type 'WorkletOptions'.");
        if (options.credentials !== undefined && !['omit', 'same-origin', 'include'].includes(str(options.credentials))) throw new TypeError("Failed to execute 'addModule' on 'Worklet': Invalid credentials value.");
      }
      return Promise.reject(new DOMException('Worklet modules are not supported in this context.', 'NotSupportedError'));
    } catch (e) { return Promise.reject(e); }
  }
}
tag(Worklet, 'Worklet');
const ctorFor = (name, as, make) => {
  const f = function (...a) {
    if (!new.target) throw new TypeError(`Failed to construct '${as}': Please use the 'new' operator, this DOM object constructor cannot be called as a function.`);
    const o = make(...a);
    const p = new.target.prototype;
    if (p !== null && (typeof p === 'object' || typeof p === 'function')) Object.setPrototypeOf(o, p);
    return o;
  };
  Object.defineProperty(f, 'prototype', { value: G[name].prototype, writable: false, enumerable: false, configurable: false });
  Object.defineProperty(f, 'name', { value: as, configurable: true });
  Object.defineProperty(f, 'length', { value: 0, configurable: true });
  return f;
};
expose('Image', ctorFor('HTMLImageElement', 'Image', (w, h) => { const i = document.createElement('img'); if (w !== undefined) i.width = w; if (h !== undefined) i.height = h; return i; }));
expose('Option', ctorFor('HTMLOptionElement', 'Option', (t, v, d, s) => { const o = document.createElement('option'); if (t !== undefined) o.textContent = t; if (v !== undefined) o.value = v; if (d) o.defaultSelected = true; const st = $.state(o); $.setState(o, s ? st | 4 : st & ~4); return o; }));
expose('Audio', ctorFor('HTMLAudioElement', 'Audio', s => { const a = document.createElement('audio'); $.setAttr(a, 'preload', 'auto'); if (s !== undefined) a.setAttribute('src', str(s)); return a; }));

// ------------------------------------------------- storage and cookies
// A store takes as many characters as in Chromium, in keys and values. `used` counts them.
const STORE_MOST = 5 * 1024 * 1024;
const storeMore = (m, k, v) => v.length + (m.has(k) ? -m.get(k).length : k.length);
const storeSet = (m, k, v) => { m.used += storeMore(m, k, v); m.set(k, v); };
const storeDelete = (m, k) => { if (!m.has(k)) return false; m.used -= k.length + m.get(k).length; return m.delete(k); };
const storeClear = m => { m.clear(); m.used = 0; };
const storageObjects = [];
const makeStorage = kind => {
  const own = localPopup && kind === 'sessionStorage' ? popupOwner.stores[kind] : null;
  const m = own ? new Map(own) : embedder ? embedder.stores[kind] : new Map();
  if (own || !embedder) m.used = own ? own.used : 0;
  K.stores[kind] = m;
  const api = Object.create(Storage.prototype);
  const proxy = new Proxy(api, Object.assign(Object.create(null), {
    get: (t, k, r) => (typeof k === 'symbol' || k in t ? Reflect.get(t, k, r) : m.has(k) ? m.get(k) : undefined),
    set: (t, k, v, r) => { if (typeof k === 'symbol') return Reflect.set(t, k, v, r); t.setItem(k, v); return true; },
    has: (t, k) => k in t || (typeof k === 'string' && m.has(k)),
    deleteProperty: (t, k) => { if (typeof k === 'symbol') return Reflect.deleteProperty(t, k); t.removeItem(k); return true; },
    defineProperty: (t, k, d) => { if (typeof k === 'symbol') return Reflect.defineProperty(t, k, d); if ('get' in d || 'set' in d) return false; t.setItem(k, d.value); return true; },
    ownKeys: t => [...m.keys(), ...Reflect.ownKeys(t)],
    getOwnPropertyDescriptor: (t, k) => (typeof k === 'symbol' ? Reflect.getOwnPropertyDescriptor(t, k) : m.has(k) ? { value: m.get(k), enumerable: true, configurable: true, writable: true } : undefined),
  }));
  storageObjects.push({ api, proxy, kind, m });
  return proxy;
};
const checkStorage = t => {
  const store = weakGet(treeState.storage, t);
  if (!store) throw new TypeError('Illegal invocation');
  return store.m;
};
const saveStorage = (t, key, value) => { const {kind} = weakGet(treeState.storage, t); $.post('storage', JSON.stringify({ kind, key, value })); };
class Storage {
  constructor() { illegal(); }
  get length() { return checkStorage(this).size; }
  key(i) { const m = checkStorage(this); need(1, arguments, "'key' on 'Storage'"); return [...m.keys()][toULong(i)] ?? null; }
  getItem(k) { const m = checkStorage(this); need(1, arguments, "'getItem' on 'Storage'"); k = str(k); return m.has(k) ? m.get(k) : null; }
  setItem(k, v) {
    const m = checkStorage(this);
    need(2, arguments, "'setItem' on 'Storage'");
    k = str(k); v = str(v);
    if (m.get(k) === v) return;
    const more = storeMore(m, k, v);
    if (more > 0 && m.used + more > STORE_MOST) fail('QuotaExceededError', `Failed to execute 'setItem' on 'Storage': Setting the value of '${k}' exceeded the quota.`);
    storeSet(m, k, v);
    saveStorage(this, k, v);
  }
  removeItem(k) { const m = checkStorage(this); need(1, arguments, "'removeItem' on 'Storage'"); k = str(k); if (storeDelete(m, k)) saveStorage(this, k, null); }
  clear() { const m = checkStorage(this); if (m.size) { storeClear(m); saveStorage(this, null, null); } }
}
K.storageNow = ({kind, key, oldValue, newValue, url, apply, entries}) => {
  if (apply) {
    const items = K.stores[kind];
    if (entries) {
      storeClear(items);
      for (const [k,v] of entries) storeSet(items, k, v);
    } else if (key === null) storeClear(items);
    else if (newValue === null) storeDelete(items, key);
    else storeSet(items, key, newValue);
  }
  if (url) G.dispatchEvent(new StorageEvent('storage', {key, oldValue, newValue, url, storageArea:G[kind]}));
};
tag(Storage, 'Storage');
K.stores = {};
expose('localStorage', makeStorage('localStorage')); expose('sessionStorage', makeStorage('sessionStorage'));
let cookies = new Map();
K.cookieGet = () => [...cookies].map(([k, v]) => (k ? k + '=' + v : v)).join('; ');
K.cookiesNow = list => { cookies = new Map(list); };
K.cookies = () => cookies;
K.cookieSet = s => {
  if (/[\0-\x08\x0a-\x1f\x7f]/.test(s)) return;
  const [pair, ...attrs] = s.split(';');
  const i = pair.indexOf('='), k = (i < 0 ? '' : pair.slice(0, i)).trim(), v = (i < 0 ? pair : pair.slice(i + 1)).trim();
  let gone = false;
  for (const a of attrs) { const [n, x = ''] = a.split('='); const an = lc(n.trim()); if (an === 'max-age' && +x <= 0) gone = true; if (an === 'expires' && Date.parse(x) < Date.now()) gone = true; if (an === 'httponly') return; }
  if (!k && !v && !gone) return;
  if (gone) cookies.delete(k); else cookies.set(k, v);
  $.post('cookie', JSON.stringify({ url: K.url, cookie: s }));
};

// --------------------------------------------------- location, history
// Prefer the shorter refresh, replacing an equal delay with the newer
// directive. Resolve its URL now and count down once loading completes.
let refreshTask = null;
const cancelRefresh = () => {
  if (refreshTask?.timer != null) clearTimeout(refreshTask.timer);
  refreshTask = null;
};
const armRefresh = () => {
  const task = refreshTask;
  if (!task || task.timer != null || task.seconds > 2147483) return;
  task.timer = setTimeout(() => {
    if (task !== refreshTask || K.left) return;
    if (task.url === K.url && K.navigate) K.navigate({url:K.url,type:'reload'});
    else if (task.url !== K.url && task.url.includes('#') && task.url.split('#')[0] === K.url.split('#')[0]) hashTo(task.url, task.seconds <= 1, null, false, true);
    else navigate(task.url, { replace:task.seconds <= 1, reason:task.reason });
  }, task.seconds * 1000);
};
const scheduleRefresh = (input, reason) => {
  if (!input || K.left || K.sandbox && !K.sandbox.includes('allow-scripts')) return;
  const time = /^[\t\n\f\r ]*([0-9]+|(?=\.[0-9]))[.0-9]*(?=$|[\t\n\f\r ,;])/.exec(input);
  if (!time) return;
  const seconds = Number(time[1]);
  if (refreshTask && seconds > refreshTask.seconds) return;
  let dest = input.slice(time[0].length).replace(/^[\t\n\f\r ]*[,;]?[\t\n\f\r ]*(?:url[\t\n\f\r ]*=[\t\n\f\r ]*)?/i, '');
  if (dest[0] === '"' || dest[0] === "'") dest = dest.slice(1).split(dest[0])[0];
  let url;
  try { url = dest ? new URL(dest, K.baseURL()).href : K.url; } catch { return; }
  if (url.startsWith('javascript:')) return;
  cancelRefresh();
  refreshTask = { seconds, url, reason, timer:null };
  if (K.readyState === 'complete') armRefresh();
};
const POLICY = $.symbol('policy');
K.meta = (n, parsed) => {
  if ($.ns(n) !== 0 || $.root(n) !== document) return;
  if (K.inFrame) K.sizingMeta(n, parsed);
  if (lc($.attr(n, 'name') || '') === 'referrer') {
    const policy = lc(($.attr(n,'content') || '').trim());
    if (policy && REFERRER_POLICIES.includes(policy)) $.post('referrerPolicy', JSON.stringify({policy}));
  }
  const pragma = lc($.attr(n, 'http-equiv') || '');
  // Its policy stays, also when the element goes.
  if (pragma === 'content-security-policy' && $.parent(n) === document.head && !K.bypassCSP && !n[POLICY] && $.attr(n, 'content') !== null) { hide(n, POLICY, true); addMetaPolicy($.attr(n, 'content')); }
  if (pragma === 'refresh')
    scheduleRefresh($.attr(n, 'content'), 'metaTagRefresh');
};
let unloading = false;
// The documents in its frames are asked after a document itself. Gives the
// one that wants the user to be asked. Only a page that they used may do so.
K.askBeforeUnload = () => {
  let wants = null;
  if (hasWinListener('beforeunload')) {
    const ev = K.newBeforeUnloadEvent('beforeunload', { cancelable:true });
    fireDocument(ev);
    if ((ev.defaultPrevented || ev.returnValue !== '') && mayAsk() && K.everActive()) wants = K;
  }
  return K.askFrames(wants);
};
K.askToLeave = () => dialog('beforeunload', '', '') !== null;
const mayLeave = () => {
  const wants = K.askBeforeUnload();
  return !K.left && (!wants || wants.askToLeave()) && !K.left;
};
// Whether a client that wants another document here gets it.
K.mayLeave = () => {
  if (unloading) return true;
  unloading = true;
  try { return mayLeave(); } finally { unloading = false; }
};
K.beforeUnload = () => {
  if (unloading) return false;
  unloading = true;
  try {
    if (!mayLeave()) return false;
    cancelRefresh();
    flushHistoryScroll();
    if (!K.left && K.tabHistory && K.loadComplete) { const kept = K.controlsToKeep(); if (kept) saveHistoryScroll(hist[histAt], kept); }
    if (K.readyState !== 'complete') stopParsing();
    K.dropURL();
    return true;
  } finally { unloading = false; }
};
// The keeper of a window that shares this process, by its global object.
const KEEPER = $.symbol('keeper');
hide(G, KEEPER, K);
const keeperOf = w => w === G ? K : w?.[KEEPER];
// Relative URLs are resolved against the document whose code the browser
// called, which need not be the one this window belongs to.
const entryBase = () => K.realms && keeperOf($.incumbent(K.invokeListener, true))?.baseURL() || K.baseURL();
// The document whose script asks for a navigation, if it is another one.
const askedBy = (entry = false) => {
  const k = K.realms && keeperOf($.incumbent(K.invokeListener, entry));
  return sentBy(k);
};
const sentBy = k => k && k !== K && k.frameId ? {from:k.frameId} : null;
const navigate = (url, o, source = null, user = false, formData = null, explicit = false) => {
  // During load, scripted redirects replace the current entry.
  // Links and explicit targets push. Forms choose at submission time.
  // Whatever follows an initial empty document takes its place.
  const replace = !!o?.replace || K.initialBlank || (!source && !user && !explicit && !K.loadComplete) ||
    (url === K.url && !formData && o?.method !== 'POST');
  const request = {...o, replace, user, ...(source ? {policy:linkPolicy(source), ...sentBy(docOf(source)[KEEPER])} : askedBy())};
  if (K.navigate) return K.navigate({url, type:replace ? 'replace' : 'push', source, user, formData, request});
  loadDocument(url,request);
};
// The parent supplies srcdoc contents, sandbox flags and frame size.
// Only the child can dispatch navigate and decide whether to proceed.
K.prepareFrame = (url, replace) => {
  if (url.includes('#') && url.split('#')[0] === K.url.split('#')[0]) {
    hashTo(url,replace);
    return false;
  }
  return !K.navigate || K.navigate({url,type:replace ? 'replace' : 'push',frameRequest:true});
};
const loadDocument = (url, o) => {
  if (K.left || going() || !K.beforeUnload()) return;
  // The host may not have assigned a context to an initial empty
  // document yet. Send its navigation through the embedding frame.
  if (K.initialBlank && K.frameParent) {
    K.frameParent.navigateInitialFrame(K.framePlace, url, o);
    return;
  }
  K.navigating = navigationSerial;
  if (K.frameParent) K.frameParent.frameNavigating(K.framePlace);
  K.lookForSwap();
  $.post('navigate', JSON.stringify({ url, ...o, serial:K.tabHistory && navigationSerial || undefined }));
};
// Scroll offsets belong to individual entries. Coalesce movement until
// the end of the task, but finish the old entry before a history change.
let scrollDirty = false, initialPosition = null, initialHash = null;
// Retain a short path, never a DOM reference, in session history.
// An ID survives sibling insertion. For anonymous descendants, use the
// element name and position among peers with the same name.
const anchorEdge = (n,axis) => {
  const box = $.rect(n);
  if (!box[2] || !box[3]) return null;
  return axis === 0 ? box[1] : box[0] + (axis < 0 ? box[2] : 0);
};
const historyAnchor = () => {
  const pair = $.scrollAnchor();
  if (!pair) return;
  let [n,axis] = pair;
  const edge = anchorEdge(n,axis);
  if (edge === null) return;
  const path = [];
  let budget = 96;
  while (n && $.kind(n) === 1 && path.length < 24) {
    const id = $.attr(n,'id'), tag = $.name(n);
    if (tag.length > 64) return;
    if (id && id.length <= 128) return {axis,edge,id,tag,path};
    if (n === document.documentElement) return {axis,edge,tag,path};
    let index = 0;
    for (let p = $.prev(n); p; p = $.prev(p)) {
      if (!--budget) return;
      if ($.kind(p) === 1 && $.name(p) === tag) index++;
    }
    path.push(tag,index);
    n = $.parent(n);
  }
};
const findHistoryAnchor = anchor => {
  const {id,tag,path,axis} = anchor;
  let n = id ? document.getElementById(id) : document.documentElement;
  if (!n || $.name(n) !== tag) return null;
  let budget = 96;
  for (let i=path.length-2; i>=0; i-=2) {
    let count = path[i+1], p = $.first(n);
    for (; p; p = $.next(p)) {
      if (!--budget) return null;
      if ($.kind(p) === 1 && $.name(p) === path[i] && count-- === 0) break;
    }
    if (!p) return null;
    n = p;
  }
  return anchorEdge(n,axis);
};
const scrollState = h => ({
  x:h.x, y:h.y, restoration:h.restoration,
  anchor:h.restoration === 'auto' && (h.x || h.y) ? historyAnchor() : undefined
});
const saveHistoryScroll = (h, controls) => {
  const view = vp();
  h.x = view[2]; h.y = view[3];
  if ((scrollDirty || controls) && K.tabHistory) $.post('entryState',JSON.stringify({scroll:{...scrollState(h),controls}}));
  scrollDirty = false;
};
const flushHistoryScroll = () => {
  if (scrollDirty && !K.left) saveHistoryScroll(hist[histAt]);
};
const historyEntry = (url, state, restoration = 'auto') => {
  const view = $.viewport(true, scrollDirty);
  return {url,state,restoration,x:view[2],y:view[3]};
};
const restoredEntry = e => ({
  url:e.url, state:e.state ?? null, x:0, y:0, restoration:'auto', ...e.scroll,
  key:e.key, id:e.id, other:e.other,
  navState:e.navState ?? undefined
});
K.isInitial = () => !!K.initialBlank;
let initialControls = null;
const restoreHistory = (session, url) => {
  K.initialBlank = isBlank(url) && !session;
  histAt = session?.at ?? 0;
  if (session?.entries) {
    hist.length = 0;
    for (const e of session.entries) hist.push(restoredEntry(e));
  } else hist[0] = {url,state:null,x:0,y:0,restoration:'auto'};
  const from = session?.from;
  K.activationEntry = hist[histAt];
  K.activationFrom = from && typeof from === 'object' ? restoredEntry(from) : hist[from];
  K.activationType = session?.type || (K.inFrame ? 'replace' : 'push');
  const returning = session?.type === 'reload' || session?.type === 'traverse';
  const h = hist[histAt];
  scrollDirty = false;
  initialControls = returning && Array.isArray(h.controls) ? h.controls : null;
  delete h.controls;
  initialPosition = returning && h.restoration === 'auto' && (h.x || h.y)
    ? {entry:h,x:h.x,y:h.y,anchor:h.anchor,applied:false} : null;
  initialHash = !returning && K.url.includes('#') ? K.url : null;
};
// The target can become reachable while parsing. Finish restoration
// after pageshow if content or a load handler moved it in the meantime.
const restorePosition = last => {
  const pos = initialPosition;
  if (!pos || (!last && pos.applied)) return;
  if (last || pos.entry !== hist[histAt]) initialPosition = null;
  if (pos.entry !== hist[histAt]) return;
  let {x,y,anchor} = pos;
  if (anchor) {
    const edge = findHistoryAnchor(anchor);
    if (edge !== null) {
      const view = vp();
      if (anchor.axis === 0) y = view[3] + edge - anchor.edge;
      else x = view[2] + edge - anchor.edge;
    }
  }
  K.scroll(document,x,y);
  if (!last) {
    const view = vp();
    pos.applied = view[2] === x && view[3] === y;
  }
};
const sameDoc = (url, state, push) => {
  if (going()) return;
  if (K.navigate) return K.navigate({url, type:push ? 'push' : 'replace', classic:true, state});
  writeHistory(url,state,push);
};
// `kind` says what wrote it: 0 is a call of the History interface, 1 a
// navigation to a fragment and 2 one that the page intercepted.
const writeHistory = (url, state, push, navState, kind = 0) => {
  if (K.initialBlank) push = false;
  const h = hist[histAt], entry = historyEntry(url, state, h.restoration);
  currentState = null;
  entry.navState = navState;
  if (push) {
    saveHistoryScroll(h);
    hist.length = histAt + 1;
    hist.push(entry);
    histAt++;
    // Earlier cross-origin entries count towards the same session cap.
    if (hist.length > 50) { hist.shift(); histAt--; historyHead++; }
    const group = K.historyGroup;
    group.length = Math.min(50,group.at+2);
    group.at = group.length-1;
  } else {
    entry.key = h.key;
    hist[histAt] = entry;
  }
  K.url = fragmentURL(url);
  $.sameDocument(url, (push ? 1 : 0) + kind * 4);
  scrollDirty = false;
  if (K.tabHistory) {
    const scroll = entry.x || entry.y || entry.restoration === 'manual' ? scrollState(entry) : undefined;
    if (scroll || state !== null || navState !== undefined)
      $.post('entryState', JSON.stringify({state,navState,scroll}));
  }
};
// A string completion replaces the document. An initial empty frame
// keeps its Window (and queued messages) across this first navigation.
let initialScript = false;
let queuedScripts = null, navigationSerial = 0;
let plannedForm = null;
K.planForm = (drop, script) => {
  if (!script) K.dropURL();
  else plannedForm?.();
  plannedForm = drop;
  return () => { if (plannedForm === drop) plannedForm = null; };
};
K.dropURL = (navigating = true) => {
  queuedScripts = null;
  if (navigating) navigationSerial++;
  if (plannedForm) { const drop = plannedForm; plannedForm = null; drop(); }
};
// A document that is told that it goes away can't choose what follows it, stop
// that, or add to the history: not while it hears of it, and not in a task that
// runs before the next one is there. A document that stays can still send this
// one elsewhere. What is gone (K.left) can be written again, as nothing shows it.
const going = K.going = () => {
  if (K.left || !K.leaving && !K.toldLeave) return false;
  if (K.leaving || !K.realms) return true;
  const by = keeperOf($.incumbent(K.invokeListener));
  return !by || by === K || !!by.toldLeave;
};
K.runURL = (url, initial = false) => {
  if (K.left || going()) return;
  K.abortNavigation?.();
  if (initial) { initialScript = true; loadGeneration++; }
  // Take the whole list when the task starts. stop(), open() and a new
  // navigation can cancel a pending task, but cannot unschedule scripts
  // already taken by this one. A string replacement ends the list.
  if (queuedScripts) { queuedScripts.push({url, initial}); return; }
  const batch = queuedScripts = [{url, initial}];
  queueTask(() => {
    if (queuedScripts !== batch) return;
    queuedScripts = null;
    for (const item of batch) {
      if (K.left || K.toldLeave || runScriptURL(item.url, item.initial)) break;
    }
  });
};
const runScriptURL = (url, initial) => {
  let code = url.slice(11), v;
  const before = navigationSerial;
  if (K.may('scripts')) {
    try { code = decodeURIComponent(code); } catch {}
    try { v = $.run(code); } catch (e) { report(e); }
  }
  if (K.left || before !== navigationSerial) return false;
  if (typeof v === 'string') {
    if (K.frameParent && !initial) {
      // Leave the listeners attached through pagehide and unload.
      K.frameParent.replaceFrame(K.framePlace,K.url,v.toWellFormed());
      return true;
    }
    if (initial) {
      clearDocumentListeners(document,true);
      hide(document, DOC, {url:K.url, type:K.contentType, charset:K.charset, quirks:$.quirks()});
      K.initialBlank = false;
      K.activationType = 'replace';
      $.post('replaceInitial', '{}');
      document = K.document = $.document(true);
      K.located(document);
      bindDocument(document);
    }
    if (K.contentType !== 'text/html') {
      // What it says is HTML, whatever was here before.
      K.contentType = 'text/html';
      K.charset = 'UTF-8';
      K.mainXML = false;
      parser.xml = null;
      $.setState(document, $.state(document) & ~(XML_OWNER | 16384));
      Object.setPrototypeOf(document, HTMLDocument.prototype);
    }
    K.open(document, initial);
    K.write(document, v.toWellFormed());
    K.close(document);
    return true;
  }
  if (initial && initialScript) finishLoad();
  return false;
};
// A same-origin child may have a reference to another window's popup.
// Its own allow-popups flag only permits it to navigate popups it opened.
const checkPopupNavigation = opener => {
  if (!treeState.sandboxed) return;
  const caller = $.incumbent();
  if (caller === G || caller === opener) return;
  const frame = treeState.sandboxed.get(caller);
  if (!frame || (localPopup && mayNavigateTop(frame) && frame.top() === G)) return;
  fail('SecurityError', 'This sandboxed document did not open the popup.');
};
const checkLocationNavigation = () => {
  // A local Location setter runs in the target realm. Check the source
  // document before changing even a fragment or dispatching beforeunload.
  const caller = treeState.sandboxed && treeState.sandboxed.get($.incumbent(K.invokeListener));
  if (caller && caller !== K) {
    let owner = K.frameParent;
    while (owner && owner !== caller) owner = owner.frameParent;
    if (!owner && caller.top() === K.top() && (K.inFrame || !mayNavigateTop(caller)))
      fail('SecurityError', 'This sandboxed document cannot navigate the target window.');
  }
  if (localPopup) checkPopupNavigation(popupOwner.window());
};
const goTo = (u, replace, source = null, user = false, explicit = false) => {
  checkLocationNavigation();
  let t;
  try { t = new URL(str(u), source ? K.baseURL() : entryBase()); } catch { fail('SyntaxError', `'${u}' is not a valid URL.`); }
  if (t.protocol === 'javascript:') {
    // The page that asks looks at it first, then the one that is to run it.
    const from = (source ? docOf(source)[KEEPER] : K.realms && keeperOf($.incumbent(K.invokeListener))) || K;
    const code = from.scriptURLAllowed(t.href, source);
    if (code !== null && (from === K || K.inlineAllowed(code))) K.runURL(code);
    return;
  }
  const cur = new URL(K.url);
  if (t.href.includes('#') && t.href.split('#')[0] === cur.href.split('#')[0]) { hashTo(t.href, replace, source, user, explicit); return; }
  navigate(t.href, { replace: !!replace }, source, user, null, explicit);
};
// HTML fragment matching tries IDs then legacy names for the raw value
// before repeating that lookup with its percent-decoded value.
const indicated = id => id && (document.getElementById(id) ||
  $.query(document, 'a[name]', true).find(a => $.attr(a, 'name') === id));
let pendingDirective = null;
const updateFragmentTarget = (href, restore = false) => {
  const visible = fragmentURL(href);
  const raw = new URL(visible).hash.slice(1);
  const id = fragmentId(raw);
  const directive = !restore && visible !== href;
  const ranges = directive ? K.matchFragments(href) : [];
  pendingDirective = !restore && !K.loaded && directive && !ranges.length ? href : null;
  K.setTextTarget(ranges);
  const range = ranges[0];
  let n;
  if (range) {
    const {sc, ec} = range[R];
    n = $.parent(sc);
    while (n && !$.contains(n, ec)) n = $.parent(n);
  } else n = indicated(raw) || (id !== raw && indicated(id));
  K.fragmentTarget = !!n;
  if (K.contentType === 'image/svg+xml' && document.documentElement) $.svgInfo(document.documentElement, 12, id || '');
  $.target(n || null);
  if (n) K.tabStartsAt(n);
  return { n, id, range };
};
const hashTo = (href, replace, source = null, user = false, explicit = false) => {
  if (K.left || going()) return;
  replace = replace || href === K.url || K.initialBlank || (!source && !explicit && !K.loadComplete);
  if (K.navigate) return K.navigate({url:href, type:replace ? 'replace' : 'push', fragment:true, source, user});
  changeFragment(href, replace);
};
// Navigating to the fragment a document is at already is a step as well, of
// which only popstate tells.
const changeFragment = (href, replace) => {
  const old = K.url;
  writeHistory(href, null, !replace, hist[histAt].navState, 1);
  if (hasWinListener('popstate')) fire(G, new PopStateEvent('popstate', { state:null }));
  if (K.left) return;
  K.revealFragment(updateFragmentTarget(href));
  if (href !== old) queueTask(() => fire(G, new HashChangeEvent('hashchange', { oldURL: old, newURL: href })));
};
let ancestorList = null;
const reloadDocument = () => {
  if (K.left || going()) return;
  if (K.initialBlank && K.frameParent) {
    if (!K.frameParent.lazyFrame(K.framePlace))
      K.frameParent.navigateInitialFrame(K.framePlace, K.url, {replace:true});
    return;
  }
  K.dropURL();
  $.post('reload', JSON.stringify({...askedBy()}));
};
class Location {
  constructor() { illegal(); }
  get href() { return K.url; } set href(v) { goTo(v); }
  assign(u) { need(1, arguments, "'assign' on 'Location'"); goTo(u); }
  replace(u) { need(1, arguments, "'replace' on 'Location'"); goTo(u, true); }
  reload() {
    checkLocationNavigation();
    if (K.navigate) K.navigate({url:K.url,type:'reload'});
    else reloadDocument();
  }
  toString() { return K.url; }
  get ancestorOrigins() {
    const list = K.left ? [] : K.ancestors || [];
    if (!ancestorList || ancestorList.of !== list && (list.length || ancestorList.of.length)) ancestorList = { of:list, names:domStrings(list) };
    return ancestorList.names;
  }
}
let locUrl = null, locRec = null;
const locState = () => {
  const u = K.url;
  if (u !== locUrl) { locUrl = u; locRec = parseAbsRaw(u); }
  return locRec;
};
{
  const defLoc = (p, get, ro = false) => {
    const g = function () { return get(); };
    _defProp(g, 'name', { value: 'get ' + p, configurable: true });
    givenBy.set(g, get);
    let s;
    if (!ro) {
      s = function (v) { const u = new URL(K.url); const was = u.hash; u[p] = v; if (p !== 'hash') goTo(u.href); else if (u.hash !== was) { checkLocationNavigation(); hashTo(u.href); } };
      _defProp(s, 'name', { value: 'set ' + p, configurable: true });
    }
    Object.defineProperty(Location.prototype, p, {
      get: g,
      set: s,
      configurable: true,
      enumerable: true,
    });
    K._prejit.push(g);
  };
  defLoc('protocol', () => locState().scheme + ':');
  defLoc('host', () => { const u = locState(); return u.host === null ? '' : u.host + (u.port !== null ? ':' + u.port : ''); });
  defLoc('hostname', () => locState().host || '');
  defLoc('port', () => { const pt = locState().port; return pt === null ? '' : String(pt); });
  defLoc('pathname', () => { const u = locState(); return u._p !== undefined ? u._p : pathOf(u); });
  defLoc('search', () => { const q = locState().query; return q ? '?' + q : ''; });
  defLoc('hash', () => { const f = locState().fragment; return f ? '#' + f : ''; });
  defLoc('origin', () => { const u = locState(); return u._orig !== undefined ? u._orig : originOf(u); }, true);
  K._prejit.push(locState, Object.getOwnPropertyDescriptor(Location.prototype, 'href').get);
}
tag(Location, 'Location');
const location = Object.create(Location.prototype);
const bindLocation = realmMembers(Location.prototype, 'Location');
for (const k of Object.getOwnPropertyNames(Location.prototype)) {
  if (k === 'constructor') continue;
  const d = Object.getOwnPropertyDescriptor(Location.prototype, k);
  delete Location.prototype[k];
  Object.defineProperty(location, k, 'value' in d ? { value: d.value, writable: false, enumerable: true, configurable: false } : { get: d.get, set: d.set, enumerable: true, configurable: false });
}
Object.defineProperty(location, 'valueOf', { value: G.Object.prototype.valueOf, writable: false, enumerable: false, configurable: false });
Object.defineProperty(location, Symbol.toPrimitive, { value: undefined, writable: false, enumerable: false, configurable: false });
getter('location', () => location, v => goTo(v));
if (K._prejit) K._prejit.push(Object.getOwnPropertyDescriptor(G, 'location').get,
  Object.getOwnPropertyDescriptor(G, 'window').get, K.now);
const hist = [{ url: K.url, state: null, restoration: 'auto', x: 0, y: 0 }];
let histAt = 0, historyHead = 0;
K.historyGroup = {length:1, at:0};
// Only the tab position is shared between same-origin frames. Entries
// and their state stay local to the frame that owns them.
K.historyChanged = ({length,at,trim}) => {
  K.historyGroup.at = at;
  K.historyGroup.length = length;
  if (!trim) return;
  let removed = [];
  // A burst of local pushes can already have discarded these entries
  // before the host's updates for pushes in other frames arrive.
  if (typeof trim === 'number' && trim > historyHead) {
    removed = hist.splice(0, Math.min(trim-historyHead, histAt));
    histAt -= removed.length;
    historyHead = trim;
  }
  if (trim === 'future') removed = hist.splice(histAt + 1);
  if (trim === 'reset') {
    removed = hist.splice(histAt + 1);
    removed.push(...hist.splice(0,histAt));
    histAt = historyHead = 0;
  }
  for (const h of removed) if (h.object) fire(h.object,new Event('dispose'));
};
// The URL a history entry may take: only one this document could have had.
const historyURL = (u, what) => {
  if (u === undefined || u === null) return K.url;
  const no = url => fail('SecurityError', `Failed to execute '${what}' on 'History': A history state object with URL '${url}' cannot be created in a document with origin '${K.originHere()}' and URL '${K.url}'.`);
  let to;
  try { to = new URL(str(u), K.baseURL()); } catch { no(str(u)); }
  const at = new URL(K.url);
  if (['protocol', 'username', 'password', 'host'].some(k => to[k] !== at[k]) || (!/^https?:$/.test(to.protocol) && to.pathname !== at.pathname) || (!/^(?:https?|file):$/.test(to.protocol) && to.search !== at.search)) no(to.href);
  return to.href;
};
// A document's location cannot be taken from it.
const LOCATED = Object.getOwnPropertyDescriptor(Document.prototype, 'location');
delete Document.prototype.location;
K.located = d => { Object.defineProperty(d, 'location', { get: LOCATED.get, set: LOCATED.set, enumerable: true, configurable: false }); };
K.located(document);
// history.state and the popstate event share one deserialized value
// during a visit. Revisiting the entry reads its stored snapshot afresh.
let currentState;
const classicState = h => {
  if (h.state === null) return null;
  if (currentState?.entry === h) return currentState.value;
  const value = deserialize(unwire(h.state)).value;
  if (h === hist[histAt]) currentState = {entry:h,value};
  return value;
};
class History {
  constructor() { illegal(); }
  get length() { return K.opener && K.initialBlank ? 0 : K.historyGroup.length; } get state() { return classicState(hist[histAt]); } get scrollRestoration() { return hist[histAt].restoration; }
  set scrollRestoration(v) {
    if (v === 'auto' || v === 'manual') {
      hist[histAt].restoration = v;
      scrollDirty = true; $.stir();
    }
  }
  pushState(s, t, u = undefined) { need(2, arguments, "'pushState' on 'History'"); const url = historyURL(u, 'pushState'); sameDoc(url, s === null ? null : wire(serialize(s, [], 'History', true)), true); }
  replaceState(s, t, u = undefined) { need(2, arguments, "'replaceState' on 'History'"); const url = historyURL(u, 'replaceState'); sameDoc(url, s === null ? null : wire(serialize(s, [], 'History', true)), false); }
  // History.go takes a Web IDL long, not an arbitrary JavaScript value.
  go(n = 0) {
    n |= 0;
    if (going()) return;
    if (n === 0) { location.reload(); return; }
    if (!K.tabHistory && hist[histAt+n]) {
      // A standalone engine has no coordinator for the tab. It can
      // still traverse its own document's local stack.
      setTimeout(() => K.traverse(n,{position:histAt+n}),0);
    } else { K.lookForSwap(); $.post('history', JSON.stringify({delta:n, ...askedBy()})); }
  }
  back() { this.go(-1); }
  forward() { this.go(1); }
}
K.traverse = (n,{request,same=true,position,reason} = {}) => {
  if (K.left || K.leaving) return false;
  const to = hist[histAt+n];
  if (!same && !reason && !K.beforeUnload()) return false;
  if (request) return K.pendingTraversal(request,to,position,reason);
  // Traversals beyond the exposed run are committed by the host.
  if (!to) return !same;
  if (K.navigate) return K.navigate({url:to.url,type:'traverse',to,position}) !== false;
  return !same || traverseHistory(n,null,false,position);
};
const traverseHistory = (n, changed, intercepted = false, position) => {
  const h = hist[histAt + n];
  if (!h || h.other) return false;
  saveHistoryScroll(hist[histAt]);
  histAt += n;
  const old = K.url;
  K.url = fragmentURL(h.url);
  if (position !== undefined) K.historyGroup.at = position;
  currentState = null;
  $.sameDocument(h.url, 2, n, position);
  if (changed) changed();
  fire(G, new PopStateEvent('popstate', { state: classicState(h) }));
  // Restore target styling without jumping to the fragment's scroll position.
  // State writes alone leave the target untouched.
  const target = updateFragmentTarget(h.url, true);
  if (!intercepted && h.restoration === 'auto') K.scroll(document, h.x, h.y, null, 'auto');
  if (!intercepted && old.split('#')[0] === h.url.split('#')[0] && old !== h.url) {
    if (target.n && K.focusFragment) K.focusFragment(target.n);
    fire(G, new HashChangeEvent('hashchange', { oldURL: old, newURL: h.url }));
  }
  return true;
};
tag(History, 'History');
const historyObj = Object.create(History.prototype);
const bindHistory = realmMembers(History.prototype, 'History');
roGetter('history', () => historyObj);

// -------------------------------------------------------- stylesheets & resource hints
K.sheets = 0; // stylesheets scripts wait for
const PRELOAD_KIND = { style: 'stylesheet', script: 'script', image: 'image', font: 'font', fetch: 'fetch', track: 'fetch' };
const PRELOAD_CSP = { style: 'style', script: 'script', image: 'img', font: 'font', fetch: 'connect', track: 'media' };
// How a link asks for what it names. `attr` gives its attributes.
const linkRequest = (kind, url, attr) => {
  const co = attr('crossorigin') ?? null;
  return { kind, url, method: 'GET', headers: [], body: null, mode: co === null ? 'no-cors' : 'cors',
    credentials: co !== null && lc(co) === 'use-credentials' ? 'include' : 'same-origin',
    policy: referrerPolicy(attr('referrerpolicy')), integrity: attr('integrity') || '',
    charset: kind === 'stylesheet' && attr('charset') || undefined };
};
// Does drawing wait for what this link, style or script loads?
const holdsDrawing = (n, parsed) => (parsed || /(?:^|\s)render(?:\s|$)/i.test($.attr(n, 'blocking') || '')) && !!$.closest(n, 'head') && mediaFits($.attr(n, 'media'));
// The style sheets that drawing waits for from the start, each with where its
// element keeps what it asks for, and that. No transition starts before them.
const drawnAfter = new Map();
const drawAfter = (n, key, parsed) => {
  if (!parsed && document.body) return;
  if (!drawnAfter.size) $.holdDrawing(true);
  drawnAfter.set(n, [key, n[key]]);
};
// Sheet `n` is there, or there was none, or perhaps an element doesn't ask any more.
K.sheetsDrawn = (n, asked) => {
  if (!drawnAfter.size) return;
  for (const [el, [key, was]] of drawnAfter) if (el === n && was === asked || el[key] !== was || !$.connected(el)) drawnAfter.delete(el);
  if (!drawnAfter.size) $.holdDrawing(false);
};
// Was a style sheet sent as one? Old pages may say anything about their own.
const sentAsSheet = r => {
  const type = mimeEssence(r.headers);
  return !type || type === 'text/css' || type === 'application/x-unknown-content-type' || $.quirks() && !!r.url && new URL(r.url).origin === location.origin;
};
const mediaFits = m => !m || !!$.media(K.mediaText ? K.mediaText(m) : m);
const FONT_MIME = /^(?:font\/(?:collection|otf|sfnt|ttf|woff2?)|application\/(?:x-)?font-(?:ttf|otf|truetype|opentype|sfnt|woff2?)|application\/vnd\.ms-opentype)$/;
const fitsType = (as, type) => !type || (as === 'style' ? type === 'text/css' : as === 'script' ? isJsMime(type) : as === 'image' ? SUPPORTED_IMG_MIME.test(type) :
  as === 'font' ? FONT_MIME.test(type) : as !== 'track' || type === 'text/vtt');
// What a preload asks for, or null if this page has no use for it. `address`
// makes a URL of what the attributes say.
const preloadRequest = (attr, address) => {
  const as = lc(attr('as') || ''), set = as === 'image' && attr('imagesrcset');
  if (!PRELOAD_KIND[as] || !mediaFits(attr('media')) || !fitsType(as, lc(attr('type') || '').split(';')[0].trim())) return null;
  const url = address(set ? pickCandidate(parseSrcset(set), null, attr('imagesizes'), attr('href'))?.url : attr('href'));
  return url ? linkRequest(PRELOAD_KIND[as], url, attr) : null;
};
// Which module a modulepreload names: its type, or null if it is none.
const NO_MODULE = new Set(['audio', 'document', 'embed', 'fetch', 'font', 'frame', 'iframe', 'image', 'manifest', 'object', 'report', 'track', 'video', 'webidentity', 'xslt']);
const moduleTypeOf = as => { as = lc(as || ''); return NO_MODULE.has(as) ? null : as === 'json' || as === 'text' ? as : as === 'style' ? 'css' : undefined; };
const ICON = $.symbol('icon'), PRELOADED = $.symbol('preloaded'), PREFETCHED = $.symbol('prefetched');
K.link = (n, parsed) => {
  const rels = lc($.attr(n, 'rel') || '').split(/\s+/).filter(Boolean);
  if (rels.includes('stylesheet')) {
    if ($.attr(n, 'disabled') !== null) {
      // what it had is dropped
      if (n[LINKED]) { hide(n, LINKED, null); K.detachSheet(n); $.setValue(n, ''); readFonts(n, '', K.baseURL()); $.touch(); }
      return;
    }
    const h = $.attr(n, 'href'), type = $.attr(n, 'type');
    if (!h || !$.connected(n) || n[LINKED]?.href === h) return;
    if (type && lc(type.split(';')[0].trim()) !== 'text/css') return;
    // A replacement resource gets a new sheet and its own origin check.
    // Previously returned sheets keep their original rules and access.
    if (n[LINKED]) {
      K.detachSheet(n);
      $.setValue(n, null);
    }
    const request = hide(n, LINKED, { href:h });
    K.sheetsDrawn();
    let url;
    try { url = new URL(h, K.baseURL()).href; } catch { return; }
    if (!allowed(n, 'style', url)) { giveText(n, ''); setTimeout(() => fireSimple(n, 'error'), 0); return; }
    K.pending++;
    const held = !rels.includes('alternate') && holdsDrawing(n, parsed);
    if (held) K.holdsRender(url);
    if (held) drawAfter(n, LINKED, parsed);
    if (parsed && $.attr(n, 'media') && !$.media($.attr(n, 'media'))) parsed = false;
    if (parsed) K.sheets++;
    const inline = /^data:text\/css(?:;charset=[^;,]*)?(;base64)?,(.*)$/is.exec(url);
    const options = linkRequest('stylesheet', url, name => $.attr(n, name));
    const got = r => {
      const ok = !r.error && r.status >= 200 && r.status < 300 && (!!inline || sentAsSheet(r));
      const end = () => { K.sheetsDrawn(n, request); if ($.connected(n) && n[LINKED] === request) fireSimple(n, ok ? 'load' : 'error'); if (parsed) { K.sheets--; if (K.sheets === 0 && document.body) K.fontsNow(2); parse(); } K.settle(); };
      if (n[LINKED] !== request) { end(); return; }
      const isTainted = () => {
        if (inline) return false;
        if (!ok) return true;
        if (options.mode === 'cors') return false;
        const pageOrigin = location.origin;
        try {
          if (new URL(url).origin !== pageOrigin) return true;
          if (r.url && new URL(r.url).origin !== pageOrigin) return true;
        } catch { return true; }
        return false;
      };
      hide(n, K.SHEET_TAINTED, isTainted());
      hide(n, SHEETURL, url);
      if (!ok) { giveText(n, ''); end(); return; }
      const kept = hide(n, IMPORTS, new Map());
      withImports(r.body || '', K.sheetFrom(url, r), [url], (t, chunks) => {
        if (n[LINKED] !== request) { end(); return; }
        const loweredText = giveText(n, t, /@import/i.test(r.body || '') ? absoluteURLs(r.body, r.url || url) : t, r.url || url, chunks);
        readFonts(n, t, K.baseURL(), loweredText);
        K.preferSheet(n);
        if (inline) setTimeout(end, 0); else end();
      }, kept, held);
    };
    // What the URL itself holds is there at once.
    if (inline) { let body = null; try { body = decodeURIComponent(inline[2]); if (inline[1]) body = G.atob(body); } catch {} if (body !== null) { got({ status: 200, body, url }); return; } }
    loadURL({ ...options, by: n, checked: true }, got);
    return;
  }
  if (docOf(n) !== document || !$.connected(n)) return;
  const attr = name => name === 'nonce' ? nonceOf(n) : $.attr(n, name);
  const address = v => { if (v) try { return new URL(v, K.baseURL()).href; } catch {} return null; };
  const h = attr('href');
  if (rels.includes('icon') && policies.length && h && n[ICON] !== h) { hide(n, ICON, h); const url = address(h); if (url) mayLoad('img', url, n); }
  if (rels.includes('preload')) {
    const as = lc(attr('as') || ''), sig = as + '\0' + (h || '') + '\0' + (attr('imagesrcset') || '');
    if (n[PRELOADED] === sig) return;
    const request = preloadRequest(attr, address);
    if (!request) return;
    hide(n, PRELOADED, sig);
    if (!allowed(n, PRELOAD_CSP[as], request.url, !!parsed)) { setTimeout(() => fireSimple(n, 'error'), 0); return; }
    // The page's load event waits for it only once something else needs it.
    preload(request, r => { if ($.connected(n) && n[PRELOADED] === sig) fireSimple(n, r.error ? 'error' : 'load'); });
    return;
  }
  if (rels.includes('modulepreload')) {
    if (!h || K.scriptsDisabled) return;
    const sig = 'modulepreload\0' + h;
    if (n[PRELOADED] === sig) return;
    hide(n, PRELOADED, sig);
    const url = address(h), type = moduleTypeOf(attr('as'));
    if (!url) return;
    if (type === null || !allowed(n, 'script', url)) { setTimeout(() => fireSimple(n, 'error'), 0); return; }
    const m = K.fetchModule(url, type, scriptOptions(n), attr('integrity') ?? undefined, true);
    // Whether there is a mistake in it shows when it is needed.
    const told = () => { if ($.connected(n) && n[PRELOADED] === sig) fireSimple(n, m.failure?.fetch ? 'error' : 'load'); };
    if (m.loaded) m.loaded.then(told); else setTimeout(told, 0);
    return;
  }
  if (rels.includes('prefetch')) {
    if (!h || n[PREFETCHED] === h) return;
    hide(n, PREFETCHED, h);
    const url = address(h), as = lc(attr('as') || '');
    if (url) loadURL({ kind: 'prefetch', url, method: 'GET', headers: !as || as === 'document' || !PREFETCH_PLAIN.has(as) ? [['accept', 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8']] : [], body: null }, r => {
      if ($.connected(n) && n[PREFETCHED] === h) fireSimple(n, r.error ? 'error' : 'load');
    });
  }
};
const PREFETCH_PLAIN = new Set([...NO_MODULE, 'json', 'script', 'sharedworker', 'style', 'text', 'worker']);
const preload = (request, told = null) => {
  if (!/^https?:/.test(request.url)) { loadURL({ ...request, checked: true }, told || (() => {})); return; }
  const entry = askAhead(request, request, 'link'), before = entry.told;
  entry.link = request;
  if (!told) return;
  if (entry.result) queueTask(() => told(entry.result));
  else entry.told = r => { before?.(r); told(r); };
};
// What the document's Link headers ask for.
const headerLinks = headers => {
  const address = v => { if (v) try { return new URL(v, K.url).href; } catch {} return null; };
  for (const [, target, rest] of headers.matchAll(/<([^>]*)>((?:[^,"]|"(?:[^"\\]|\\.)*")*)/g)) {
    const a = { __proto__: null };
    for (const [, name, quoted, plain] of rest.matchAll(/;[\t ]*([^\s=;,"]+)[\t ]*(?:=[\t ]*(?:"((?:[^"\\]|\\.)*)"|([^\s;,"]*)))?/g)) a[lc(name)] ??= quoted !== undefined ? quoted.replace(/\\(.)/g, '$1') : plain ?? '';
    const rels = lc(a.rel || '').split(/\s+/), attr = k => a[k] ?? null;
    a.href = target.trim();
    if (rels.includes('preload')) {
      const request = preloadRequest(attr, address);
      if (request && allowedAhead(PRELOAD_CSP[lc(a.as)], request.url, a.nonce, [])) preload(request);
    } else if (rels.includes('modulepreload')) {
      const url = address(a.href), type = moduleTypeOf(a.as);
      if (url && type !== null && allowedAhead('script', url, a.nonce, [])) K.fetchModule(url, type, fetchOptions(attr('crossorigin'), attr('referrerpolicy')), a.integrity);
    }
  }
};
K.ENABLED = $.symbol('enabled');
const LINKED = $.symbol('linked'), SHEETURL = $.symbol('url of its sheet');
K.SHEET_TAINTED = $.symbol('sheet tainted');
// HTML standard "parse a srcset attribute" (ASCII whitespace only: \t \n \f \r space).
const isAsciiWS = c => c === ' ' || c === '\t' || c === '\n' || c === '\f' || c === '\r';
const parseSrcset = input => {
  const candidates = [];
  let pos = 0, len = input.length;
  while (pos < len) {
    while (pos < len && (isAsciiWS(input[pos]) || input[pos] === ',')) pos++;
    if (pos >= len) break;
    const uStart = pos;
    while (pos < len && !isAsciiWS(input[pos])) pos++;
    let url = input.slice(uStart, pos);
    const descs = [];
    if (url.endsWith(',')) {
      url = url.replace(/,+$/, '');
    } else {
      while (pos < len && isAsciiWS(input[pos])) pos++;
      let state = 0; // 0 = in descriptor, 1 = in parens, 2 = after descriptor
      let cur = '';
      while (pos < len) {
        const ch = input[pos];
        if (state === 0) {
          if (isAsciiWS(ch)) { if (cur) { descs.push(cur); cur = ''; state = 2; } }
          else if (ch === ',') { pos++; if (cur) { descs.push(cur); cur = ''; } break; }
          else if (ch === '(') { cur += ch; state = 1; }
          else cur += ch;
        } else if (state === 1) {
          if (ch === ')') { cur += ch; state = 0; }
          else cur += ch;
        } else {
          if (!isAsciiWS(ch)) { state = 0; pos--; }
        }
        pos++;
      }
      if (cur) descs.push(cur);
    }
    if (!url) continue;
    let err = false, w = null, d = null, h = null;
    for (const tok of descs) {
      const last = tok[tok.length - 1], val = tok.slice(0, -1);
      if (last === 'w') {
        if (w !== null || d !== null || !/^\d+$/.test(val) || +val <= 0) err = true;
        else w = +val;
      } else if (last === 'x') {
        if (w !== null || d !== null || h !== null || !/^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(val) || !(+val >= 0)) err = true;
        else d = +val;
      } else if (last === 'h') {
        if (h !== null || d !== null || !/^\d+$/.test(val) || +val <= 0) err = true;
        else h = +val;
      } else {
        err = true;
      }
    }
    if (!err && !(h !== null && w === null)) candidates.push({ url, w, d });
  }
  return candidates;
};
const evalSizeLen = text => {
  const s = text.trim().replace(/\\(?:([0-9a-f]{1,6})\s?|([^\n]))/gi, (_, x, c) => (x ? String.fromCodePoint(parseInt(x, 16) % 0x110000) : c));
  if (!s) return null;
  if (/^[-+]?(?:0+\.?0*|\.0+)(?:e[+-]?\d+)?$/i.test(s)) return 0;
  const c = COMPUTED.contextOf(document.documentElement, '');
  const m = /^([-+]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(px|em|rem|vw|vh|vmin|vmax|vi|vb|cm|mm|q|in|pt|pc|ch|ex|lh|rlh|cap|ic)$/i.exec(s);
  if (m) {
    const v = +m[1], u = lc(m[2]);
    if (v < 0) return null;
    if (u === 'px') return v;
    if (u === 'vw') return (v * G.innerWidth) / 100;
    if (u === 'vh') return (v * G.innerHeight) / 100;
    if (u === 'vmin') return (v * Math.min(G.innerWidth, G.innerHeight)) / 100;
    if (u === 'vmax') return (v * Math.max(G.innerWidth, G.innerHeight)) / 100;
    const r = CSSV.computing(c, () => CSSP.parseLonghand('width', s));
    return r && r.endsWith('px') ? Math.max(0, parseFloat(r)) : null;
  }
  if (/^(?:calc|min|max|clamp)\(/i.test(s)) {
    // What has no result, like a division by zero, is no size.
    if (CSSV.computing(c, () => CSSP.parseLonghand('width', `calc(${s} * 0 + 1px)`)) !== '1px') return null;
    const r = CSSV.computing(c, () => CSSP.parseLonghand('width', s));
    return r && r.endsWith('px') ? Math.max(0, parseFloat(r)) : null;
  }
  return null;
};
// The entries of a list of sizes: what the last value of each is, and the
// condition before it. An entry with a bracket too many is none.
const sizeEntries = text => {
  const list = [], open = [];
  let from = 0, last = 0, inside = false, bad = false;
  const end = i => { list.push(bad ? null : [text.slice(from, last).trim(), text.slice(last, i).trim() + open.reverse().join('')]); from = last = i + 1; inside = bad = false; open.length = 0; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === ',' && !open.length) { end(i); continue; }
    if (!open.length && isAsciiWS(c)) { inside = false; continue; }
    if (!inside && !open.length) { last = i; inside = true; }
    if (c === '\\') i++;
    else if (c === '"' || c === "'") { while (++i < text.length && text[i] !== c) if (text[i] === '\\') i++; }
    else if (c === '(' || c === '[' || c === '{') open.push(c === '(' ? ')' : c === '[' ? ']' : '}');
    else if (c === ')' || c === ']' || c === '}') {
      if (open[open.length - 1] !== c) bad = true;
      else { open.pop(); if (!open.length) inside = false; }
    }
  }
  end(text.length);
  return list;
};
// Only conditions are allowed here, no types of media.
const sizeCondition = text => {
  let rest = text, was;
  do { was = rest; rest = rest.replace(/[-\w]*\([^()]*\)/g, ' '); } while (rest !== was);
  return rest.trim().split(WS).every(w => /^(?:not|and|or|)$/i.test(w)) && $.media(text);
};
const AUTO_WIDTH = $.symbol('width that sizes=auto stands for');
const parseSizesAttr = (sizesAttr, img) => {
  const vw = G.innerWidth || 800;
  const raw = (sizesAttr || '').replace(/\/\*[^]*?(?:\*\/|$)/g, ' ').trim();
  if (!raw) return vw;
  const parts = sizeEntries(raw);
  // Check sizes="auto" (first entry case-insensitive "auto" when img allows auto-sizes: loading="lazy").
  if (img && parts[0] && !parts[0][0] && lc(parts[0][1]) === 'auto' && lc($.attr(img, 'loading') || '') === 'lazy') {
    // While it isn't rendered the width it had last counts, until it leaves the document.
    if (!$.connected(img)) hide(img, AUTO_WIDTH, undefined);
    else if ($.rects(img).length) hide(img, AUTO_WIDTH, $.metrics(img, 1)[2]);
    if (img[AUTO_WIDTH] !== undefined) return img[AUTO_WIDTH];
  }
  for (const part of parts) {
    if (!part || !part[1] || part[0] && !sizeCondition(part[0])) continue;
    const px = evalSizeLen(part[1]);
    if (px !== null) return px;
  }
  return vw;
};
const pickCandidate = (candidates, img, sizesAttr, fallbackSrc) => {
  const hasWidth = candidates.some(c => c.w !== null);
  const sizePx = hasWidth ? parseSizesAttr(sizesAttr, img) : (G.innerWidth || 800);
  const list = [];
  const seenD = new Set();
  for (const c of candidates) {
    // With a size of 0 every density is infinite, and the first one stays.
    const d = c.w !== null ? c.w / sizePx : (c.d === null ? 1 : c.d);
    if (seenD.has(d)) continue;
    seenD.add(d);
    list.push({ url: c.url, d });
  }
  if (!hasWidth && fallbackSrc && !seenD.has(1)) list.push({ url: fallbackSrc, d: 1 });
  if (!list.length) return null;
  const dpr = vpDim()[4] || 1;
  list.sort((a, b) => a.d - b.d);
  const at = list.findIndex(c => c.d >= dpr);
  if (at < 0) return list[list.length - 1];
  // A sharper picture that is already here saves a request.
  if (list.length > at + 1 && img && $.name(img) === 'img') {
    const options = imageOptions(img), here = c => {
      if (/^\s*data:/i.test(c.url)) return true;
      const url = resolved(c.url, img);
      if (!url) return false;
      const load = imageLoadOf(imageLoadKey(url, options));
      if (load && !load.result) return true;
      const r = load?.result || ahead.get(linkFor(imageRequest(url, options)))?.result;
      return !!r && !r.error && r.status < 400;
    };
    if (!here(list[at])) return list.slice(at + 1).find(here) || list[at];
  }
  return list[at];
};
const SUPPORTED_IMG_MIME = /^image\/(png|jpeg|jpg|gif|webp|avif|svg\+xml|bmp|x-icon|vnd\.microsoft\.icon|apng)(?:\s*;|$)/i;
const imageSourceInfo = n => {
  const tag = $.name(n);
  if ($.ns(n) === 1 && (tag === 'image' || tag === 'feImage')) {
    // setAttributeNS may install a namespaced href without a prefix.
    const url = findAttrNS(n, null, 'href')?.value ?? findAttrNS(n, NS[4], 'href')?.value ?? $.attr(n, 'xlink:href') ?? '';
    // An feImage shows an element of the page, too.
    return { url: tag === 'feImage' && /^[\t\n\f\r ]*#/.test(url) ? '' : url, d: 1 };
  }
  if (tag === 'video') return { url: !K.mediaDeferred(n) && $.attr(n, 'poster') || '', d: 1 };
  if (tag === 'embed' || tag === 'input') return { url: $.attr(n, 'src') || '', d: 1 };
  const p = $.parent(n);
  if (p && $.kind(p) === 1 && $.name(p) === 'picture') {
    for (const s of $.kids(p, true)) {
      if (s === n) break;
      if ($.name(s) !== 'source') continue;
      const ss = $.attr(s, 'srcset');
      if (!ss) continue;
      const m = $.attr(s, 'media');
      if (m && !$.media(K.mediaText ? K.mediaText(m) : m)) continue;
      const t = ($.attr(s, 'type') || '').trim();
      if (t && !SUPPORTED_IMG_MIME.test(t)) continue;
      const cands = parseSrcset(ss);
      if (!cands.length) continue;
      const picked = pickCandidate(cands, n, $.attr(s, 'sizes') || $.attr(n, 'sizes'), null);
      if (picked) return picked;
    }
  }
  const ss = $.attr(n, 'srcset');
  const srcAttr = $.attr(n, 'src');
  if (ss !== null) {
    const cands = parseSrcset(ss);
    const picked = pickCandidate(cands, n, $.attr(n, 'sizes'), srcAttr || null);
    if (picked) return picked;
  }
  return { url: srcAttr || '', d: 1 };
};
const imageSource = n => imageSourceInfo(n).url;
// Coalesce in-flight requests. Bound only completed entries, without
// evicting pending callbacks or dropping pixels still in use by the page.
const imageLoads = new Map();
// Embedded images can be decoded again without a network round trip.
// Bound their completed entries separately so frequent canvas exports
// don't evict external images or keep a second large working set alive.
const imageCache = {queue:[], bytes:0, limit:4194304};
const inlineCache = {queue:[], bytes:0, limit:1048576};
const shownBudget = 1048576;
let shownLength = 0, shownLimit = shownBudget;
K.clearImageCache = disabled => {
  K.cacheDisabled = disabled;
  imageLoads.clear();
  shownLength = 0;
  shownLimit = shownBudget;
  for (const cache of [imageCache, inlineCache]) cache.queue.length = cache.bytes = 0;
};
// Keep pending requests and completed images separate when their
// credentials, referrer policy or integrity checks differ.
const imageLoadKey = (url, opts) => opts
  ? JSON.stringify([url, opts.mode, opts.credentials, opts.policy, opts.integrity, opts.referrer])
  : 'no-cors\0' + url;
const imageOptions = n => imageOptionsOf($.attr(n, 'crossorigin'), $.attr(n, 'referrerpolicy'));
const imageOptionsOf = (co, policy) => {
  if (co === null && !policy) return;
  return {mode: co === null ? 'no-cors' : 'cors',
    credentials: co === null || lc(co) === 'use-credentials' ? 'include' : 'same-origin',
    policy: policy ? lc(policy) : undefined};
};
// A picture of an element outlives its entry for as long as something shows it.
// One that moves doesn't: setting it again starts it from the beginning.
// Its address is kept with it, so what is gone is dropped by total length.
const keepShown = (key, image) => {
  const shown = new Weak(image);
  hide(shown, 'deref', derefOf);
  imageLoads.set(key, { shown });
  if ((shownLength += key.length + 256) <= shownLimit) return;
  shownLength = 0;
  for (const [k, l] of imageLoads) if (l.shown) { if (l.shown.deref()) shownLength += k.length + 256; else imageLoads.delete(k); }
  shownLimit = 2 * shownLength + shownBudget;
};
const imageLoadOf = key => {
  const load = imageLoads.get(key);
  if (!load?.shown) return load;
  const image = load.shown.deref();
  if (image) return { result: { status: 200, width: image[1], height: image[2], image, body: '' } };
  imageLoads.delete(key);
};
// Both synchronous data URLs and completed requests own a cache entry.
// Eviction drops only that entry. Live elements keep their own descriptors.
const accountImage = (url, key, load, keep = false) => {
  const {image, body} = load.result;
  const bytes = 2 * url.length + (image ? 4 * image[1] * image[2] : 2 * (body || '').length);
  const cache = url.startsWith('data:') ? inlineCache : imageCache;
  cache.queue.push({key, load, bytes, keep: keep && !image?.[4] && image});
  cache.bytes += bytes;
  while (cache.queue.length > 64 || cache.bytes > cache.limit) {
    const old = cache.queue.shift();
    if (imageLoads.get(old.key) === old.load) { if (old.keep) keepShown(old.key, old.keep); else imageLoads.delete(old.key); }
    cache.bytes -= old.bytes;
  }
};
// Animated pictures that were loaded, by what decodes them. A page sees them move, but nothing is done for it until it's drawn.
const reels = [], Weak = G.WeakRef, derefOf = Weak.prototype.deref;
const moves = (image, file, coded) => { if (image?.[4]) { hide(image, REEL, { file, coded, start: K.now(), due: 0, state: [] }); const ref = new Weak(image); hide(ref, 'deref', derefOf); reels.push(ref); } return image; };
const runPictures = () => {
  for (let i = reels.length; i--;) {
    const image = reels[i].deref(), r = image?.[REEL];
    if (!r || r.due < 0) { reels.splice(i, 1); continue; }
    const time = Math.floor(K.now() - r.start);
    if (time >= r.due) r.due = $.runPicture(image, r.file, r.coded, time, r.state);
  }
};
const REEL = $.symbol('reel');
const imageRequest = (url, options) => ({ kind: 'image', url, method: 'GET', headers: [], body: null, mode: 'no-cors', ...options });
const imageRule = n => $.name(n) === 'embed' || $.name(n) === 'object' ? 'object' : 'img';
const loadImage = (url, cb, options, by, initiator = 'css') => {
  const key = imageLoadKey(url, options);
  const l = imageLoadOf(key);
  if (l && l.result) { Promise.resolve().then(() => cb(l.result)); return; }
  if (l) { l.waiting.push(cb); return; }
  const load = { result: null, waiting: [cb] };
  imageLoads.set(key, load);
  loadURL(by ? { ...imageRequest(url, options), by, rule: imageRule(by), checked: true, initiator } : { ...imageRequest(url, options), initiator, veiled: K.veiledSheets.has(options?.referrer) }, r => {
    const waiting = load.waiting;
    load.waiting = null;
    // Clearing the cache during a request must neither silence its
    // callbacks nor let its completion replace a newer entry.
    const current = imageLoads.get(key) === load;
    if (r.error) {
      if (current) imageLoads.delete(key);
    }
    else {
      const clean = u => u.startsWith('data:') || new URL(u).origin === K.originHere();
      const opaque = options?.mode !== 'cors' && (r.crossed || !clean(url) || !clean(r.url || url));
      const image = r.image || moves($.decodeImage(r.body || '', -1, false, opaque), r.body, false);
      r = load.result = { opaque, url: r.url, status: r.status, mime:r.mime || (!image && mimeOf({list:lowerHeaders(r.headers || [])})?.essence), width: r.width, height: r.height, image, body: image ? '' : r.body };
      // An <img> shows what comes with an error, too, but the next one asks again.
      if (current && (K.cacheDisabled || r.status >= 400)) imageLoads.delete(key);
      else if (current) accountImage(url, key, load);
    }
    for (const f of waiting) f(r);
  });
};
// The type and the bytes of a data: URL.
// Fragments select a view after decoding and are not part of the payload.
const dataOf = url => {
  const m = /^data:([^,]*?)(;base64)?,([^]*)$/i.exec(url.split('#',1)[0]);
  if (!m) return null;
  let body;
  try { body = m[2] ? G.atob(decodeURIComponent(m[3]).replace(/\s+/g, '')) : utf8(decodeURIComponent(m[3])); } catch { return null; }
  return { mime:m[1] || '', body };
};
const inlineImage = url => {
  const data = dataOf(url);
  if (!data) return null;
  const { mime, body } = data;
  const image = moves($.decodeImage(body, -1), body, false);
  return { status:200, mime, width:image ? image[1] : 0, height:image ? image[2] : 0, image, body:image ? '' : body };
};
// The root of an SVG image.
const drawingOf = (r, depth = 0) => {
  if (r.drawing !== undefined) return r.drawing;
  let root = null, text = '';
  // Only its type makes a picture a drawing.
  if (!('mime' in r) || /^image\/svg\+xml *(;|$)/i.test(r.mime)) {
    text = r.body || '';
    try { text = textOfBytes(text); } catch {}
    // The page must not get hold of it, so nothing here uses what it can replace in the DOM.
    if (/[<:]svg\b/.test(text)) try { const top = nextElement($.first(xmlDocument(text, 'image/svg+xml'))); if ($.name(top) === 'svg' && $.ns(top) === 1) root = top; } catch {}
  }
  // An image document has no active page loader. Its subimages can
  // contain inline data, but must not start external requests or scripts.
  if (root) {
    for (const n of $.query(root, 'image', true)) {
      if ($.ns(n) !== 1) continue;
      $.setState(n, $.state(n) | 16384);
      if (depth >= 8) continue;
      const src = $.attr(n, 'href') ?? $.attr(n, 'xlink:href');
      if (!src || !/^\s*data:/i.test(src)) continue;
      let url;
      try { url = new URL(src); } catch { continue; }
      const sub = inlineImage(url.href);
      if (!sub) continue;
      if (sub.image) $.showImage(n, sub.image[0]);
      else {
        const child = drawingOf(sub, depth + 1);
        if (child) $.showImage(n, child, fragmentId(url.hash.slice(1)));
      }
    }
  }
  if (root && /@font-face/i.test(text)) for (const n of $.query(root, 'style', true)) drawingFonts($.root(root), $.text(n));
  r.drawing = root;
  return root;
};
// What styles take from other SVG files, and other files show.
const PART_TAGS = new Set(['filter', 'clipPath', 'mask', 'marker', 'linearGradient', 'radialGradient', 'pattern']);
// The file that a <use> shows something of. It can be any XML.
const fileOf = r => {
  if (r.file !== undefined) return r.file;
  r.file = null;
  if (!r.error && r.status < 400 && !r.opaque && /^(?:image\/svg\+xml|(?:text|application)\/xml|[^;]*\+xml) *(;|$)/i.test(r.mime || '')) {
    let text = r.body || '';
    try { text = textOfBytes(text); } catch {}
    try { const d = xmlDocument(text, 'image/svg+xml'); if (!$.query(d, 'parsererror', false)) r.file = d; } catch {}
    // Its pictures load with the styles, once something shows them.
    if (r.file) for (const n of $.query(r.file, 'image', true)) if ($.ns(n) === 1) $.setState(n, $.state(n) & ~16384);
  }
  return r.file;
};
const useFile = (i, raw, source) => {
  let url, id;
  try {
    url = new URL(raw, source || K.baseURL());
    id = fragmentId(url.hash.slice(1));
    url.hash = '';
  } catch {}
  const got = (doc, base) => {
    const node = doc && (id ? $.byId(doc, id) : nextElement($.first(doc)));
    $.imageGot(i, -1, node && $.ns(node) === 1 ? node : null, 0, 0, false, base);
    const user = node && doc !== document && $.query(document, 'use', true).find(n => ($.attr(n, 'href') ?? $.attr(n, 'xlink:href') ?? '').trim() === raw);
    if (user) svgFileTracks(doc, user);
    tellUses();
  };
  if (!url || url.protocol === 'data:') { got(null); return; }
  if (url.href === K.url.split('#')[0]) { got(document); return; }
  const options = { mode: 'same-origin', credentials: 'same-origin' };
  if (source && /^https?:/.test(source)) options.referrer = source;
  K.pending++;
  K.cssPending++;
  loadImage(url.href, r => {
    got(fileOf(r), r.url || url.href);
    K.cssPending--;
    K.settle();
  }, options, undefined, 'use');
};
// Other browsers look for the files with the next frame. A script can still
// change a <use> until then.
let tellingUses = false;
const tellUses = () => {
  if (tellingUses) return;
  tellingUses = true;
  setTimeout(() => {
    tellingUses = false;
    const told = $.usesTold();
    for (let i = 0; i < told.length; i += 2) fireSimple(told[i], told[i + 1] ? 'load' : 'error');
  }, 16);
};
// Fetches the images the styles ask for.
K.cssPending = 0;
K.cssPlaces = [];
K.cssImages = (now, print, hidden) => {
  K.fontsNow(now);
  if ($.usesTold(true)) tellUses();
  for (const [i, raw, filter, source] of $.imageWants(print, hidden)) {
    if (filter === 2) { useFile(i, raw, source); continue; }
    const part = filter === 1 || filter === 4;
    let u, options;
    if (/["']\s*(?:cross-origin|integrity|referrer-policy)\(/i.test(raw)) {
      const parsed = CSSV.parseUrlFn(CSSV.tokenize('url(' + raw + ')')[0]);
      if (!parsed) { $.imageGot(i, -1); continue; }
      u = parsed.url;
      options = cssRequestOptions(parsed);
    } else {
      u = unquote(raw).replace(/\\(?:\r\n|[\n\r\f])/g, '').replace(/\\(?:([0-9a-f]{1,6})\s?|(.))/gi, (_, x, c) => (x ? String.fromCodePoint(parseInt(x, 16)) : c));
    }
    let url, id;
    try {
      if (u && u[0] !== '#') {
        const target = new URL(u, source || K.baseURL());
        if (source && /^https?:/.test(source)) options = {...options, referrer:source};
        // The site of a mask, a gradient or the like must allow its use.
        if (filter > 2 && options?.mode !== 'cors') options = {...options, mode:'cors', credentials:'same-origin'};
        if (part) {
          // Share one inert document per request, but select each filter
          // independently. Explicit cross-origin modifiers require CORS.
          id = decodeURIComponent(target.hash.slice(1));
          target.hash = '';
          if (options?.mode !== 'cors') options = {...options, mode:'same-origin', credentials:'same-origin'};
        }
        url = target.href;
      }
    } catch {}
    if (!url) { $.imageGot(i, -1); continue; }
    K.cssPlaces[i] = url;
    // An old attribute can ask for it too.
    const wall = document.body && $.attr(document.body, 'background'), initiator = wall && wall === u ? 'body' : 'css';
    K.pending++;
    K.cssPending++;
    loadImage(url, r => {
      if (part) {
        const root = !r.error && r.status < 400 && !r.opaque && /^image\/svg\+xml *(;|$)/i.test(r.mime) ? drawingOf(r) : null;
        const node = root && $.byId($.root(root), id);
        $.imageGot(i, -1, node && $.ns(node) === 1 && PART_TAGS.has($.name(node)) ? node : null);
      } else {
        const image = !r.error && r.status < 400 ? r.image : null, drawing = image || r.error || r.status >= 400 ? null : drawingOf(r);
        $.imageGot(i, image ? image[0] : -1, drawing, undefined, undefined, r.opaque);
        K.lookAgain?.();
      }
      K.cssPending--;
      K.settle();
    }, options, undefined, initiator);
  }
  if (print) K.fontsNow(false);
};
const imgPending = new WeakSet();
const clearImage = (n, failed = false) => {
  $.showImage(n, -1);
  if (($.name(n) === 'img' || $.name(n) === 'input') && $.ns(n) === 0) $.natural(n, null, failed);
  else if ($.name(n) === 'video') $.natural(n, null);
};
const ASKED_AT = $.symbol('where a script asked for it');
// What an <img> has size for: its picture's size, less its density.
const sizeImage = (n, info, r, density) => {
  info.density = density;
  if (info.svg) {
    const style = inlineStyle(info.svg);
    [info.w, info.h] = $.natural(n, info.svg, style.width, style.height, style.fontSize, info.frag, density);
    return;
  }
  const raw = r.image ? r.image.slice(1) : [r.width || 0, r.height || 0];
  info.w = density !== 1 ? Math.floor(raw[0] / density) : raw[0];
  info.h = density !== 1 ? Math.floor(raw[1] / density) : raw[1];
  $.natural(n, info.w, info.h);
};
// The page's load event waits for a request that holds it, as long as the
// image still wants what it asked for.
const letGoImage = info => { if (info?.holds) { info.holds = false; info.home.settle(); } };
const imageGone = (n, prev) => { hide(n, imageInfo, null); clearImage(n); letGoImage(prev); };
// Images with loading=lazy, which load once they are near what is shown.
let imageWatch = null, lazySwept = 0;
const lazyImages = new Set(), lazyBusy = new Set();
const imageLazy = n => $.name(n) === 'img' && $.ns(n) === 0 && lc($.attr(n, 'loading') || '') === 'lazy' && K.may('scripts');
const imageAwake = n => { lazyImages.delete(n); imageWatch.unobserve(n); };
const imageLater = n => {
  imageWatch ??= new IntersectionObserver(l => {
    for (const e of l) if (e.isIntersecting && lazyImages.has(e.target)) imageNow(e.target);
  }, { rootMargin: '1250px', scrollMargin: '1250px' });
  // Those that left their document come back here when they return.
  if (lazyImages.size > 2 * lazySwept + 64) {
    for (const o of [...lazyImages]) if (!$.connected(o)) imageAwake(o);
    lazySwept = lazyImages.size;
  }
  if (!$.connected(n)) return;
  lazyImages.add(n);
  imageWatch.observe(n);
};
const imageNow = n => {
  imageAwake(n);
  const info = n[imageInfo];
  if (info?.later) { lazyBusy.add(n); info.later(); }
};
// The loading attribute changed. What waited loads what it chose back then.
K.imageDue = n => {
  const info = n[imageInfo];
  if (!info?.later || lc($.attr(n, 'loading') || '') === 'lazy') return;
  info.home.imageAwake(n);
  info.later();
};
K.imageAwake = n => { if (lazyImages.has(n)) imageAwake(n); };
// A capture shows what is in view, also when it comes before the next frame.
K.lazyImagesShown = () => {
  if (!K.loaded) return;
  const w = G.innerWidth, h = G.innerHeight;
  for (const n of [...lazyImages, ...lazyBusy]) {
    if (!$.connected(n) || !$.rects(n).length) continue;
    const r = $.rect(n);
    if (r[0] > w || r[1] > h || r[0] + r[2] < 0 || r[1] + r[3] < 0) continue;
    const info = n[imageInfo];
    if (lazyImages.has(n)) imageNow(n);
    if (!info || info.done || info.shown) continue;
    K.cssPending++;
    info.shown = () => { K.cssPending--; };
  }
};
// Images that chose among several pictures choose again when the window
// changes, and those with sizes=auto when their own size does.
let fitting = [], fitSwept = 0, fitFor = '';
const FITS = $.symbol('chooses again'), fitSize = { watch: null };
const imageFits = n => {
  if (n[FITS] === K) return;
  hide(n, FITS, K);
  const ref = new Weak(n);
  hide(ref, 'deref', derefOf);
  if (fitting.length > 2 * fitSwept + 64) { fitting = fitting.filter(r => r.deref()); fitSwept = fitting.length; }
  fitting.push(ref);
};
const environment = () => G.innerWidth + ' ' + G.innerHeight + ' ' + vpDim()[4];
K.imagesFitSoon = () => { if (fitting.length) K.scheduleMediaCheck(); };
let mediaTurn = 0;
const imagesFit = () => {
  if (!fitting.length) return;
  const now = environment() + ' ' + mediaTurn;
  if (now === fitFor) return;
  fitFor = now;
  for (const r of [...fitting]) {
    const n = r.deref();
    if (n && n[FITS] === K && n[imageInfo]?.home === K) runImageUpdate(n, false, true);
  }
};
K.mediaTurned = () => { mediaTurn++; for (const k of K.childFrames()) k.mediaTurned(); };
const imageSizeWatch = n => {
  fitSize.watch ??= new ResizeObserver(l => {
    for (const { target: n } of l) {
      if (!$.connected(n)) { fitSize.watch.unobserve(n); hide(n, AUTO_WIDTH, undefined); }
      else if (n[imageInfo]?.home === K && $.rects(n).length) runImageUpdate(n, false, true);
    }
  });
  fitSize.watch[WATCH].own = true;
  fitSize.watch.observe(n);
};
const autoSized = n => {
  if (!imageLazy(n)) return false;
  const auto = e => /^\s*auto\s*(?:,|$)/i.test($.attr(e, 'sizes') || '');
  if (auto(n)) return true;
  const p = $.parent(n);
  return !!p && $.kind(p) === 1 && $.name(p) === 'picture' && $.kids(p, true).some(s => $.name(s) === 'source' && auto(s));
};
// Its document's window. A document that no window shows has none.
const imageHome = n => (K.docs || K.realms || K.hasFrames?.() ? homeOf(n) : K);
// `refit` is when only what surrounds the image changed: the same picture
// tells no events then, and one that fails changes nothing.
const runImageUpdate = (n, force, refit = false) => {
  const isImg = $.name(n) === 'img' && $.ns(n) === 0;
  const { url: s, d: density } = imageSourceInfo(n);
  const options = imageOptions(n);
  const prev = n[imageInfo];
  if (isImg) {
    const p = $.parent(n);
    if ($.attr(n, 'srcset') !== null || p && $.kind(p) === 1 && $.name(p) === 'picture') {
      if (!fitting.length) fitFor = environment() + ' ' + mediaTurn;
      imageFits(n);
      if ($.connected(n) && autoSized(n)) imageSizeWatch(n);
    }
  }
  if (!s) {
    if (refit) return;
    if (isImg && $.attr(n, 'src') === '' && (force || !prev)) {
      // It is a broken image without an address.
      if (prev) clearImage(n);
      hide(n, imageInfo, { done: true, ok: false, w: 0, h: 0, src: s, currentSrc: '', density, home: K });
      letGoImage(prev);
      setTimeout(() => { if (!imageSource(n)) fireSimple(n, 'error'); }, 0);
    } else if (prev && !(isImg && prev.done && prev.src === '' && $.attr(n, 'src') === '')) imageGone(n, prev);
    decodesOver(n, false);
    return;
  }
  const url = resolved(s, n);
  if (url === null) {
    if (refit) return;
    if ($.ns(n) === 1 || $.name(n) === 'img' || $.name(n) === 'input') clearImage(n, true);
    hide(n, imageInfo, { done: true, ok: false, w: 0, h: 0, src: s, currentSrc: s, density, home: K });
    letGoImage(prev);
    decodesOver(n, false);
    setTimeout(() => fireSimple(n, 'error'), 0);
    return;
  }
  const key = imageLoadKey(url, options);
  if (!force && prev && prev.key === key) {
    if (prev.later && prev.home !== K) prev.home.imageAwake(n);
    else if (prev.later) { prev.density = density; imageLater(n); return; }
    else {
      if (prev.density === density) return;
      if (refit || !prev.done) { if (prev.ok && prev.from) sizeImage(n, prev, prev.from, density); else prev.density = density; return; }
    }
  }
  // Coming into a document is no reason to look its address up again.
  if (!force && !refit && prev && prev.home === K && prev.src === s && prev.density === density && prev.key === imageLoadKey(prev.url, options)) {
    if (prev.later) imageLater(n);
    return;
  }
  if (prev?.later) prev.home.imageAwake(n);
  // What an image document shows is what its policy came with.
  if (/^http/.test(url) && dangles(s) || policies.length && !(K.contentType.startsWith('image/') && url === K.url) && !allowed(n, imageRule(n), url, true, { place: n[ASKED_AT] })) {
    if (refit) return;
    if ($.ns(n) === 1 || $.name(n) === 'img' || $.name(n) === 'input') clearImage(n, true);
    hide(n, imageInfo, { done: true, ok: false, w: 0, h: 0, src: s, currentSrc: url, key, density, url, home: K });
    letGoImage(prev);
    decodesOver(n, false);
    if ($.name(n) !== 'video') setTimeout(() => fireSimple(n, 'error'), 0);
    return;
  }
  const info = hide(n, imageInfo, { done: false, ok: false, w: 0, h: 0, url, src: s, currentSrc: url, key, density, refit, home: K });
  const here = imageLoadOf(key)?.result;
  const hash = url.indexOf('#'), frag = hash < 0 ? '' : fragmentId(url.slice(hash + 1));
  const show = r => {
    if (n[imageInfo] !== info || ($.name(n) === 'video' && n[MOVIE]?.pixels && !n[MOVIE].poster)) return;
    info.done = true;
    // One that was there before its element shows is loaded once that shows.
    info.at = r !== here && $.connected(n) ? K.now() : 0;
    info.ok = !r.error && (r.status < 400 || isImg);
    info.cors = options?.mode === 'cors';
    if (info.ok) {
      const image = r.image;
      const svg = image ? null : drawingOf(r);
      if (svg && $.query(svg, 'animate, set', false)) {
        info.drawing = svg;
        svgImageTracks(svg,n);
      }
      info.from = { image, width: r.width, height: r.height };
      info.pixels = image;
      info.svg = svg; info.frag = frag; info.opaque = r.opaque;
      sizeImage(n, info, r, info.density);
      info.image = image ? image[0] : -1;
      if (image || svg) $.showImage(n, image ? image[0] : svg, image ? '' : frag, r.opaque && !info.cors);
      if (!image && !svg && (!info.w || r.status >= 400)) info.ok = false;
      K.lookAgain?.();
    }
    if (!info.ok && ($.ns(n) === 1 || $.name(n) === 'img' || $.name(n) === 'input')) clearImage(n, true);
    if (!info.ok && $.name(n) === 'video') K.posterGone(n);
  };
  const told = () => {
    lazyBusy.delete(n);
    if (info.shown) { info.shown(); info.shown = null; }
    if (n[imageInfo] !== info) return;
    if (refit && !info.ok && prev?.done) { hide(n, imageInfo, prev); if (prev.ok) { sizeImage(n, prev, prev.from, prev.density); $.showImage(n, prev.svg || prev.image, prev.svg ? prev.frag : '', prev.opaque && !prev.cors); } return; }
    decodesOver(n, info.ok);
    if ($.name(n) !== 'video') fireSimple(n, info.ok ? 'load' : 'error');
  };
  if (here && here.status < 400) { letGoImage(prev); show(here); setTimeout(told, 0); return; }
  const start = () => {
    info.later = null;
    if (url.startsWith('data:')) {
      const known = imageLoadOf(key), r = known?.result || inlineImage(url);
      if (r) {
        // A pending CSS load with this key still owns its waiting callbacks.
        if (!K.cacheDisabled && !known) {
          const load = { result: r, waiting: null };
          imageLoads.set(key, load);
          accountImage(url, key, load, true);
        }
        show(r);
        setTimeout(told, 0);
        return;
      }
    }
    loadImage(url, r => { letGoImage(info); show(r); told(); }, options, n, $.name(n));
  };
  if (isImg && imageLazy(n)) {
    info.later = start;
    letGoImage(prev);
    imageLater(n);
    return;
  }
  info.holds = true;
  K.pending++;
  letGoImage(prev);
  start();
  if (info.done) letGoImage(info);
};
// Promises of decode() for the picture an element is about to show.
const DECODES = $.symbol('decodes');
const cannotDecode = () => new DOMException('The source image cannot be decoded.', 'EncodingError');
const decodesOver = (n, ok) => {
  const l = n[DECODES];
  if (!l) return;
  hide(n, DECODES, undefined);
  for (const d of l) ok ? d.resolve() : d.reject(cannotDecode());
};
K.decodeImage = n => {
  const d = pledge(true), asked = n[imageInfo];
  if (asked && !asked.done) { if (!n[DECODES]) hide(n, DECODES, []); n[DECODES].push(d); return d.promise; }
  // It may change to another picture before this turn of the page ends.
  const look = () => {
    const i = n[imageInfo];
    if (!i || asked && i.url && i.url !== asked.url) d.reject(cannotDecode());
    else if (i.done) i.ok ? d.resolve() : d.reject(cannotDecode());
    else { if (!n[DECODES]) hide(n, DECODES, []); n[DECODES].push(d); }
  };
  const turn = () => { if (imgPending.has(n)) Promise.resolve().then(turn); else look(); };
  Promise.resolve().then(turn);
  return d.promise;
};
// Pictures of a document that nothing shows don't load. They do once
// their elements come to one that is shown.
K.imagesAdopted = top => {
  if ($.kind(top) !== 1 && $.kind(top) !== 11) return;
  const l = $.first(top) ? $.query(top, 'img', true) : [];
  if ($.kind(top) === 1 && $.name(top) === 'img') l.push(top);
  for (const n of l) if (!n[imageInfo]) K.image(n);
};
K.image = (n, force = false) => {
  if (policies.length) {
    if ($.name(n) === 'embed' && !$.attr(n, 'src')) emptyPlugin(n);
    const place = $.thrownAt(null, true);
    hide(n, ASKED_AT, place[0] ? place : undefined);
  }
  // SVG images have a DOM load lifecycle. Don't also fetch them as CSS URLs.
  if ($.ns(n) === 1) {
    const state = $.state(n);
    if (!(state & 16384)) $.setState(n, state | 16384); // NS_DOM_IMAGE
  }
  const update = () => {
    const home = imageHome(n);
    if (home) home.updateImage(n, force);
    else if (n[imageInfo]) { decodesOver(n, false); imageGone(n, n[imageInfo]); }
  };
  if (!force) { if (!imgPending.has(n)) update(); return; }
  const s = imageSource(n), prev = n[imageInfo];
  if (!s) {
    decodesOver(n, false);
    if (prev) imageGone(n, prev);
  } else {
    const url = resolved(s, n);
    const p = $.parent(n);
    const simple = $.attr(n, 'srcset') === null && !(p && $.kind(p) === 1 && $.name(p) === 'picture');
    // What is here, or on its way already, needs no wait.
    const load = url && (simple || prev?.url === url) ? imageLoadOf(imageLoadKey(url, imageOptions(n))) : null;
    if (load && (!load.result || load.result.status < 400)) {
      if (prev?.url !== url) decodesOver(n, false);
      update();
      return;
    }
    decodesOver(n, false);
    if (prev?.later) prev.home.imageAwake(n);
    // The request before this one holds the load event until the new one does.
    hide(n, imageInfo, { done: false, ok: false, w: 0, h: 0, url: '', src: '', currentSrc: prev?.currentSrc || '', home: prev?.holds ? prev.home : K, holds: prev?.holds });
    if (prev) prev.holds = false;
  }
  if (imgPending.has(n)) return;
  imgPending.add(n);
  Promise.resolve().then(() => { imgPending.delete(n); update(); });
};
K.updateImage = (n, force = true) => runImageUpdate(n, force);
K.style = (n, parsed) => {
  if (policies.length && !allowed(n, 'style')) {
    K.detachSheet(n);
    $.setValue(n, '');
    hide(n, K.REFUSED_SHEET, true);
    queueTask(() => fireSimple(n, 'error'));
    return;
  }
  if (n[K.REFUSED_SHEET]) hide(n, K.REFUSED_SHEET, false);
  if (n[IMPORTED] || $.value(n) !== null) { $.setValue(n, null); hide(n, IMPORTED, 0); }
  const type = $.attr(n, 'type');
  if (type && lc(type) !== 'text/css') { if ($.ns(n) === 1) { K.detachSheet(n); $.setValue(n, ''); hide(n, IMPORTED, ++importSeq); } return; }
  K.detachSheet(n);
  const text = $.text(n);
  // Both parser-created and dynamically inserted sheets delay window load.
  K.pending++;
  // A stylesheet load is a resource task. Scheduling a timer here can
  // push discovery of its images past the first render on a clock tick.
  const loaded = () => queueTask(() => { fireSimple(n, 'load'); K.settle(); });
  const hasAt = text.includes('@');
  if (!hasAt || !/@import/i.test(text)) {
    let loweredText = null;
    if (hasAt && /@supports/i.test(text) || DECLS.whole(text) !== text) { hide(n, IMPORTED, ++importSeq); loweredText = giveText(n, text); }
    if (n[RULED] || (hasAt && /@(font-face|supports)/i.test(text))) readFonts(n, text, K.baseURL(), loweredText);
    if ($.attr(n, 'title')) K.preferSheet(n);
    loaded();
    return;
  }
  const turn = hide(n, IMPORTED, ++importSeq);
  const held = (parsed || holdsDrawing(n, false)) && mediaFits($.attr(n, 'media'));
  if (parsed && $.attr(n, 'media') && !$.media($.attr(n, 'media'))) parsed = false;
  if (parsed) K.sheets++;
  if (held && $.closest(n, 'head')) drawAfter(n, IMPORTED, parsed);
  withImports(text, K.baseURL(), [], (t, chunks) => {
    if (n[IMPORTED] === turn) { const loweredText = giveText(n, t, text, K.baseURL(), chunks); readFonts(n, t, K.baseURL(), loweredText); K.preferSheet(n); }
    K.sheetsDrawn(n, turn);
    if (parsed) { K.sheets--; parse(); }
    loaded();
  }, hide(n, IMPORTS, new Map()), held);
};
const IMPORTED = $.symbol('imported');
let importSeq = 0;

// ------------------------------------------------------------ scripts
K.pending = 0;
const LINE = $.symbol('line'), COLUMN = $.symbol('column'), TWICE = $.symbol('attribute given twice');
const trimmed = v => lc(v.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, ''));
// An old way to say when a script runs. Only what comes to "now" still does.
const forLater = n => {
  if ($.ns(n)) return false;
  const target = $.attr(n, 'for'), event = $.attr(n, 'event');
  return target !== null && event !== null && (trimmed(target) !== 'window' || !/^onload(\(\))?$/.test(trimmed(event)));
};
const isClassic = n => classicType($.attr(n, 'type'), $.attr(n, 'language'), $.ns(n) === 1);
const classicType = (type, lang, svg) => {
  if (type === null) {
    if (svg || lang === null || lang === '') return true;
    return isJsMime('text/' + lc(lang));
  }
  if (type === '') return true;
  return isJsMime(trimmed(type));
};
const isModule = n => lc($.attr(n, 'type') || '') === 'module';
const isImportMap = n => lc($.attr(n, 'type') || '') === 'importmap';
// The URL of an external script, or null if what it says is not one.
const scriptURL = n => { const src = scriptSource(n); if (src && /[^ \t\n\f\r]/.test(src)) try { return new URL(src, K.baseURL()).href; } catch {} return null; };
const scriptSource = n => $.ns(n) === 1 ? $.attr(n, 'href') ?? $.attr(n, 'xlink:href') : $.attr(n, 'src');
// How a script element's request is made. What the script imports goes the
// same way, except that it always needs the other site's leave.
const scriptOptions = (n, parsed = true) => { const o = fetchOptions($.attr(n, 'crossorigin'), $.attr(n, 'referrerpolicy')); return policies.length ? { ...o, nonce: usableNonce(n), parsed } : o; };
const fetchOptions = (co, policy) => {
  return { mode: co === null ? 'no-cors' : 'cors', credentials: co !== null && lc(co) === 'use-credentials' ? 'include' : 'same-origin', policy: referrerPolicy(policy) };
};
// Runs a classic script. For one from a URL, `r` is the response and
// `options` how it was asked for.
const runScript = (n, text, quiet, r, options) => {
  if (K.scriptsDisabled) return;
  const line = r ? 1 : n[LINE] || 1, base = K.baseURL();
  const url = r ? r.asked : K.url;
  const prev = K.currentScript, q = K.quiet;
  K.currentScript = $.kind($.root(n)) === 11 ? null : n;
  K.quiet = quiet;
  if (r?.muted) mutedURLs.add(url);
  else if (mutedURLs.size) mutedURLs.delete(url);
  // What it throws is told before the jobs that it queued run.
  const run = () => { try { $.run(text, url, line, rememberScript, scriptHost(r ? r.redirected && r.url || url : base, options || scriptOptions(n), !!r?.muted)); } catch (e) { report(e); } };
  try { K.scriptTimed('classic-script', url, [K, '', url, 0, line, 1], run); }
  finally { K.currentScript = prev; K.quiet = q; }
  if (r) $.checkpoint(); // its load event comes after the jobs it queued
};
// A script is prepared for a particular document. Removing it from the
// tree alone does not cancel it, but adoption into a different document
// suppresses both evaluation and the load/error steps at execution time.
const scriptJob = (n, job) => {
  const owner = document;
  return () => { if (docOf(n) === owner) job(); };
};
// Loads a module script's graph; run() gets a function that evaluates it.
const moduleScript = (n, run, parsed, text) => {
  const src = scriptSource(n);
  const url = src === null ? undefined : scriptURL(n);
  if (url === undefined ? !inlineRuns(n, text, parsed) : !allowed(n, 'script', url, parsed)) { run(scriptJob(n, () => fireSimple(n, 'error'))); return; }
  K.pending++;
  if (src !== null && holdsDrawing(n, false)) K.holdsRender(url);
  const m = src === null ? inlineModule(text, n[LINE] || 1, scriptOptions(n, parsed)) : fetchModule(url, undefined, scriptOptions(n, parsed), $.attr(n, 'integrity') ?? undefined, true);
  const ran = () => { $.checkpoint(); if (src !== null) fireSimple(n, 'load'); };
  // The jobs it queued before it failed come first.
  const failed = e => { const place = errorPlace(e); Promise.reject(e).catch(() => report(e, false, place)); };
  // In a task of its own, whether or not there was anything to wait for.
  const ready = job => queueTask(() => { run(scriptJob(n, job)); K.settle(); });
  loadGraph(m).then(() => ready(() => {
    K.reportModulePhase(m.url, 'evaluation');
    // The load event does not wait for a top-level await.
    try { writeless(() => evalModule(m))?.catch(e => report(e)); } catch (e) { failed(e); }
    ran();
  }), f => ready(() => {
    K.reportModulePhase(m.url, f?.fetch ? 'fetch' : 'resolution');
    if (f.fetch) fireSimple(n, 'error'); else { report(f.e, false, f.at); ran(); }
  }));
};
// Gives cb the text of a classic script and the response, or null.
const fetchScript = (n, options, cb, parsed = true) => {
  const url = scriptURL(n);
  if (!allowed(n, 'script', url, parsed) || dangles(scriptSource(n) ?? '')) { setTimeout(() => cb(null), 0); return; }
  K.pending++;
  const done = r => { r.asked = url; if (!r.error && r.status < 400) cb(r.body || '', r); else cb(null); K.settle(); };
  const integrity = $.attr(n, 'integrity') || '', charset = $.attr(n, 'charset') || undefined;
  if (holdsDrawing(n, parsed && $.attr(n, 'async') === null && $.attr(n, 'defer') === null)) K.holdsRender(url);
  loadURL({ kind: 'script', url, method: 'GET', headers: [], body: null, ...options, integrity, charset, by: n, checked: true, parsed }, done);
};
// Scripts a page adds with async set to false run in the order it added them.
let scriptOrder = [];
const inOrder = () => {
  const job = { run: null };
  scriptOrder.push(job);
  return go => {
    job.run = go;
    // A script here can add others, or make the next one ready.
    while (scriptOrder[0]?.run) { const { run } = scriptOrder.shift(); run(); }
  };
};
// A script element became connected, or got its source, other than by the parser.
K.script = n => {
  if (K.scriptsDisabled) return;
  const st = $.state(n);
  if (st & 16 || !$.connected(n) || docOf(n) !== document) return;
  const src = scriptSource(n);
  // A default policy sees the text first, and may change the element too.
  const text = src === null ? scriptText(n) : '';
  if (src === null && !text || $.state(n) & 16) return;
  if (isImportMap(n)) { $.setState(n, st | 16); if (inlineRuns(n, text, false)) K.importMap(text); return; }
  if (!isClassic(n) && !isModule(n)) return;
  hide(n, FORCE_ASYNC, forcedAsync(n));
  const ordered = $.name(n) === 'script' && !$.ns(n) && !n.async;
  $.setState(n, st | 16);
  if (!isModule(n) && ($.attr(n, 'nomodule') !== null || forLater(n))) return;
  if (src !== null && scriptURL(n) === null) { queueTask(() => fireSimple(n, 'error')); return; }
  if (isModule(n)) { moduleScript(n, ordered ? inOrder() : go => go(), false, text); return; }
  if (src === null) { if (inlineRuns(n, text, false)) runScript(n, text); return; }
  const owner = document;
  const turn = ordered ? inOrder() : go => go(), options = scriptOptions(n, false);
  fetchScript(n, options, (t, r) => turn(() => {
    if (docOf(n) !== owner) return;
    if (t === null) { fireSimple(n, 'error'); return; }
    runScript(n, t, true, r, options);
    fireSimple(n, 'load');
  }), false);
};
const setReady = s => {
  K.readyState = s;
  if (document[LIST]?.get('readystatechange')?.length || document[HAND]?.readystatechange || G[LIST]?.get('readystatechange')?.length) {
    fireSimple(document, 'readystatechange');
  }
};
// Makes the shadow root that a template with a shadowrootmode asks for, or
// answers null if its host can't have one.
const attachDeclared = (host, t) => {
  const mode = lc($.attr(t, 'shadowrootmode') || '');
  if (!host || $.kind(host) !== 1 || $.shadow(host, false) || !/^(open|closed)$/.test(mode) || !canHost(host) || registryFor(host)?.[CE_DATA].defs.get(customName(host))?.noShadow) return null;
  const has = a => $.attr(t, a) !== null;
  const adoptedAttr = $.attr(t, 'shadowrootadoptedstylesheets');
  const s = makeShadow(host, mode, { declared: true, registry: has('shadowrootcustomelementregistry') ? null : undefined, delegatesFocus: has('shadowrootdelegatesfocus'), clonable: has('shadowrootclonable'), serializable: has('shadowrootserializable'), slotAssignment: lc($.attr(t, 'shadowrootslotassignment') || '') === 'manual' ? 'manual' : 'named', referenceTarget: $.attr(t, 'shadowrootreferencetarget'), adoptedStylesheetsAttr: adoptedAttr });
  if (adoptedAttr) adoptDeclared(s, adoptedAttr);
  return s;
};
const adoptDeclared = (s, list) => {
  const sheets = [];
  for (const token of list.trim().split(/\s+/).filter(Boolean)) {
    let url = null;
    try { url = K.resolveImport?.(token, K.baseURL()) || new URL(token, K.baseURL()).href; } catch {}
    if (url && /^data:text\/css/i.test(url)) {
      const comma = url.indexOf(',');
      if (comma >= 0) {
        const meta = url.slice(5, comma), raw = url.slice(comma + 1);
        const css = /;base64/i.test(meta) ? atob(raw) : decodeURIComponent(raw);
        const sh = new G.CSSStyleSheet();
        sh.replaceSync(css);
        sheets.push(sh);
      }
    }
  }
  if (sheets.length) s.adoptedStyleSheets = sheets;
};
// For markup that is parsed in one go, the templates are looked at afterwards.
const declareShadow = t => {
  const s = attachDeclared($.parent(t), t), content = t.content;
  if (!s) { declareShadows(content); return; }
  removeNode(t);
  declareShadows(content);
  const flag = $.noRegistry(s), none = flag === 1 || flag === 2, registry = none ? null : registryFor(s);
  if (none) { for (const n of $.query(content, '*', true)) if (!$.noRegistry(n)) $.noRegistry(n, 1); }
  else registryAfter(content, registry, docOf(s));
  keepRegistries = none;
  try { insertNode(s, content, null); } finally { keepRegistries = false; }
};
const declareShadows = root => { for (const x of $.query(root, 'template', true)) if ($.ns(x)) continue; else if ($.attr(x, 'shadowrootmode') !== null) { if ($.parent(x) !== root) declareShadow(x); } else declareShadows(x.content); };
// The document's parser. It stops at each script, which may write more source
// to come before the rest.
const parser = { on: false, constructing: false, updating: false, lines: 0, busy: false, rest: '', later: [], written: '', closed: true, level: 0, wait: null, style: null, deferred: [], xml: null, seen: [], shadows: new Set(), go: () => parse(), sheets: () => K.sheets > 0 };
// A stopped parser keeps the nodes it already produced. The current
// script finishes, but pending scripts and the rest of the input do not.
let loadGeneration = 0;
const stopParsing = () => {
  loadGeneration++;
  if (parser.on) parser.aborted = true;
  parser.on = false;
  parser.closed = true;
  parser.network = null;
  parser.rest = parser.written = '';
  parser.later = [];
  parser.wait = parser.style = null;
  parser.deferred.length = 0;
  parser.shadows.clear();
  forgetAhead(true);
  K.parsed = K.loadedSoon = true;
  setReady('complete');
};
// `own` is the page's stop(), not a client's.
K.stopLoading = (own = false) => {
  K.navigating = false;
  if (K.initialBlank) K.frameParent?.stopInitialFrame(K.framePlace, false);
  K.dropURL(false);
  if (K.abortNavigation) K.abortNavigation();
  cancelRefresh();
  const loading = K.readyState !== 'complete';
  // Stopping a subframe releases its parent's load delay. If only
  // children were outstanding, the parsed parent still fires load.
  const finish = loading && K.parsed && K.pending > 0 && K.stopFrameLoads() && !K.pending;
  // Release a same-process parent's load delay before stop() returns.
  // An asynchronous host reply could instead release a replacement frame.
  const local = loading && !finish && K.localLoad && !!K.frameParent;
  $.post('stop', JSON.stringify({ loading: loading && !finish, local, ...(own && {own, ...askedBy()}) }));
  if (finish) { K.loadedSoon = true; finishLoad(); }
  else if (loading) {
    stopParsing();
    if (local) K.frameParent.localFrameLoaded(K.framePlace, K, true);
  }
};
const mayHaveDef = n => !!registryFor(n)?.[CE_DATA].defs.has(customName(n));
// What the parser's new elements need done. A stream's (`by`) don't hold up
// the document's scripts.
const settleParsed = (by = parser, list = by === parser && parser.xml ? parser.seen.splice(0) : $.seen()) => {
  const own = by === parser;
  if (own) {
    // A style element whose text is still to come counts once it is there.
    if (parser.style) { list = [parser.style, ...list]; parser.style = null; }
    const last = list[list.length - 1];
    if (last && parser.on && $.name(last) === 'style' && !$.first(last)) { parser.style = last; list = list.slice(0, -1); }
  }
  // The first image to load may need styles. Those must not ask for SVG images too.
  for (const n of list) if (($.name(n) === 'image' || $.name(n) === 'feImage') && $.ns(n) === 1) $.setState(n, $.state(n) | 16384);
  if (K.attrGuard) guardParsed(list);
  for (const n of list) {
    if (!$.connected(n)) continue;
    const name = $.name(n);
    if ($.attr(n,'autofocus')!==null) K.offerAutofocus(n);
    if ((name === 'animate' || name === 'animateMotion' || name === 'animateTransform' || name === 'set') && $.ns(n) === 1) svgMount(n);
    else if (isPermissionTag(name)) K.permissionAttached(n);
    else if (name === 'link') K.link(n, own);
    else if (name === 'img' || (name === 'embed' && !K.isEmbedFrame(n)) || ($.ns(n) === 1 && (name === 'image' || name === 'feImage')) || (name === 'input' && lc($.attr(n, 'type') || '') === 'image')) K.image(n);
    else if (name === 'audio' || name === 'video') {
      K.media(n);
      if (name === 'video' && $.attr(n, 'poster')) K.image(n);
    }
    else if (name === 'source' || name === 'track') {
      const up = $.parent(n);
      if (up instanceof HTMLMediaElement) name === 'track' ? K.syncTextTracks(up) : K.mediaSource(up);
    }
    else if (name === 'input') K.checkParsed(n);
    else if (name === 'iframe' || name === 'frame' || name === 'object' || (name === 'embed' && K.isEmbedFrame(n))) K.frameChanged(n);
    else if (name === 'style') K.style(n, own);
    else if (name === 'meta') {
      K.meta(n, own);
    }
    else if (name === 'template') { if ($.attr(n, 'shadowrootmode') !== null) declareShadow(n); else declareShadows(n.content); }
    else if (name === 'option' || name === 'selectedcontent') K.choiceParsed(n);
    else if ((customs.size || K.scoped) && mayHaveDef(n)) {
      upgrade(n, true);
      if (K.attrGuard) K.hideNonce(n);
      // What its constructor put in a shadow tree is in the document from now on.
      const inside = $.shadow(n, false);
      if (inside) upgradeTree(inside);
    }
  }
  // The parser links native nodes without going through insertInto.
  // Refresh only IDs with observers, before the next parser script,
  // without requesting mutation records for every ordinary element.
  const ids = treeState.faceReactions && document[CE_FORM_IDS];
  if (ids?.size) {
    const batch = [];
    for (const id of ids.keys()) ceRetarget(batch, document, id);
    ceFlush(batch);
  }
};
// A script element the parser came to: run it, or note what it waits for.
const parsedScript = (n, by = parser) => {
  if (K.scriptsDisabled) return;
  if ($.state(n) & 16 || !$.connected(n)) return;
  const src = scriptSource(n), own = src === null ? childText(n) : '';
  // What the parser read is trusted, but not what a script put in meanwhile.
  if (n[SCRIPT_TEXT] === undefined && !n[FILLED]) hide(n, SCRIPT_TEXT, own);
  const text = src === null ? scriptText(n) : '';
  if (src === null && !text) return;
  if (isImportMap(n)) { $.setState(n, $.state(n) | 16); if (docOf(n) === document && inlineRuns(n, text)) K.importMap(text); return; }
  if (!isClassic(n) && !isModule(n)) return;
  const later = $.attr(n, 'async') !== null;
  $.setState(n, $.state(n) | 16);
  // A parser can still have an open element that another document
  // adopted before this script arrived.
  if (docOf(n) !== document) return;
  if (!isModule(n) && ($.attr(n, 'nomodule') !== null || forLater(n))) return;
  if (src !== null && scriptURL(n) === null) { queueTask(() => fireSimple(n, 'error')); return; }
  if (isModule(n)) {
    if (later) { moduleScript(n, go => go(), true, text); return; }
    const job = { run: null };
    by.deferred.push(job);
    moduleScript(n, go => { job.run = go; by.go(); }, true, text);
    return;
  }
  if (src === null) {
    if (!inlineRuns(n, text)) return;
    const run = scriptJob(n, () => runScript(n, text));
    if (by.sheets()) by.wait = { get run() { return by.sheets() ? null : run; } };
    else run();
    return;
  }
  const job = { run: null };
  const owner = document, options = scriptOptions(n);
  const ready = (t, r) => () => {
    if (docOf(n) !== owner) return;
    if (t === null) fireSimple(n, 'error');
    else { runScript(n, t, later || by !== parser, r, options); fireSimple(n, 'load'); }
  };
  if (later) {
    awaitedScripts.add(n);
    fetchScript(n, options, (t, r) => { awaitedScripts.delete(n); ready(t, r)(); });
    return;
  }
  if ($.attr(n, 'defer') !== null) by.deferred.push(job);
  else by.wait = { get run() { return by.sheets() ? null : job.run; } };
  // A stream goes on in a task, also when the script was there already.
  const come = (t, r) => { job.run = ready(t, r); by.go(); };
  fetchScript(n, options, by === parser ? come : (t, r) => queueTask(() => come(t, r)));
};
const runParsed = f => {
  const outer = parser.written;
  parser.written = '';
  parser.level++;
  try { f(); }
  finally {
    parser.level--;
    if (parser.closing && !parser.level) { parser.closing = false; parser.closed = true; }
    parser.written += outer;
    // Finish this script's jobs before the parser inserts more nodes.
    // The VM defers a nested checkpoint while author script is running.
    $.checkpoint();
  }
};
// Parser edits bypass insertBefore. Queue them before the microtask
// checkpoint for the next script, preserving siblings as of each edit.
const parseHTML = (html, final, prepared) => {
  let records = null;
  if (observers.length) {
    // The form registry only needs a single wakeup per parser batch.
    // Avoid allocating wrappers for every parsed node in that case.
    if (observers.length !== 1 || !K.batchForms(observers[0])) records = [];
  }
  // A constructor can attach its shadow tree before the parser has
  // inserted any light children. Reassign only roots whose host changed.
  const slots = K.shadows ? [] : null;
  const script = html === null ? $.parseEnd(records, slots) : $.feed(html, final, records, customs.size, prepared, slots, quietTree());
  K.openParsed();
  if (slots?.length) for (const root of new Set(slots)) assignSlots(root);
  tellParsed(records);
  // The slots of a shadow root whose markup is still coming.
  for (const root of parser.shadows) assignSlots(root);
  return script;
};
// The parser stops at every script, custom element and patch, and is then
// given what is left again. Long sources go to it in pieces, so that this
// does not copy all of the source each time. A piece ends before a "<", which
// keeps each text in one node and one record.
const PIECE = 32768;
const inPieces = text => {
  const pieces = [];
  let at = 0;
  while (text.length - at > 2 * PIECE) {
    const end = text.indexOf('<', at + PIECE);
    if (end < 0) break;
    pieces.push(text.slice(at, end));
    at = end;
  }
  pieces.push(at ? text.slice(at) : text);
  return pieces;
};
// The unfinished source with the next piece. A long token doubles what it
// takes, so that reading it from the start again stays cheap.
const withNext = (left, later) => {
  let n = 0, size = 0;
  while (n < later.length && size <= left.length) size += later[n++].length;
  return left + (n === 1 ? later.shift() : later.splice(0, n).join(''));
};
const addSource = text => {
  if (text.includes('\r')) text = text.replace(/\r\n?/g, '\n');
  look.more = true;
  look.left += text.length;
  look.from += text.length;
  if (parser.later.length) { for (const piece of inPieces(text)) parser.later.push(piece); return; }
  parser.later = inPieces(parser.rest + text);
  parser.rest = parser.later.shift();
};
// Is there nobody to tell when nodes go, but for observers? They get records.
const quietTree = () => !K.shadows && !ranges.length && !iterators.length && !treeState.faceReactions && !treeState.editLog;
const tellParsed = records => {
  // What was put in a node that is gone by now is still told.
  if (records) for (let i=0; i<records.length; i+=5) if (records[i+1] && !records[i+4]) watchRemoved(records[i+1], records[i]);
  if (records) for (let i=0; i<records.length; i+=5) {
    const parent=records[i], n=records[i+1], prev=records[i+2], next=records[i+3];
    if (!n) { record('characterData', parent, { old: prev ?? '' }); continue; }
    if (records[i+4]) record('childList', parent, {added:nodeList([n]), prev, next});
    else {
      if (K.docs) { const d = docOf(parent); if (d !== document) hide(n, OWNER, d); }
      record('childList', parent, {removed:nodeList([n]), prev, next});
    }
  }
};
// An array from feed() says what the parser stopped for. This does it, and
// returns the node that the parser goes on with.
// Where the text of the scripts and styles that the parser made starts.
const placeParsed = lines => {
  const list = $.places();
  for (let i = 0; i < list.length; i += 4) {
    const n = list[i];
    hide(n, LINE, 1 + lines + list[i + 1]);
    hide(n, COLUMN, 1 + list[i + 2]);
    if (list[i + 3]) hide(n, TWICE, true);
  }
};
const answerParsed = (what, by, written) => {
  // The old content that a <template for> replaces.
  if (what[0] === false) {
    const held = parser.constructing;
    by.constructing = parser.constructing = parser.updating = true;
    try { for (let i = 1; i < what.length; i++) if ($.parent(what[i])) removeNode(what[i]); }
    finally { by.constructing = false; parser.constructing = held; parser.updating = false; }
    return null;
  }
  // The start of a declarative shadow root, and its end.
  if (what[0] === true) {
    const s = attachDeclared(what[2], what[1]);
    if (s) by.shadows.add(s);
    return s;
  }
  if (what[0] === null) { by.shadows.delete(what[1]); return null; }
  return constructParsed(what, by, written);
};
// An array from feed() that starts with a name is a pending custom start
// tag. Keep the token and the rest of the input in JS while the constructor runs. Nested
// fragment parsing is then free to use the native tokenizer buffers.
const constructParsed = (tag, by, written, keep = null) => {
  const name = tag[0], attrs = [];
  for (let i = 1; i < tag.length; i += 2) if (!keep || keep[(i - 1) / 2]) attrs.push(tag[i], tag[i + 1]);
  let is = null;
  if (!name.includes('-')) for (let i = 0; i < attrs.length; i += 2) if (attrs[i] === 'is') is = attrs[i + 1];
  const held = parser.constructing;
  by.constructing = parser.constructing = true;
  try {
    if (!written) $.checkpoint();
    const el = makeElement(document, name, is === null ? undefined : { is }, !written);
    for (let i = 0; i < attrs.length; i += 2) $.setAttr(el, attrs[i], attrs[i + 1]);
    for (let i = 0; i < attrs.length; i += 2) attrChanged(el, attrs[i], null, attrs[i + 1]);
    // The constructor may have put it somewhere.
    if ($.parent(el)) removeNode(el);
    return el;
  } finally { by.constructing = false; parser.constructing = held; }
};
// The same for a document in XML, whose reader sets the attributes.
const constructXML = (name, is) => {
  const def = customs.size && customs.get(name.includes('-') ? name : is);
  if (!def || def.tag !== name) return null;
  const held = parser.constructing;
  parser.constructing = true;
  try {
    settleParsed();
    $.checkpoint();
    return makeElement(document, name, is === null ? undefined : { is }, true);
  } finally { parser.constructing = held; }
};
// Source a script writes: it comes before what is left.
const parseWritten = h => {
  const later = inPieces(parser.written + h);
  parser.written = later.shift();
  let prepared = null;
  while (!parser.wait) {
    const n = parseHTML(parser.written, false, prepared);
    prepared = null;
    parser.written = $.rest();
    settleParsed();
    if (!n) {
      if (!later.length) return;
      parser.written = withNext(parser.written, later);
      continue;
    }
    if (n === true) continue; // inserted, before the first child
    if (Array.isArray(n)) { prepared = answerParsed(n, parser, true); continue; }
    runParsed(() => parsedScript(n));
  }
  parser.written += later.join('');
};
// Parse on as far as the scripts allow.
const parse = () => {
  if (parser.busy) return;
  parser.busy = true;
  let prepared = null;
  try {
    for (;;) {
      if (parser.wait) {
        const run = parser.wait.run;
        if (!run) { lookAhead(); return; }
        parser.wait = null;
        runParsed(run);
        takeWritten();
        continue;
      }
      if (parser.on) {
        let n = null;
        if (parser.xml) {
          try { n = parser.xml(); } catch (e) { if (!e.xml) throw e; parser.xml = () => null; xmlFailed(document, e.message); }
        } else {
          n = parseHTML(parser.rest, parser.closed && !parser.later.length, prepared);
          prepared = null;
          placeParsed(parser.lines);
          parser.lines += $.feedLines();
          parser.rest = n || !parser.closed || parser.later.length ? $.rest() : '';
        }
        settleParsed();
        if (initialPosition && document.body) restorePosition(false);
        if (n === true) continue;
        if (Array.isArray(n)) { prepared = answerParsed(n, parser, false); continue; }
        if (n) {
          // No script runs yet, so what observers write now replaces the document.
          const generation = loadGeneration;
          parser.between = true;
          try { $.checkpoint(); } finally { parser.between = false; }
          if (generation !== loadGeneration) return;
          runParsed(() => parsedScript(n));
          takeWritten();
          continue;
        }
        if (parser.later.length) { parser.rest = withNext(parser.rest, parser.later); continue; }
        if (!parser.closed) return;
        parser.on = false;
        // The images of what came last ask in a job of their own.
        if (ahead.size || askedFor.size) queueTask(() => forgetAhead(false));
        if (!parser.xml) parseHTML(null, true);
        parser.shadows.clear();
        settleParsed();
        K.times.domInteractive ??= K.now();
        setReady('interactive');
        K.fontsParsed();
        if (K.sheets === 0) K.fontsNow(2);
      }
      while (parser.deferred.length) {
        if (!parser.deferred[0].run || K.sheets > 0) return;
        parser.deferred.shift().run();
      }
      if (K.parsed) return;
      const generation = loadGeneration;
      K.times.domContentLoadedEventStart ??= K.now(); $.lifecycle('DOMContentLoaded');
      if (document[LIST]?.get('DOMContentLoaded')?.length || G[LIST]?.get('DOMContentLoaded')?.length) fireSimple(document, 'DOMContentLoaded', true);
      K.times.domContentLoadedEventEnd ??= K.now();
      if (K.inFrame) K.sizeFrame();
      if (generation !== loadGeneration) return;
      K.parsed = true;
      K.startWorkerMessages();
      K.settle(true);
      return;
    }
  } finally { parser.busy = false; }
};
K.boot = () => { settleParsed(); look.left = look.from = parser.rest.length; addSource(''); parse(); };
K.documentChunk = r => {
  if (!parser.on || r.documentStream !== parser.network) return;
  addSource(r.text);
  if (r.end) { parser.network = null; parser.closed = true; }
  parse();
};
// While a script holds the parser up, the source after it is read for what
// the page is going to load. All of that is then fetched side by side.
const newLook = () => ({
  left: 0, // how much of the end of the source is still to be read
  from: 0, // and how much there was of it where the reading started
  more: false, // is there more to read than last time?
  state: [0, null, 0, 0, 0, 0],
  // What the source read ahead says about the page, and an open <picture>.
  base: null, referrer: undefined, policies: [], maps: false, picture: null,
});
let look = newLook();
const LOOK_SIZE = 1 << 18; // read at a time
// The last `n` units of the source.
const sourceEnd = n => {
  const parts = [];
  for (let i = parser.later.length; i-- && n > 0;) { const p = parser.later[i]; parts.push(p.length > n ? p.slice(p.length - n) : p); n -= p.length; }
  if (n > 0) parts.push(parser.rest.slice(-n));
  return parts.reverse().join('');
};
const sourceLeft = () => parser.later.reduce((n, p) => n + p.length, parser.rest.length);
// The parser went past what was read.
const catchUp = size => {
  if (size < look.left) { look.more = true; look.left = size; look.state = [0, null, 0, 0, 0, 0]; look.picture = null; }
  if (size < look.from) look.from = size;
};
// What scripts wrote comes before what is left.
const takeWritten = () => {
  if (!parser.written) return;
  catchUp(sourceLeft());
  parser.rest = parser.written + parser.rest;
  parser.written = '';
};
const sourceStart = n => {
  let text = parser.rest.slice(0, n);
  for (let i = 0; text.length < n && i < parser.later.length; i++) text += parser.later[i].slice(0, n - text.length);
  return text;
};
const lookAhead = () => {
  if (parser.xml || !parser.on) return;
  const size = sourceLeft();
  catchUp(size);
  // A script wrote something before what was read already.
  if (size > look.from) wantAhead(sourceStart(size - look.from), [0, null, 0, 0, 0, 0]);
  look.from = size;
  if (!look.left || !look.more) return;
  look.more = false;
  const text = sourceEnd(look.left);
  let done = 0;
  if (text.length > LOOK_SIZE) { done = wantAhead(text.slice(0, LOOK_SIZE), look.state); look.more = !!done; }
  look.left -= done || wantAhead(text, look.state);
};
// Reads a piece of source. Returns how much of it is done with.
const wantAhead = (text, state) => {
  const found = [], done = $.scanAhead(text, state, found), pictures = [];
  let base;
  const address = v => {
    if (!v) return null;
    base ??= look.base ?? K.baseURL();
    try { const u = new URL(v, base); return /^https?:$/.test(u.protocol) ? u.href : null; } catch { return null; }
  };
  // Asks for it, unless something in the source did so before.
  const want = (kind, nonce, o) => {
    const way = wayOf(o);
    if (askedFor.has(way) || !allowedAhead(kind, o.url, nonce, look.policies)) return;
    askedFor.add(way);
    askAhead(o, look.referrer && !o.policy ? { ...o, policy: look.referrer } : o);
  };
  const image = (v, a, name = 'img') => {
    const url = address(v);
    if (!url) return;
    const options = imageOptionsOf(a.crossorigin ?? null, a.referrerpolicy ?? null);
    if (!imageLoadOf(imageLoadKey(url, options))) pictures.push([a.nonce, { ...imageRequest(url, options), initiator: name }]);
  };
  const candidate = (a, src) => {
    if (!a.srcset || /^\s*auto\b/i.test(a.sizes || '')) return null;
    const list = parseSrcset(a.srcset);
    return list.length ? pickCandidate(list, null, a.sizes, src)?.url : null;
  };
  const module = (url, a) => {
    const options = fetchOptions(a.crossorigin ?? null, a.referrerpolicy), integrity = a.integrity ?? undefined;
    if (look.maps || look.referrer || look.policies.length) want('script', a.nonce, moduleRequest(url, undefined, options, integrity));
    else if (allowedAhead('script', url, a.nonce, [])) K.fetchModule(url, undefined, options, integrity);
  };
  for (let i = 0; i < found.length;) {
    const name = found[i], svg = !!(found[i + 1] & 1), shadow = !!(found[i + 1] & 2), a = { __proto__: null };
    const end = i + 3 + 2 * found[i + 2];
    for (i += 3; i < end; i += 2) a[found[i]] = found[i + 1];
    switch (name) {
      case 'base':
        if (shadow || a.href === undefined || look.base || $.query(document, 'base[href]', false)) break;
        base = undefined;
        try { look.base = new URL(a.href, K.base || K.url).href; } catch {}
        break;
      case 'meta':
        if (shadow || !a.content) break;
        if (lc(a['http-equiv'] || '') === 'content-security-policy') { if (!K.bypassCSP) look.policies.push(...readPolicies(a.content, { meta: true })); }
        else if (lc(a.name || '') === 'referrer') look.referrer = referrerPolicy(a.content.trim()) ?? look.referrer;
        break;
      case 'script': {
        const src = svg ? a.href ?? a['xlink:href'] : a.src, type = lc(a.type || '');
        if (type === 'importmap') look.maps = true;
        const url = address(src);
        if (!url) break;
        if (type === 'module') { module(url, a); break; }
        if (!classicType(a.type ?? null, a.language ?? null, svg) || a.nomodule !== undefined || (a.for !== undefined && a.event !== undefined)) break;
        want('script', a.nonce, { kind: 'script', url, method: 'GET', headers: [], body: null,
          ...fetchOptions(a.crossorigin ?? null, a.referrerpolicy), integrity: a.integrity || '', charset: a.charset || undefined });
        break;
      }
      case 'link': {
        const rels = lc(a.rel || '').split(/\s+/), url = address(a.href), attr = k => a[k] ?? null;
        if (!url && !a.imagesrcset) break;
        if (rels.includes('stylesheet')) {
          if (rels.includes('alternate') || a.disabled !== undefined || (a.type && lc(a.type.split(';')[0].trim()) !== 'text/css') || !mediaFits(a.media)) break;
          want('style', a.nonce, linkRequest('stylesheet', url, attr));
        } else if (rels.includes('preload')) {
          const request = preloadRequest(attr, address);
          if (request) want(PRELOAD_CSP[lc(a.as)], a.nonce, request);
        } else if (rels.includes('modulepreload') && moduleTypeOf(a.as) === undefined) module(url, a);
        break;
      }
      case 'picture': look.picture = { url: null }; break;
      case '/picture': look.picture = null; break;
      case 'source': {
        const p = look.picture;
        if (!p || p.url || !a.srcset || !mediaFits(a.media) || (a.type && !SUPPORTED_IMG_MIME.test(a.type.trim()))) break;
        p.url = candidate(a, null);
        break;
      }
      case 'img':
      case 'image':
        if (svg) image(a.href ?? a['xlink:href'], a, 'image');
        else if (lc(a.loading || '') !== 'lazy') image(look.picture?.url || candidate(a, a.src || null) || a.src, a);
        break;
      case 'input': if (lc(a.type || '') === 'image') image(a.src, a, 'input'); break;
      case 'video': image(a.poster, a, 'video'); break;
    }
  }
  // What the page can't be shown without goes first.
  for (const [nonce, o] of pictures) want('img', nonce, o);
  return done;
};
// document.open, write and close.
const clearDocumentListeners = (d, keepWindow = false) => {
  if (d === document && !keepWindow) clearListeners(G);
  if (!anyNodeListeners && !$.walkNext(d, d, -4)) return;
  const roots = [d];
  while (roots.length) {
    const root = roots.pop();
    for (let n = root; n; n = $.walkNext(n, root, -2)) {
      clearListeners(n);
      if (K.shadows && $.kind(n) === 1) {
        const shadow = $.shadow(n, false);
        if (shadow) roots.push(shadow);
      }
    }
  }
};
K.open = (d, keepWindow = false) => {
  // Its frame may be loading another document into its place.
  const comingInstead = d === document && K.initialBlank && K.frameParent?.stopInitialFrame(K.framePlace);
  if (d === document && K.initialBlank && !parser.constructing && !unloading && !going()) {
    // What is written into it makes a document of its own.
    K.initialBlank = false;
    $.post('replaceInitial', '{}');
  }
  if (d === document && parser.constructing) fail('InvalidStateError', 'The parser is constructing a custom element');
  // What scripts wrote so far goes when one of them opens the document again.
  const again = parser.scripted && parser.on && !parser.busy && !parser.closed;
  const replacing = d === document && (again || parser.between && !parser.level || parser.network && !parser.busy);
  if (d === document && (unloading || going() || parser.aborted || (parser.on && !replacing) || parser.level)) return;
  if (replacing && parser.network) {
    $.post('cancelDocument', JSON.stringify({loaderId:parser.network}));
  }
  clearDocumentListeners(d, keepWindow);
  if (d !== document) { for (const c of $.kids(d, false)) removeNode(c); hide(d, WRITTEN, ''); return; }
  // document.open() from another same-origin window adopts the entry
  // document's URL without its fragment. The existing session-history
  // entry keeps its URL until a history operation replaces it.
  let gone = false;
  for (let k = K; k; k = k.frameParent) gone ||= !!k.left;
  const owner = gone ? null : $.incumbent();
  if (owner && owner !== G && owner.document && owner.document !== d) {
    const url = owner.document.URL.split('#')[0];
    if (/^https?:/.test(url) && new URL(url).origin === K.originHere()) {
      K.url = url;
      K.base = null;
    }
  }
  if (!keepWindow) $.post('documentOpened', JSON.stringify({ url: K.url }));
  if (K.navigating || comingInstead) K.stopLoading();
  if (comingInstead) K.stopRequests();
  cancelRefresh();
  forgetAhead(true);
  look = newLook();
  for (const c of $.kids(d, false)) removeNode(c);
  $.focus(null);
  Object.assign(parser, { on: true, busy: false, between: false, closing: false, cr: false, lines: 0, rest: '', later: [], written: '', closed: false, network: null, scripted: true, wait: null, style: null, deferred: [], shadows: new Set() });
  $.parseOpen(d, replacing, K.srcdoc);
  loadGeneration++;
  K.dropURL(false);
  K.parsed = false; K.loadedSoon = false; K.loaded = K.loadComplete = false;
  K.readyState = 'loading';
  // The initial empty document reports no load of its own. The one that
  // replaces it does. The host reports the load of an <object>.
  if (K.frameParent && !K.svgObject) { K.localLoad = true; K.frameParent.frameReopened(K.framePlace, K); }
};
K.write = (d, h) => {
  if (d === document && parser.constructing) fail('InvalidStateError', 'The parser is constructing a custom element');
  if (d !== document) {
    if (d[WRITTEN] === undefined) K.open(d);
    else if (d[WRITTEN] && d[WROTE] !== $.html(d, false, false)) {
      // The page changed it meanwhile, so this only adds to what is there.
      const body = $.query(d, 'body', false);
      if (body) { adjacent(body, 'beforeend', fragmentFrom(body, h), 'write'); hide(d, WROTE, $.html(d, false, false)); return; }
    }
    if (!d[WRITTEN] && !h) return;
    hide(d, WRITTEN, d[WRITTEN] + h); for (const c of $.kids(d, false)) removeNode(c); $.parse(d, null, d[WRITTEN]); if (ONLY_DOCTYPE.test(d[WRITTEN])) for (const c of $.kids(d, false)) if ($.kind(c) === 1) removeNode(c); if (docInfo(d)?.shadows) declareShadows(d); K.openParsed(); for (const s of $.query(d, 'script', true)) $.setState(s, $.state(s) | 16); K.showChoices(d); hide(d, WROTE, $.html(d, false, false)); return; }
  if (parser.aborted || K.quiet || going()) return; // scripts that load on their own write nothing
  if (parser.level) { parseWritten(h); return; }
  if (!parser.on || parser.between || (parser.network && !parser.busy)) K.open(d);
  // A line end can be split between two calls.
  if (parser.cr && h[0] === '\n') h = h.slice(1);
  if (h) parser.cr = h.endsWith('\r');
  addSource(h);
  parse();
};
K.close = d => {
  if (d === document && parser.constructing) fail('InvalidStateError', 'The parser is constructing a custom element');
  if (d !== document) {
    if (d[WRITTEN] && ONLY_DOCTYPE.test(d[WRITTEN])) { for (const c of $.kids(d, false)) removeNode(c); $.parse(d, null, d[WRITTEN]); }
    hide(d, WRITTEN, undefined);
    return;
  }
  if (K.quiet || !parser.on || parser.network || parser.closed) return;
  // A script that was written ends the document once it has run itself.
  if (parser.level) { parser.closing = true; return; }
  parser.closed = true;
  parse();
};
// The root element comes with the first tag or text, or with the end.
const ONLY_DOCTYPE = /^\s*<!doctype[^<>]*>\s*$/i;
const WRITTEN = $.symbol('written'), WROTE = $.symbol('what was written');
// Every outermost <svg> of the document hears that it has loaded.
const svgLoaded = () => {
  const found = [];
  for (const n of $.query(document, K.xmlDocs ? '*' : 'svg', true)) if ($.ns(n) === 1 && $.name(n) === 'svg' && !svgRootOf(n) && (n[LIST]?.get('load')?.length || handlerOf(n, 'load'))) found.push(n);
  for (const n of found) fireSimple(n, 'load');
};
const finishLoad = () => {
  const firstFrame = initialScript;
  // The empty document that a frame or popup starts with tells nobody.
  const still = K.initialBlank && !firstFrame && (K.inFrame || !!K.opener);
  initialScript = false;
  // Only text is searched for what a directive says.
  if (pendingDirective && /^text\/(?:html|plain)$/.test(K.contentType)) {
    const target = updateFragmentTarget(pendingDirective);
    pendingDirective = null;
    if (target.n) K.revealFragment(target);
  } else if (K.url.includes('#')) {
    const target = updateFragmentTarget(K.url);
    if (target.n && initialHash === K.url) K.revealFragment(target);
  }
  initialHash = pendingDirective = null;
  K.loaded = true;
  K.svgEpoch = K.now();
  if (svgTracks.size) svgSample();
  K.times.domComplete ??= K.now(); setReady('complete');
  K.times.loadEventStart ??= K.now();
  if (!still) svgLoaded();
  if (!still && hasWinListener('load')) fireDocument(new Event('load')); K.times.loadEventEnd ??= K.now();
  if (initialControls && !K.left) K.restoreControls(initialControls);
  initialControls = null;
  K.finishNavigationTiming();
  if (K.svgObject && K.contentType === 'image/svg+xml') K.sendIntrinsic();
  if (K.inFrame) K.sizeFrame(true);
  $.lifecycle('load');
  if (firstFrame) embedder.initialFrameLoaded(K.framePlace);
  else if (K.frameParent && K.localLoad)
    K.frameParent.localFrameLoaded(K.framePlace, K);
  if (!still && !K.left && hasWinListener('pageshow')) fireDocument(new PageTransitionEvent('pageshow', { bubbles:true, cancelable:true }));
  // Navigation from the load listener of the embedding element or from
  // pageshow still replaces this entry.
  K.loadComplete = true;
  if (!K.left && initialPosition) restorePosition(true);
  if (!K.revealed && hasWinListener('pagereveal')) scheduleFrame();
  // Nothing is worked out for this alone, since most pages have no use for it.
  K.lookForSwap(true);
  if (!K.watchLeave && !K.left && (hasWinListener('pagehide') || hasWinListener('unload'))) K.watchForLeave();
  if (!K.watchStay && !K.left && hasWinListener('beforeunload')) K.watchForStay();
  if (K.loaded) armRefresh();
};
// One resource finished; fire load when nothing is outstanding.
K.settle = (first, immediate = false) => {
  if (!first) K.pending--;
  if (K.parsed && K.pending <= 0 && !K.loadedSoon) {
    K.loadedSoon = true;
    const generation = loadGeneration;
    const complete = () => {
      if (generation !== loadGeneration) return;
      if (!K.loaded) K.cssImages(true);
      if (K.pending > 0) { K.loadedSoon = false; return; }
      finishLoad();
    };
    if (initialScript || immediate) complete();
    else queueTask(complete);
  }
};
// A sandbox that makes an origin of its own for the document keeps it from
// what the real one has stored.
const seal = () => {
  for (const k of ['localStorage', 'sessionStorage']) getter(k, () => fail('SecurityError', `Failed to read the '${k}' property from 'Window': The document is sandboxed and lacks the 'allow-same-origin' flag.`));
  K.cookieGet = () => fail('SecurityError', "Failed to read the 'cookie' property from 'Document': The document is sandboxed and lacks the 'allow-same-origin' flag.");
  K.cookieSet = () => fail('SecurityError', "Failed to set the 'cookie' property on 'Document': The document is sandboxed and lacks the 'allow-same-origin' flag.");
};
// The host calls start(url, html, options) to commit a document.
K.start = (url, html, o) => {
  K.navigating = false;
  if (o.initialWindow && K.initialBlank) {
    // The document itself is replaced. Keep references to its old tree
    // valid and cancel any deferred load of the empty document.
    loadGeneration++;
    K.dropURL(false);
    cancelRefresh();
    hide(document, DOC, {url:K.url, type:K.contentType, charset:K.charset, quirks:$.quirks()});
    document = K.document = $.document(true);
    K.located(document);
    K.parsed = K.loadedSoon = K.loaded = K.loadComplete = false;
    K.readyState = 'loading';
    K.times = {};
    K.pending = 0;
    parser.aborted = false;
    parser.lines = 0;
    hist.length = 0;
    historyHead = 0;
    currentState = null;
  }
  if (o.debugMask !== undefined) {
    watchingScripts = true;
    $.debugMask(o.debugMask);
  }
  if (o.asyncDepth) $.asyncDepth(o.asyncDepth);
  if (o.violationLimits) K.watchViolations(o.violationLimits);
  K.disableScripts(!!o.scriptsDisabled);
  K.cacheDisabled = !!o.cacheDisabled;
  o = o || {};
  K.revealed = false;
  K.inbound = o.transition || null;
  if (K.inbound) scheduleFrame();
  K.hostIDB = !!o.hostIDB;
  K.hostCache = o.hostIDB !== undefined || !!embedder?.hostCache;
  K.crossOriginIsolated = !!o.crossOriginIsolated;
  K.secure = o.secure;
  K.hidden = o.hidden === undefined && o.frame && embedder ? !!embedder.hidden : !!o.hidden;
  K.tabBlurred = o.tabBlurred === undefined && o.frame && embedder ? !!embedder.tabBlurred : !!o.tabBlurred;
  K.popupChain = o.popupChain ?? (o.frame && embedder?.popupChain || 0);
  // Time begins where the navigation did.
  const ago = o.times?.ago ?? 0;
  originTicks = $.clockTicks() - Math.round(ago * 10);
  hide(document, KEEPER, K); K.url = fragmentURL(url); K.origin = Math.floor(Date.now() - ago); K.sandbox = o.sandbox || null;
  if (K.sandbox && embedder) (treeState.sandboxed ??= new WeakMap()).set(G, K);
  K.originRecord = null;
  K.base = o.base;
  // Blank and srcdoc documents inherit the creator's live origin.
  // Assigning document.domain must not change the network/storage origin.
  const inherited = embedder && /^about:/.test(K.url) && K.may('same-origin');
  K.mediaCluster = inherited ? embedder.mediaCluster : o.mediaCluster;
  K.domainRecord = inherited ? embedder.domainRecord : {domain:null};
  K.originAgentCluster = inherited ? embedder.originAgentCluster :
    !K.may('same-origin') || K.crossOriginIsolated || (o.originAgentCluster ?? G.isSecureContext);
  const secure = o.worker?.service ? true : G.isSecureContext;
  if (!secure) {
    K.insecure();
    navInsecure();
    delete G.AudioEncoder;
    delete G.AudioDecoder;
    delete G.VideoEncoder;
    delete G.VideoDecoder;
    delete G.ImageDecoder;
    delete G.ImageTrack;
    delete G.ImageTrackList;
    delete G.Worklet;
  }
  K.offline = !!o.offline; K.tellsLocal = !!o.tellsLocal; K.referrer = o.referrer || ''; K.userAgent = o.userAgent; K.emulated = o.emulated ?? embedder?.emulated ?? {}; for (const changed of K.emulationWatchers) changed(K.emulated, {}); K.touchPoints = o.touch || 0; if (K.touchPoints) touchHandlers(); K.opener = o.opener; K.bypassCSP = !!o.bypassCSP; if (embedder) K.docs = true; if (embedder && /^about:/.test(url)) { if (!o.base) K.base = embedder.baseURL(); for (const [k, v] of embedder.cookies()) cookies.set(k, v); K.userAgent = embedder.userAgent; K.referrer = o.referrer || embedder.url; }
  if (o.frame) K.enterFrame(o.frame);
  if (o.worker) { K.enterWorker(o); return; }
  if (o.jsshell) { K.enterJsShell(o); return; }

  // Register the window's receivers before processing response headers.
  // CSP reads location.origin while establishing the policy's own origin.
  bindDocument(document);
  bindWindow(G);
  bindHistory(historyObj);
  bindLocation(location);
  bindNavigator(navigatorObj);
  bindExternal(external_);
  for (const store of storageObjects) {
    weakSet(treeState.storage, store.proxy, store);
    weakSet(treeState.storage, store.api, store);
  }

  K.serviceClient(o.service);
  K.statusCode = o.status ?? (/^https?:/.test(url) ? 200 : 0);
  K.setPolicies(o.csp ?? (embedder && /^about:/.test(url) ? embedder.policyList() : []), o.endpoints);
  if (o.links) headerLinks(o.links);
  K.times.domLoading = 0;
  K.times.url = K.url;
  if (!o.initialWindow) K.visibilityEntry(0);
  if (o.times) K.navigationTimes(o.times);
  K.localLoad = o.frame?.localLoad;
  K.isSubframe = !!o.frame;
  if (o.frame?.sight) K.setFrameSight?.(o.frame.sight);
  K.tabHistory = o.tabHistory;
  if (K.frameParent) K.historyGroup = K.frameParent.historyGroup;
  if (o.histLen) K.historyChanged({at:o.histIndex, length:o.histLen});
  if (o.windowName !== undefined) windowName = o.windowName;
  restoreHistory(o.session, url);
  K.refreshActivation?.();
  K.lastModified = o.lastModified ?? null;
  if (o.refresh) scheduleRefresh(o.refresh, 'httpHeaderRefresh');
  // Only process initial text directives in a top-level browsing context,
  // which nobody else opened unless the user made them.
  // Same-document navigations can subsequently indicate text in a frame.
  pendingDirective = url !== K.url && !o.frame && (!o.opener || o.gesture) ? url : null;
  if (K.url.includes('#')) $.target(fragmentId(K.url.slice(K.url.indexOf('#') + 1)) || null); else $.target(null);
  for (const [k, v] of o.cookies || []) cookies.set(k, v);
  if (!embedder || localPopup) for (const kind of ['localStorage', 'sessionStorage']) {
    const restore = localPopup && kind === 'sessionStorage' && o.sessionStorage;
    if (restore) storeClear(K.stores[kind]);
    if (!embedder || restore) for (const [k, v] of (o[kind] || [])) storeSet(K.stores[kind], k, v);
  }
  K.stillHidden = o.blockHiddenPlayback;
  K.fullscreenAllowed = o.fullscreenAllowed ?? embedder?.fullscreenAllowed ?? true;
  if (o.fullscreenAllowed === undefined && K.fullscreenAllowed && o.allow) {
    // A synchronous initial blank document shares its creator's origin.
    for (const item of o.allow.split(';')) {
      const [feature, ...tokens] = item.trim().split(/\s+/);
      if (lc(feature) !== 'fullscreen') continue;
      K.fullscreenAllowed = !tokens.length || tokens.some(t =>
        t === '*' || lc(t) === "'self'" || lc(t) === "'src'" || t === K.originHere());
      break;
    }
  }
  if (o.toolsMeta) K.setToolMeta?.(o.toolsMeta);
  else if (embedder && !localPopup) {
    let allowOk = embedder.toolsAllowed !== false;
    if (allowOk && typeof o.allow === 'string') {
      for (const dir of o.allow.split(';')) {
        const words = dir.trim().split(/\s+/).filter(Boolean);
        if (!words.length || lc(words[0]) !== 'tools') continue;
        const toks = words.slice(1).map(lc);
        if (toks.length && !toks.includes('*') && !toks.includes("'self'") && !toks.includes("'src'")) allowOk = false;
      }
    }
    K.setToolMeta?.({ frameId: K.frameId || '', docId: 0, pageId: embedder.pageId || '', toolsAllowed: allowOk, initialPending: !!o.initialPending });
  }
  if (!K.may('same-origin') && !embedder) seal();
  for (const k of ['window', 'document', 'location', 'top']) {
    const d = Object.getOwnPropertyDescriptor(G, k);
    if (d && d.configurable) Object.defineProperty(G, k, { ...d, configurable: false });
  }
  $.immutableProto(G);
  $.docLang(o.lang || '');
  parser.on = true;
  K.contentType = o.type || 'text/html';
  K.charset = o.charset || 'UTF-8';
  if (XML_TYPES.test(K.contentType)) {
    K.xmlDocs = K.mainXML = true;
    // An SVG in an object or embed gets its viewport from the fitted frame.
    const image = K.svgObject && K.contentType === 'image/svg+xml';
    $.setState(document, $.state(document) | XML_OWNER | (image ? 16384 : 0)); // NS_DOM_IMAGE
    Object.setPrototypeOf(document, XMLDocument.prototype);
    parser.rest = '';
    $.quirks(false);
    parser.xml = xmlReader(html, document, { seen: n => parser.seen.push(n), construct: constructXML });
    return;
  }
  parser.network = o.documentStream;
  parser.closed = !parser.network;
  parser.rest = html;
  K.srcdoc = !!o.frame && url === 'about:srcdoc';
  // Neither has a doctype, and neither is in quirks mode.
  const standards = K.srcdoc || !/html/.test(K.contentType);
  $.parseOpen(document, false, standards);
};
// Asks the host for something and waits for the answer.
K.ask = (what, o) => JSON.parse($.dialog('sync', JSON.stringify({ __proto__: null, what, ...o }), '') || '{"error":"net::ERR_FAILED"}');
