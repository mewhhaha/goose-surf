// -------------------------------------------------------- HTML elements
const el = (name, tags, props, members, Base) => {
  const cls = ({ [name]: class extends (Base || HTMLElement) {} })[name];
  if (members) Object.defineProperties(cls.prototype, Object.getOwnPropertyDescriptors(members));
  if (props) reflect(cls, props);
  tag(cls, name);
  for (const t of tags.split(' ').filter(Boolean)) $.proto(t, cls.prototype);
  return cls;
};
$.proto(-1, HTMLElement.prototype);
$.proto(-2, SVGElement.prototype);
$.proto(-5, MathMLElement.prototype);
$.proto(-3, Element.prototype);
$.proto(-4, ShadowRoot.prototype);
$.proto(-13, Text.prototype);
$.proto(-18, Comment.prototype);
$.proto(-12, Attr.prototype);
$.proto(-14, CDATASection.prototype);
$.proto(-17, ProcessingInstruction.prototype);
$.proto(-20, DocumentType.prototype);
$.proto(-21, DocumentFragment.prototype);
el('HTMLUnknownElement', '');
$.proto(-6, HTMLUnknownElement.prototype);
for (const t of 'abbr acronym address article aside b bdi bdo big center cite code dd dfn dt em figcaption figure footer header hgroup i kbd main mark nav nobr noembed noframes noscript plaintext rb rp rt rtc ruby s samp search section small strike strong sub summary sup tt u var wbr basefont'.split(' ')) $.proto(t, HTMLElement.prototype);
el('HTMLHtmlElement', 'html', 'version');
el('HTMLHeadElement', 'head');
el('HTMLTitleElement', 'title', '', { get text() { checkHtmlTag(this, 'title'); return $.text(this); }, set text(v) { checkHtmlTag(this, 'title'); this.textContent = v; } });
el('HTMLBaseElement', 'base', 'href:u target');
el('HTMLMetaElement', 'meta', 'name content httpEquiv:s:http-equiv media');
el('HTMLBodyElement', 'body', 'bgColor:s:bgcolor');
el('HTMLDivElement', 'div', 'align');
el('HTMLSpanElement', 'span');
el('HTMLParagraphElement', 'p', 'align');
el('HTMLHeadingElement', 'h1 h2 h3 h4 h5 h6', 'align');
el('HTMLBRElement', 'br');
el('HTMLHRElement', 'hr');
el('HTMLPreElement', 'pre listing xmp');
el('HTMLQuoteElement', 'q blockquote', 'cite:u');
el('HTMLUListElement', 'ul');
el('HTMLOListElement', 'ol', 'start:n reversed:b type');
el('HTMLLIElement', 'li', 'value:n');
el('HTMLDListElement', 'dl');
el('HTMLModElement', 'ins del', 'cite:u dateTime');
el('HTMLTimeElement', 'time', 'dateTime');
el('HTMLDataElement', 'data', 'value');
el('HTMLPictureElement', 'picture');
el('HTMLSourceElement', 'source', 'src:u srcset:v sizes media type width:n height:n');
el('HTMLTrackElement', 'track', 'src:u kind label srclang');
el('HTMLMapElement', 'map', 'name', { get areas() { checkHtmlTag(this, 'map'); return liveOf(this, 'areas', () => $.query(this, 'area', true).filter(e => $.ns(e) === 0)); } });
const linkText = (n, name) => {
  if (!$.isNode(n) || $.kind(n) !== 1 || $.name(n) !== name) throw new TypeError('Illegal invocation');
  const v = $.attr(n, 'href');
  return v === null ? '' : resolved(v, n) ?? v.toWellFormed();
};
el('HTMLAreaElement', 'area', 'alt href:u target', { toString() { return linkText(this, 'area'); } });
el('HTMLObjectElement', 'object', 'data:u type', {
  get contentDocument() { checkHtmlTag(this, 'object'); return K.frameDocument(this); },
  get contentWindow() { checkHtmlTag(this, 'object'); return K.frameWindow(this); },
  getSVGDocument() {
    checkHtmlTag(this, 'object');
    const d = K.frameDocument(this);
    return d && d.contentType === 'image/svg+xml' ? d : null;
  },
});
el('HTMLEmbedElement', 'embed', 'src:u type', {
  getSVGDocument() {
    checkHtmlTag(this, 'embed');
    const d = K.frameDocument(this);
    return d && d.contentType === 'image/svg+xml' ? d : null;
  },
});
el('HTMLMenuElement', 'menu');
el('HTMLCanvasElement', 'canvas');
// Constants of an interface, on it and its prototype.
const numberConstants = (cls, names, from) => {
  for (const [i,k] of names.entries()) for (const o of [cls,cls.prototype]) Object.defineProperty(o,k,{value:i+from,enumerable:true});
};
const checkMediaEl = el => checkHtmlTags(el, /^(?:audio|video)$/);
const HTMLMediaElement = el('HTMLMediaElement', '', 'src:u autoplay:b controls:b loop:b preload', {
  play() { try { checkMediaEl(this); return K.playMedia(this); } catch (e) { return Promise.reject(e); } },
  pause() { checkMediaEl(this); K.pauseMedia(this); },
  load() { checkMediaEl(this); K.loadMedia(this); },
  canPlayType(type) { checkMediaEl(this); need(1,arguments,"'canPlayType' on 'HTMLMediaElement'"); return mediaCanPlay(str(type)); },
  get srcObject() { return mediaState(this).object; },
  set srcObject(v) { if (v !== null && v !== undefined && !v[HANDLE] && !(v instanceof Blob)) throw new TypeError("Failed to set the 'srcObject' property on 'HTMLMediaElement': The provided value is not of type '(MediaSourceHandle or Blob)'."); if (v?.[HANDLE]) v[HANDLE].used = true; mediaState(this).object = v || null; K.loadMedia(this); },
  get networkState() { return mediaState(this).network; },
  get readyState() { return mediaState(this).ready; },
  get currentSrc() { return mediaState(this).url; },
  get error() { return mediaState(this).error; },
  get paused() { return mediaState(this).paused; },
  get ended() { return mediaEnded(this,mediaState(this)); },
  get seeking() { return !!mediaState(this).seeking; },
  get duration() { return mediaState(this).movie?.duration ?? NaN; },
  get currentTime() { const s = mediaState(this); return s.ready ? mediaTime(s) : s.start; },
  set currentTime(t) { seekMedia(this,asDouble(t,'HTMLMediaElement')); },
  fastSeek(t) { need(1,arguments,"'fastSeek' on 'HTMLMediaElement'"); seekMedia(this,asDouble(t,'HTMLMediaElement')); },
  get buffered() { const s = mediaState(this); return timeRanges(s.stream ? s.stream.view.ranges : s.ready ? [[0,s.movie.duration]] : []); },
  get seekable() { const s = mediaState(this); return timeRanges(s.stream ? streamSeekable(s.stream) : s.ready ? [[0,s.movie.duration]] : []); },
  get played() { const s = mediaState(this), t = mediaTime(s); return timeRanges(s.clock !== null && t !== s.time ? [...s.played,[Math.min(s.time,t),Math.max(s.time,t)]] : s.played); },
  get playbackRate() { return mediaState(this).rate; },
  set playbackRate(v) { setMediaRate(this,'rate',asDouble(v,'HTMLMediaElement')); },
  get defaultPlaybackRate() { return mediaState(this).baseRate; },
  set defaultPlaybackRate(v) { setMediaRate(this,'baseRate',asDouble(v,'HTMLMediaElement')); },
  get preservesPitch() { return mediaState(this).pitch; },
  set preservesPitch(v) { mediaState(this).pitch = !!v; },
  get volume() { return mediaState(this).volume; },
  set volume(v) { v = asDouble(v,'HTMLMediaElement'); if (v < 0 || v > 1) fail('IndexSizeError',`Failed to set the 'volume' property on 'HTMLMediaElement': The volume provided (${v}) is outside the range [0, 1].`); setMediaVolume(this,'volume',v); },
  get muted() { return mediaMuted(this); },
  set muted(v) { setMediaVolume(this,'muted',!!v); },
});
numberConstants(HTMLMediaElement,['HAVE_NOTHING','HAVE_METADATA','HAVE_CURRENT_DATA','HAVE_FUTURE_DATA','HAVE_ENOUGH_DATA'],0);
numberConstants(HTMLMediaElement,['NETWORK_EMPTY','NETWORK_IDLE','NETWORK_LOADING','NETWORK_NO_SOURCE'],0);
el('HTMLVideoElement', 'video', 'poster:u width:n height:n', {
  requestVideoFrameCallback(callback) {
    if (typeof callback !== 'function') throw new TypeError('Expected a callback');
    const callbacks = this[VIDEO_CALLBACKS] || hide(this,VIDEO_CALLBACKS,new Map());
    callbacks.set(++videoCallbackId,callback);
    return videoCallbackId;
  },
  cancelVideoFrameCallback(handle) {
    need(1,arguments,"'cancelVideoFrameCallback' on 'HTMLVideoElement'");
    this[VIDEO_CALLBACKS]?.delete(toULong(handle));
  },
  get videoWidth() { checkHtmlTag(this, 'video'); return this[MOVIE]?.movie?.w || 0; },
  get videoHeight() { checkHtmlTag(this, 'video'); return this[MOVIE]?.movie?.h || 0; },
}, HTMLMediaElement);
el('HTMLAudioElement', 'audio', '', null, HTMLMediaElement);
// Live collections of an element, kept so that asking again gives the same one.
const liveOf = (el, key, f) => cached(el, key, () => collection(f));
const kidsNamed = (el, ...names) => $.kids(el, true).filter(c => $.ns(c) === 0 && names.includes($.name(c)));
const htmlIn = (n, t) => own2($.create(1, t), docOf(n));
const rowOf = (list, i, what) => { i = toLong(i); if (i < -1 || i >= list.length) fail('IndexSizeError', `The index provided (${i}) is outside the range [-1, ${list.length}).`); return i === -1 ? list[list.length - 1] || null : list[i]; };
const tableRows = t => { const out = [], mid = [], end = []; for (const c of $.kids(t, true)) { if ($.ns(c) !== 0) continue; const n = $.name(c); if (n === 'thead') out.push(...kidsNamed(c, 'tr')); else if (n === 'tbody') mid.push(...kidsNamed(c, 'tr')); else if (n === 'tr') mid.push(c); else if (n === 'tfoot') end.push(...kidsNamed(c, 'tr')); } return [...out, ...mid, ...end]; };
const tablePart = (t, n) => kidsNamed(t, n)[0] || null;
const setTablePart = (t, n, v) => {
  if (v !== null && (!$.isNode(v) || $.ns(v) !== 0 || $.name(v) !== n)) { if (v === undefined || !$.isNode(v) || $.kind(v) !== 1 || $.ns(v) !== 0 || !/^(thead|tbody|tfoot|caption)$/.test($.name(v))) throw new TypeError(`Failed to set the '${n}' property: the value is not of the right type.`); hierarchy(`Not a ${n} element.`); }
  const was = tablePart(t, n);
  if (was) removeNode(was);
  if (!v) return;
  insertNode(t, v, n === 'caption' ? $.first(t) : n === 'thead' ? $.kids(t, true).find(c => !($.ns(c) === 0 && /^(caption|colgroup)$/.test($.name(c)))) || null : null);
};
el('HTMLTableElement', 'table', 'align border frame rules summary width bgColor:S:bgcolor cellPadding:S:cellpadding cellSpacing:S:cellspacing', {
  get caption() { checkHtmlTag(this, 'table'); return tablePart(this, 'caption'); }, set caption(v) { checkHtmlTag(this, 'table'); setTablePart(this, 'caption', v); },
  createCaption() { checkHtmlTag(this, 'table'); let c = this.caption; if (!c) insertNode(this, c = htmlIn(this, 'caption'), $.first(this)); return c; }, deleteCaption() { checkHtmlTag(this, 'table'); const c = this.caption; if (c) removeNode(c); },
  get tHead() { checkHtmlTag(this, 'table'); return tablePart(this, 'thead'); }, set tHead(v) { checkHtmlTag(this, 'table'); setTablePart(this, 'thead', v); },
  createTHead() { checkHtmlTag(this, 'table'); if (!this.tHead) setTablePart(this, 'thead', htmlIn(this, 'thead')); return this.tHead; }, deleteTHead() { checkHtmlTag(this, 'table'); const c = this.tHead; if (c) removeNode(c); },
  get tFoot() { checkHtmlTag(this, 'table'); return tablePart(this, 'tfoot'); }, set tFoot(v) { checkHtmlTag(this, 'table'); setTablePart(this, 'tfoot', v); },
  createTFoot() { checkHtmlTag(this, 'table'); let c = this.tFoot; if (!c) insertNode(this, c = htmlIn(this, 'tfoot'), null); return c; }, deleteTFoot() { checkHtmlTag(this, 'table'); const c = this.tFoot; if (c) removeNode(c); },
  get tBodies() { checkHtmlTag(this, 'table'); return liveOf(this, 'tBodies', () => kidsNamed(this, 'tbody')); },
  createTBody() { checkHtmlTag(this, 'table'); const c = htmlIn(this, 'tbody'), l = kidsNamed(this, 'tbody'), last = l[l.length - 1]; insertNode(this, c, last ? $.next(last) : null); return c; },
  get rows() { checkHtmlTag(this, 'table'); return liveOf(this, 'rows', () => tableRows(this)); },
  insertRow(i = -1) {
    checkHtmlTag(this, 'table');
    const l = tableRows(this);
    i = toLong(i);
    if (i < -1 || i > l.length) fail('IndexSizeError', `Failed to execute 'insertRow' on 'HTMLTableElement': The index provided (${i}) is greater than the number of rows in the table (${l.length}).`);
    const r = htmlIn(this, 'tr');
    if (!l.length) { const bs = kidsNamed(this, 'tbody'); let b = bs[bs.length - 1]; if (!b) { b = htmlIn(this, 'tbody'); insertNode(b, r, null); insertNode(this, b, null); } else insertNode(b, r, null); }
    else if (i === -1 || i === l.length) insertNode($.parent(l[l.length - 1]), r, null);
    else insertNode($.parent(l[i]), r, l[i]);
    return r;
  },
  deleteRow(i) { checkHtmlTag(this, 'table'); need(1, arguments, "'deleteRow' on 'HTMLTableElement'"); const r = rowOf(tableRows(this), i); if (r) removeNode(r); },
});
const checkTableSection = el => checkHtmlTags(el, /^(?:tbody|thead|tfoot)$/);
el('HTMLTableSectionElement', 'tbody thead tfoot', 'align ch:s:char chOff:s:charoff vAlign:s:valign', {
  get rows() { checkTableSection(this); return liveOf(this, 'rows', () => kidsNamed(this, 'tr')); },
  insertRow(i = -1) { checkTableSection(this); const l = kidsNamed(this, 'tr'); i = toLong(i); if (i < -1 || i > l.length) fail('IndexSizeError', `The provided index (${i}) is outside the range [-1, ${l.length}].`); const r = htmlIn(this, 'tr'); insertNode(this, r, i === -1 ? null : l[i] || null); return r; },
  deleteRow(i) { checkTableSection(this); need(1, arguments, "'deleteRow' on 'HTMLTableSectionElement'"); const r = rowOf(kidsNamed(this, 'tr'), i); if (r) removeNode(r); },
});
el('HTMLTableRowElement', 'tr', 'align ch:s:char chOff:s:charoff vAlign:s:valign bgColor:S:bgcolor', {
  get cells() { checkHtmlTag(this, 'tr'); return liveOf(this, 'cells', () => kidsNamed(this, 'td', 'th')); },
  get rowIndex() { checkHtmlTag(this, 'tr'); let t = $.parent(this); if (t && /^(thead|tbody|tfoot)$/.test($.name(t))) t = $.parent(t); return t && $.name(t) === 'table' && $.ns(t) === 0 ? tableRows(t).indexOf(this) : -1; },
  get sectionRowIndex() { checkHtmlTag(this, 'tr'); const p = $.parent(this); return !p || $.ns(p) !== 0 ? -1 : $.name(p) === 'table' ? tableRows(p).indexOf(this) : /^(thead|tbody|tfoot)$/.test($.name(p)) ? kidsNamed(p, 'tr').indexOf(this) : -1; },
  insertCell(i = -1) { checkHtmlTag(this, 'tr'); const l = kidsNamed(this, 'td', 'th'); i = toLong(i); if (i < -1 || i > l.length) fail('IndexSizeError', `The value provided (${i}) is outside the range [-1, ${l.length}].`); const c = htmlIn(this, 'td'); insertNode(this, c, i === -1 ? null : l[i] || null); return c; },
  deleteCell(i) { checkHtmlTag(this, 'tr'); need(1, arguments, "'deleteCell' on 'HTMLTableRowElement'"); const r = rowOf(kidsNamed(this, 'td', 'th'), i); if (r) removeNode(r); },
});
el('HTMLTableCellElement', 'td th', 'headers scope abbr align axis height width ch:s:char chOff:s:charoff noWrap:b vAlign:s:valign bgColor:S:bgcolor', { get colSpan() { const v = parseInt($.attr(this, 'colspan')); return v >= 1 && v <= 1000 ? v : v > 1000 ? 1000 : 1; }, set colSpan(v) { this.setAttribute('colspan', toULong(v)); }, get rowSpan() { const v = parseInt($.attr(this, 'rowspan')); return v >= 0 && v <= 65534 ? v : v > 65534 ? 65534 : 1; }, set rowSpan(v) { this.setAttribute('rowspan', toULong(v)); }, get cellIndex() { const p = $.parent(this); return p && $.name(p) === 'tr' && $.ns(p) === 0 ? kidsNamed(p, 'td', 'th').indexOf(this) : -1; } });
el('HTMLTableCaptionElement', 'caption');
el('HTMLTableColElement', 'col colgroup', 'span:n');
// All templates in one document share a separate, inert contents document.
// Nested templates in that document reuse it.
K.templateOwner = doc => {
  if (doc[DOC]?.template) return doc;
  return cached(doc, 'templateOwner', () => {
    const xml = isXML(doc);
    return newDocument(Document.prototype, {
      template: true, xml, type: xml ? 'application/xml' : 'text/html', url: 'about:blank'
    });
  });
};
el('HTMLTemplateElement', 'template', 'shadowRootDelegatesFocus:b shadowRootClonable:b shadowRootSerializable:b shadowRootCustomElementRegistry', { get content() { const c = $.content(this); if (!c[THOST]) { K.docs = true; hide(c, THOST, this); } if (K.xmlDocs) markXML(c, docOf(this)); return c; } });
el('HTMLSlotElement', 'slot', 'name', {
  assignedNodes(o = undefined) { checkHtmlTag(this, 'slot'); return o && o.flatten ? flattened(this) : slotted(this); },
  assignedElements(o = undefined) { checkHtmlTag(this, 'slot'); return this.assignedNodes(o).filter(n => $.kind(n) === 1); },
  assign(...nodes) {
    checkHtmlTag(this, 'slot');
    // Convert the entire variadic argument list before touching either
    // slot. A later invalid node must leave the old distribution intact.
    for (const n of nodes) {
      if (!$.isNode(n) || ($.kind(n) !== 1 && $.kind(n) !== 3)) throw new TypeError("Failed to execute 'assign' on 'HTMLSlotElement': parameter is not of type 'Node'.");
    }
    const prev = this[MANUAL] || [], members = new Set(nodes), next = [...members];
    if (next.length === prev.length && next.every((n, i) => n === prev[i])) return;

    const moved = new Set(), dirty = new Set();
    for (const n of prev) if (!members.has(n)) hide(n, INSLOT, null);
    for (const n of next) {
      const was = n[INSLOT];
      if (was && was !== this) moved.add(was);
      hide(n, INSLOT, this);
    }
    for (const slot of moved) {
      slot[MANUAL] = slot[MANUAL].filter(n => !members.has(n));
      const root = $.root(slot);
      if (isRoot(root)) dirty.add(root);
    }
    hide(this, MANUAL, next);
    $.setSlotNodes(this, next);
    const r = $.root(this);
    if (isRoot(r)) dirty.add(r);
    // Queue the target in tree order with slots that lost nodes. Its
    // manual list can change even if none of its nodes are rendered.
    for (const root of dirty) assignSlots(root, root === r ? this : null);
  },
});
const INSLOT = $.symbol('manual slot');
el('HTMLDetailsElement', 'details', 'open:b name');
el('HTMLDialogElement', 'dialog', 'open:b');
el('HTMLIFrameElement', 'iframe', 'src:u srcdoc name width height allow loading csp', { get contentDocument() { checkHtmlTag(this, 'iframe'); return K.frameDocument(this); }, get contentWindow() { checkHtmlTag(this, 'iframe'); return K.frameWindow(this); }, getSVGDocument() { checkHtmlTag(this, 'iframe'); const d = K.frameDocument(this); return d && d.contentType === 'image/svg+xml' ? d : null; } });
el('HTMLStyleElement', 'style', 'media type', { get sheet() { return sheetOf(this); }, get disabled() { const s = sheetOf(this); return !!s && s.disabled; }, set disabled(v) { const s = sheetOf(this); if (s) s.disabled = v; } });
el('HTMLLinkElement', 'link', 'href:u rel type media as crossOrigin:s:crossorigin integrity hreflang', { get sheet() { return sheetOf(this); }, get disabled() { return this.hasAttribute('disabled'); }, set disabled(v) { if (!v && this.hasAttribute('disabled')) hide(this, K.ENABLED, true); this.toggleAttribute('disabled', !!v); } });
el('HTMLScriptElement', 'script', 'src:u type defer:b charset crossOrigin:s:crossorigin integrity noModule:b', { get text() { return childText(this); }, set text(v) { giveScript(this, v, 'text'); }, get textContent() { return $.text(this); }, set textContent(v) { giveScript(this, v, 'textContent'); }, get innerText() { return $.connected(this) ? $.innerText(this) : $.text(this); }, set innerText(v) { giveScript(this, v, 'innerText'); }, get async() { return $.attr(this, 'async') !== null || forcedAsync(this); }, set async(v) { hide(this, FORCE_ASYNC, false); this.toggleAttribute('async', !!v); } });
Object.defineProperty(G.HTMLScriptElement, 'supports', { value: { supports(type) { need(1, arguments, "'supports' on 'HTMLScriptElement'"); return ['classic', 'module', 'importmap'].includes(str(type)); } }.supports, writable: true, enumerable: true, configurable: true });
// The text right inside an element, which is all that a script runs.
// The text that a script element gets, once the page's policies have seen it.
const giveScript = (n, v, prop) => {
  const s = (v === null || v === undefined) && prop !== 'text' ? K.compliant('TrustedScript', '', `HTMLScriptElement ${prop}`) : K.compliant('TrustedScript', v, `HTMLScriptElement ${prop}`);
  hide(n, SCRIPT_TEXT, s);
  replaceAll(n, prop === 'innerText' ? innerFragment(s) : s === '' ? null : textIn(docOf(n), s));
};
const typedAttr = (C, attr, type, sink) => { const was = Object.getOwnPropertyDescriptor(C.prototype, attr); Object.defineProperty(C.prototype, attr, { ...was, set: { set(v) { this.setAttribute(attr, K.typesNeeded ? v : type === 'TrustedScriptURL' ? usv(v) : str(v)); } }.set }); };
typedAttr(G.HTMLIFrameElement, 'srcdoc', 'TrustedHTML');
typedAttr(G.HTMLScriptElement, 'src', 'TrustedScriptURL');
const childText = n => {
  let text = '';
  for (const k of $.kids(n, false)) if ($.kind(k) === 3 || $.kind(k) === 4) text += $.data(k);
  return text;
};
const FORCE_ASYNC = $.symbol('force async');
// Scripts a page makes are async until told otherwise. The parser's are not,
// apart from empty ones, which it leaves for the page to fill.
const forcedAsync = n => n[FORCE_ASYNC] ?? !($.state(n) & 16);
const imageInfo = $.symbol('image');
const imgBoxDim = (el, horiz) => {
  // Transforms don't count.
  if ($.connected(el) && $.rects(el).length) return Math.max(0, Math.round($.metrics(el, 1)[horiz ? 2 : 3]));
  const attr = $.attr(el, horiz ? 'width' : 'height');
  if (attr !== null) {
    const m = /^[ \t\n\f\r]*([+]?\d+|-0+(?!\d))/.exec(attr);
    if (m) return parseInt(m[1], 10) || 0;
  }
  const i = el[imageInfo];
  return i && i.ok ? (horiz ? i.w : i.h) : 0;
};
const imageOffset = (img, axis) => {
  checkHtmlTag(img, 'img');
  K.motionCheck();
  return Math.floor($.offset(img, null)[axis] + 0.5);
};
el('HTMLImageElement', 'img', 'alt src:u srcset:v sizes useMap:s:usemap crossOrigin:s:crossorigin loading decoding', {
  get complete() { checkHtmlTag(this, 'img'); const i = this[imageInfo]; return !i || i.done; }, get naturalWidth() { checkHtmlTag(this, 'img'); const i = this[imageInfo]; return i && i.ok ? i.w : 0; }, get naturalHeight() { checkHtmlTag(this, 'img'); const i = this[imageInfo]; return i && i.ok ? i.h : 0; },
  get width() { checkHtmlTag(this, 'img'); return imgBoxDim(this, true); }, set width(v) { checkHtmlTag(this, 'img'); v = toULong(v); this.setAttribute('width', v > 2147483647 ? 0 : v); },
  get height() { checkHtmlTag(this, 'img'); return imgBoxDim(this, false); }, set height(v) { checkHtmlTag(this, 'img'); v = toULong(v); this.setAttribute('height', v > 2147483647 ? 0 : v); },
  get x() { return imageOffset(this, 0); },
  get y() { return imageOffset(this, 1); },
  get currentSrc() { checkHtmlTag(this, 'img'); const i = this[imageInfo]; return (i && (i.done || !i.refit) && i.currentSrc) || ''; },
  decode() { if (!$.isNode(this) || $.kind(this) !== 1 || $.ns(this) !== 0 || $.name(this) !== 'img') return Promise.reject(new TypeError('Illegal invocation')); return K.decodeImage(this); },
});
tokens(G.HTMLIFrameElement, 'sandbox', 'sandbox', ['allow-downloads', 'allow-forms', 'allow-modals', 'allow-orientation-lock', 'allow-pointer-lock', 'allow-popups', 'allow-popups-to-escape-sandbox', 'allow-presentation', 'allow-same-origin', 'allow-scripts', 'allow-top-navigation', 'allow-top-navigation-by-user-activation', 'allow-top-navigation-to-custom-protocols']);
tokens(G.HTMLLinkElement, 'relList', 'rel', ['alternate', 'dns-prefetch', 'icon', 'manifest', 'modulepreload', 'preconnect', 'prefetch', 'preload', 'stylesheet']);
tokens(G.HTMLLinkElement, 'sizes', 'sizes');
const A = el('HTMLAnchorElement', 'a', 'href:u target download rel hreflang type ping:v', { get text() { checkHtmlTag(this, 'a'); return $.text(this); }, set text(v) { checkHtmlTag(this, 'a'); this.textContent = v; }, toString() { return linkText(this, 'a'); }});
tokens(A, 'relList', 'rel', ['noreferrer', 'noopener', 'opener']);
Object.defineProperty(MathMLElement.prototype, 'relList', { get() { return $.name(this) === 'a' ? cached(this, 'relList', () => tokenList(this, 'rel', ['noreferrer', 'noopener', 'opener'])) : undefined; }, set(v) { this.setAttribute('rel', str(v)); }, configurable: true, enumerable: true });
Object.defineProperty(MathMLElement.prototype, 'href', {
  get() {
    if ($.name(this) !== 'a') return undefined;
    const href = $.attr(this, 'href');
    if (href === null) return '';
    return resolved(href, this) ?? href;
  },
  set(v) {
    if ($.name(this) === 'a') this.setAttribute('href', usv(v));
    else Object.defineProperty(this, 'href', {value:v, writable:true, enumerable:true, configurable:true});
  },
  configurable:true, enumerable:true,
});
tokens(G.HTMLAreaElement, 'relList', 'rel', ['noreferrer', 'noopener', 'opener']);

// ------------------------------------------------------------- document
const docInfo = d => d[DOC] || null;
const documentHost = () => {
  const origin = K.originHere();
  return origin && origin !== 'null' ? new URL(origin).hostname : '';
};
// This comparison can only narrow access among already local frames.
// Different origins retain separate engines regardless of domain strings.
const sameDomain = other => K.domainRecord?.domain === other.domainRecord?.domain;
const currentDoc = () => G.document;
const namedChild = (d, t) => { checkDocumentReceiver(d); const h = nextElement($.first(d)); if (!h || $.name(h) !== 'html' || $.ns(h) !== 0) return null; for (let c = $.first(h); c; c = $.next(c)) if ($.kind(c) === 1 && $.ns(c) === 0 && ($.name(c) === t || (t === 'body' && $.name(c) === 'frameset'))) return c; return null; };
const plainDoc = d => (d === K.document ? !K.mainXML : !isXML(d));
const makeElement = (d, n, o, parsed = false) => {
  const explicit = o && typeof o === 'object' ? o.customElementRegistry : undefined;
  const is = o && typeof o === 'object' && o.is !== undefined ? str(o.is) : null;
  if (explicit !== undefined) checkRegistry(explicit, d);
  if (is !== null && explicit !== undefined) fail('NotSupportedError', "Failed to execute 'createElement' on 'Document': The custom element registry and \"is\" option can't be set at the same time.");
  const own = globalRegistry(d), registry = explicit === undefined ? d[CE_REG] || own : explicit;
  const create = () => {
    const el = own2($.create(1,n), d);
    if (registry !== own) setRegistry(el, registry);
    return el;
  };
  if (registry?.[CE_DATA].defs.size) {
    const def = registry[CE_DATA].defs.get(n.includes('-') ? n : is || n);
    if (def && def.tag === n) {
      if (def.is) { const e = create(); $.isName(e, is); upgrade(e, false, registry); return e; }
      try {
        const e = construct(def);
        if (is !== null) $.isName(e, is);
        if (parsed) $.checkpoint();
        if (!$.isNode(e) || $.kind(e) !== 1 || !(e instanceof HTMLElement)) throw new TypeError('The result must implement HTMLElement interface');
        for (const why of [$.attrNames(e).length && 'attributes', $.first(e) && 'children', $.parent(e) && 'a parent']) {
          if (why) fail('NotSupportedError', `Failed to execute 'createElement' on 'Document': The result must not have ${why}`);
        }
        if ($.name(e) !== n) fail('NotSupportedError', 'The result must have the same localName');
        if (docOf(e) !== d && docOf(e) !== def.home) fail('NotSupportedError', 'The result must be in the same document');
        return own2(e, d);
      } catch (x) {
        def.report(x);
        const e = create();
        hide(e, UP, false);
        return Object.setPrototypeOf(e, G.HTMLUnknownElement.prototype);
      }
    }
  }
  const e = create();
  if (is !== null) $.isName(e, is);
  return e;
};
// An element that no definition is for: SVG and others.
const plainElement = (d, n, ns, o) => {
  const e = own2($.create(1, n, ns), d), explicit = o && typeof o === 'object' ? o.customElementRegistry : undefined;
  if (explicit !== undefined) checkRegistry(explicit, d);
  const registry = explicit === undefined ? documentRegistry(d) : explicit;
  if (registry !== globalRegistry(d)) setRegistry(e, registry);
  if (o && typeof o === 'object' && o.is !== undefined) $.isName(e, str(o.is));
  return e;
};
const XMLNAME = /^[:A-Z_a-z\xc0-\xd6\xd8-\xf6\xf8-˿Ͱ-ͽͿ-῿‌-‍⁰-↏Ⰰ-⿯、-퟿豈-﷏ﷰ-�\u{10000}-\u{effff}][\-.0-9\xb7\u0300-\u036f\u203f-\u2040:A-Z_a-z\xc0-\xd6\xd8-\xf6\xf8-˿Ͱ-ͽͿ-῿‌-‍⁰-↏Ⰰ-⿯、-퟿豈-﷏ﷰ-�\u{10000}-\u{effff}]*$/u;
const CARET_POSITION = $.symbol('caret position');
const caretData = position => {
  if (!position || !position[CARET_POSITION]) illegal();
  return position[CARET_POSITION];
};
class CaretPosition {
  constructor() { illegal(); }
  get offsetNode() { return caretData(this)[0]; }
  get offset() { return caretData(this)[1]; }
  getClientRect() {
    const [node,offset] = caretData(this);
    K.motionCheck();
    const rects = $.rangeRect(node,offset,offset);
    return rects.length ? new DOMRect(...rects[rects.length-1]) : new DOMRect();
  }
}
tag(CaretPosition, 'CaretPosition');
const makeProcessingInstruction = (doc, target, data) => {
  target = str(target);
  data = str(data);
  if (!XMLNAME.test(target)) badChar(`Invalid processing instruction target '${target}'.`);
  if (data.includes('?>')) badChar("Processing instruction data contains '?>'.");
  const pi = own2($.create(7, target), doc);
  $.setData(pi, data);
  return pi;
};
const checkDocumentReceiver = d => {
  if (d !== K.document && (!$.isNode(d) || $.kind(d) !== 9)) throw new TypeError('Illegal invocation');
};
const documentRealm = d => { checkDocumentReceiver(d); return peerRealm(d); };
// Instances from same-origin frames may be passed to borrowed methods.
// Keep their associated documents independent of the prototype chain.
const implementationDocument = impl => {
  const doc = treeState.implementations.get(impl);
  if (!doc) throw new TypeError('Illegal invocation');
  return doc;
};
class Document extends Node {
  get [LEFT_DOC]() { return K.left && !docInfo(this); }
  get customElementRegistry() { checkDocumentReceiver(this); return documentRegistry(this); }
  caretRangeFromPoint(x = 0, y = 0) {
    if (!$.isNode(this) || $.kind(this) !== 9) illegal();
    const at = this.caretPositionFromPoint(x, y);
    if (!at) return null;
    const range = this.createRange();
    // A text field is a node without a place inside.
    range.setStart(at.offsetNode, /^(input|textarea)$/.test($.name(at.offsetNode)) ? 0 : at.offset);
    return range;
  }
  caretPositionFromPoint(x, y, options = {}) {
    if (!$.isNode(this) || $.kind(this) !== 9) illegal();
    need(2, arguments, "'caretPositionFromPoint' on 'Document'");
    x = Math.fround(+x); y = Math.fround(+y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new TypeError('Expected finite coordinates');
    if (options !== undefined && options !== null && typeof options !== 'object') throw new TypeError("Failed to execute 'caretPositionFromPoint' on 'Document': parameter 3 is not of type 'CaretPositionFromPointOptions'.");
    const roots = options?.shadowRoots;
    const visible = new Set(roots === undefined ? [] : roots);
    for (const root of visible) if (!$.isNode(root) || !isRoot(root)) throw new TypeError('Expected a ShadowRoot');
    if (!this.defaultView) return null;
    K.motionCheck();
    const hit = K.hitTest(x,y);
    if (!hit) return null;
    let [node,offset] = $.caretAt(x,y,hit) || [hit,0];
    // There is no place in a player: it is where the player starts.
    if (/^(?:audio|video)$/.test($.name(node)) && $.parent(node)) { offset = indexOf(node); node = $.parent(node); }
    // An unrequested shadow tree is represented by the boundary immediately
    // before its host. Stop once we reach a shadow tree the caller requested.
    for (let root = $.root(node); isRoot(root);) {
      if (visible.has(root)) break;
      const host = $.hostOf(root);
      node = $.parent(host);
      if (!node) return null;
      offset = indexOf(host);
      root = $.root(host);
    }
    const result = Object.create(CaretPosition.prototype);
    hide(result,CARET_POSITION,[node,offset]);
    return result;
  }
  get timeline() { if (!$.isNode(this) || $.kind(this) !== 9) illegal(); return timeline; }
  constructor() { const d = newDocument(new.target.prototype, { xml: true, type: 'application/xml', url: 'about:blank' }); return d; }
  get implementation() {
    checkDocumentReceiver(this);
    return cached(this, 'implementation', () => {
      const impl = Object.create(DOMImplementation.prototype);
      treeState.implementations.set(impl, this);
      return impl;
    });
  }
  get URL() { checkDocumentReceiver(this); const i = docInfo(this); return i ? i.url : K.url; }
  get documentURI() { checkDocumentReceiver(this); return this.URL; }
  get compatMode() { checkDocumentReceiver(this); const i = docInfo(this); return (i ? !i.quirks : !$.quirks()) ? 'CSS1Compat' : 'BackCompat'; }
  get characterSet() { checkDocumentReceiver(this); return (docInfo(this) ? docInfo(this).charset : K.charset) || 'UTF-8'; }
  get charset() { checkDocumentReceiver(this); return this.characterSet; }
  get inputEncoding() { checkDocumentReceiver(this); return this.characterSet; }
  get contentType() { checkDocumentReceiver(this); const i = docInfo(this); return i ? i.type : K.contentType || 'text/html'; }
  get doctype() { checkDocumentReceiver(this); for (let c = $.first(this); c; c = $.next(c)) if ($.kind(c) === 10) return c; return null; }
  get documentElement() { checkDocumentReceiver(this); return nextElement($.first(this)); }
  getElementsByTagName(n) { checkDocumentReceiver(this); need(1, arguments, "'getElementsByTagName' on 'Document'"); return byTag(this, n); }
  getElementsByTagNameNS(ns, n) { checkDocumentReceiver(this); need(2, arguments, "'getElementsByTagNameNS' on 'Document'"); return byTagNS(this, ns, n); }
  getElementsByClassName(n) { checkDocumentReceiver(this); need(1, arguments, "'getElementsByClassName' on 'Document'"); return byClass(this, n); }
  createElement(n, o = undefined) {
    const w = documentRealm(this); if (w) return w.Document.prototype.createElement.apply(this, arguments);
    if (n === undefined) needCount(1, $.argumentCount(), "'createElement' on 'Document'");
    n = str(n);
    if (o === undefined && this === K.document && !K.mainXML) {
      const element = $.tryElement(n);
      if (element) return element;
    }
    if (!/^[a-z][a-z0-9-]*$/.test(n)) { if (!okElementName(n)) badChar(`Failed to execute 'createElement' on 'Document': The tag name provided ('${n}') is not a valid name.`); }
    if (plainDoc(this)) return makeElement(this, lc(n), o);
    const html = this.contentType === 'application/xhtml+xml';
    return html ? makeElement(this, n, o) : plainElement(this, n, 3, o);
  }
  createElementNS(ns, n, o = undefined) {
    const w = documentRealm(this); if (w) return w.Document.prototype.createElementNS.apply(this, arguments);
    need(2, arguments, "'createElementNS' on 'Document'");
    const [uri, prefix, local] = extract(ns, n, true);
    const k = nsIndex(uri);
    const e = k === 0 ? makeElement(this, local, o) : plainElement(this, local, k, o);
    if (prefix !== null) { treeState.prefixes = domWatch[6] = true; for (const dw of watches.doms) dw[6] = true; hide(e, PREFIX, prefix); }
    return e;
  }
  createDocumentFragment() { const w = documentRealm(this); if (w) return w.Document.prototype.createDocumentFragment.apply(this, arguments); return fragmentIn(this); }
  createTextNode(d) { const w = documentRealm(this); if (w) return w.Document.prototype.createTextNode.apply(this, arguments); need(1, arguments, "'createTextNode' on 'Document'"); return textIn(this, str(d)); }
  createCDATASection(d) { const w = documentRealm(this); if (w) return w.Document.prototype.createCDATASection.apply(this, arguments); need(1, arguments, "'createCDATASection' on 'Document'"); if (!isXML(this)) fail('NotSupportedError', "Failed to execute 'createCDATASection' on 'Document': This operation is not supported for HTML documents."); d = str(d); if (d.includes(']]>')) badChar("Failed to execute 'createCDATASection' on 'Document': String cannot contain ']]>' since that is the end delimiter of a CData section."); const t = own2($.create(4, '#cdata-section'), this); $.setData(t, d); return t; }
  createComment(d) { const w = documentRealm(this); if (w) return w.Document.prototype.createComment.apply(this, arguments); need(1, arguments, "'createComment' on 'Document'"); const t = own2($.create(8), this); $.setData(t, str(d)); return t; }
  createProcessingInstruction(t, d) { const w = documentRealm(this); if (w) return w.Document.prototype.createProcessingInstruction.apply(this, arguments); need(2, arguments, "'createProcessingInstruction' on 'Document'"); return makeProcessingInstruction(this, t, d); }
  importNode(n, deep = false) { checkDocumentReceiver(this); need(1, arguments, "'importNode' on 'Document'"); isNode(n, 'importNode'); if ($.kind(n) === 9 || isRoot(n)) fail('NotSupportedError', "Failed to execute 'importNode' on 'Document': The node provided is a document, which may not be imported."); const options = deep && typeof deep === 'object' ? deep : null, registry = options?.customElementRegistry; if (registry === null) checkRegistry(undefined); if (registry !== undefined) checkRegistry(registry, this); return cloneNode(n, options ? !options.selfOnly : !!deep, this, registry || documentRegistry(this)); }
  adoptNode(n) { checkDocumentReceiver(this); need(1, arguments, "'adoptNode' on 'Document'"); isNode(n, 'adoptNode'); if ($.kind(n) === 9) fail('NotSupportedError', "Failed to execute 'adoptNode' on 'Document': The node provided is of type '#document', which may not be adopted."); if (isRoot(n)) hierarchy('The node provided is a shadow root, which may not be adopted.'); const from = K.docs ? docOf(n) : this; if ($.kind(n) === 2 && n[AOWNER]) dropAttr(n[AOWNER], findAttrNS(n[AOWNER], n.namespaceURI, n.localName)); removeNode(n); clearForeignSheets(n,this); if (from !== this) { K.docs = true; hide(n, OWNER, this); adoptRegistries(n, this); if (isXML(from) !== isXML(this)) { markXML(n, this); for (const c of $.query(n, '*', true)) markXML(c, this); } if (watchCustom()) { const batch = []; for (const e of customTree(n)) ceQueue(batch, e, 'adoptedCallback', [from, this]); ceFlush(batch); } K.imagesAdopted(n); } return n; }
  createAttribute(n) { const w = documentRealm(this); if (w) return w.Document.prototype.createAttribute.apply(this, arguments); need(1, arguments, "'createAttribute' on 'Document'"); n = str(n); if (!okAttrName(n)) badChar(`Failed to execute 'createAttribute' on 'Document': The localName provided ('${n}') contains an invalid character.`); if (plainDoc(this)) n = lc(n); return newAttr(n, n, 0, '', this); }
  createAttributeNS(ns, n) { const w = documentRealm(this); if (w) return w.Document.prototype.createAttributeNS.apply(this, arguments); need(2, arguments, "'createAttributeNS' on 'Document'"); const [uri, , local] = extract(ns, n, false); return newAttr(str(n), local, attrNs(uri), '', this); }
  createEvent(t) { const w = documentRealm(this); if (w) return w.Document.prototype.createEvent.apply(this, arguments); need(1, arguments, "'createEvent' on 'Document'"); const C = CREATABLE[lc(t)]; if (!C || !Object.hasOwn(CREATABLE, lc(t)) || (lc(t) === 'touchevent' && !K.touchPoints)) fail('NotSupportedError', `Failed to execute 'createEvent' on 'Document': The provided event type ('${t}') is invalid.`); const e = C === TextEvent ? K.newTextEvent('') : C === BeforeUnloadEvent ? K.newBeforeUnloadEvent('') : new C(''); e[EV].ready = false; return e; }
  createRange() { const w = documentRealm(this); if (w) return w.Document.prototype.createRange.apply(this, arguments); const r = new Range(); setBoundary(r, this, 0, this, 0); return r; }
  createNodeIterator(root, show = 0xffffffff, filter = null) { const w = documentRealm(this); if (w) return w.Document.prototype.createNodeIterator.apply(this, arguments); need(1, arguments, "'createNodeIterator' on 'Document'"); isNode(root, 'createNodeIterator'); return makeIterator(root, show, filter); }
  createTreeWalker(root, show = 0xffffffff, filter = null) { const w = documentRealm(this); if (w) return w.Document.prototype.createTreeWalker.apply(this, arguments); need(1, arguments, "'createTreeWalker' on 'Document'"); isNode(root, 'createTreeWalker'); return makeWalker(root, show, filter); }
  get location() { checkDocumentReceiver(this); return docInfo(this) ? null : G.location; }
  set location(v) { checkDocumentReceiver(this); if (!docInfo(this)) G.location.href = v; }
  get domain() { checkDocumentReceiver(this); return docInfo(this)?.domain ?? K.domainRecord?.domain ?? documentHost(); }
  set domain(v) {
    checkDocumentReceiver(this);
    const input = str(v);
    if (this !== document || K.left || K.sandbox) fail('SecurityError', 'This document cannot set its domain');
    const host = documentHost(), next = parseHost(input, false);
    // As in the cookie jar, require at least two labels for a parent
    // suffix. IP addresses can only be assigned their original value.
    if (!host || !next || (next !== host && (!host.endsWith('.' + next) ||
        /^[0-9.]+$/.test(host) || !next.replace(/\.$/, '').includes('.')))) {
      fail('SecurityError', 'Invalid document domain');
    }
    if (!K.originAgentCluster) {
      K.domainRecord.domain = next;
      $.post('documentDomain', JSON.stringify({domain:next}));
    }
  }
  get referrer() { checkDocumentReceiver(this); return docInfo(this) ? '' : K.referrer || ''; }
  get cookie() { checkDocumentReceiver(this); return docInfo(this) ? '' : K.cookieGet(); }
  set cookie(v) { checkDocumentReceiver(this); if (!docInfo(this)) K.cookieSet(str(v)); }
  get lastModified() {
    checkDocumentReceiver(this);
    const raw = docInfo(this)?.lastModified ?? K.lastModified;
    const parsed = raw ? Date.parse(raw) : NaN;
    const d = Number.isFinite(parsed) ? new Date(parsed) : new Date();
    const p = n => String(n).padStart(2, '0');
    return `${p(d.getMonth() + 1)}/${p(d.getDate())}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }
  get readyState() { checkDocumentReceiver(this); return docInfo(this) ? 'complete' : K.readyState; }
  get title() {
    checkDocumentReceiver(this);
    const h = this.documentElement;
    let t;
    if (h && $.ns(h) === 1 && $.name(h) === 'svg') t = $.kids(h, true).find(c => $.name(c) === 'title' && $.ns(c) === 1);
    else {
      for (let c = $.walkNext(this, this, 1); c; c = $.walkNext(c, this, 1)) {
        if ($.ns(c) === 0 && $.name(c) === 'title') { t = c; break; }
      }
    }
    if (!t) return '';
    let s = '';
    for (const c of $.kids(t, false)) if (isText(c)) s += $.data(c);
    return s.replace(/[ \t\n\f\r]+/g, ' ').replace(/^ | $/g, '');
  }
  set title(v) {
    checkDocumentReceiver(this);
    const h = this.documentElement;
    if (!h) return;
    let t;
    if ($.ns(h) === 1 && $.name(h) === 'svg') { t = $.kids(h, true).find(c => $.name(c) === 'title' && $.ns(c) === 1); if (!t) { t = this.createElementNS(NS[1], 'title'); insertNode(h, t, $.first(h)); } }
    else if ($.ns(h) === 0) { t = $.query(this, 'title', true).find(c => $.ns(c) === 0); if (!t) { if (!this.head) return; t = own2($.create(1, 'title'), this); insertNode(this.head, t, null); } }
    else return;
    t.textContent = v;
  }
  get dir() { checkDocumentReceiver(this); const h = this.documentElement; return h && $.name(h) === 'html' ? h.dir : ''; }
  set dir(v) { checkDocumentReceiver(this); const h = this.documentElement; if (h && $.name(h) === 'html') h.dir = v; }
  get body() { return namedChild(this, 'body'); }
  set body(v) {
    if (!$.isNode(this) || $.kind(this) !== 9) throw new TypeError('Illegal invocation');
    if (v === null || v === undefined) hierarchy("The new body element is null. It must be either a 'BODY' or 'FRAMESET' element.");
    if (!$.isNode(v) || $.kind(v) !== 1 || $.ns(v) !== 0) throw new TypeError("Failed to set the 'body' property on 'Document': parameter 1 is not of type 'HTMLElement'.");
    if ($.ns(v) !== 0 || !/^(body|frameset)$/.test($.name(v))) hierarchy("The new body element is of type '" + v.tagName + "'. It must be either a 'BODY' or 'FRAMESET' element.");
    const b = this.body;
    if (b === v) return;
    if (b) replaceNode($.parent(b), v, b); else { const h = this.documentElement; if (!h) hierarchy('No document element exists.'); insertNode(h, v, null); }
  }
  get head() { return namedChild(this, 'head'); }
  get images() { checkDocumentReceiver(this); return cached(this, 'images', () => collection(() => $.query(this, 'img', true))); }
  get embeds() { checkDocumentReceiver(this); return cached(this, 'embeds', () => collection(() => $.query(this, 'embed', true))); }
  get plugins() { checkDocumentReceiver(this); return this.embeds; }
  get links() { checkDocumentReceiver(this); return cached(this, 'links', () => collection(() => $.query(this, 'a[href],area[href]', true))); }
  get forms() { checkDocumentReceiver(this); return cached(this, 'forms', () => collection(() => $.query(this, 'form', true))); }
  get scripts() { checkDocumentReceiver(this); return cached(this, 'scripts', () => collection(() => $.query(this, 'script', true))); }
  get anchors() { checkDocumentReceiver(this); return cached(this, 'anchors', () => collection(() => $.query(this, 'a[name]', true))); }
  get applets() { checkDocumentReceiver(this); return cached(this, 'applets', () => collection(() => [])); }
  get all() {
    checkDocumentReceiver(this);
    return cached(this, 'all', () => {
      const ALL_NAMED = new Set(['a', 'button', 'embed', 'form', 'frame', 'frameset', 'iframe', 'img', 'input', 'map', 'meta', 'object', 'select', 'textarea']);
      let self;
      const items = () => itemsOf(self);
      const get = k => {
        if (k === '') return null;
        const matches = () => items().filter(e => $.attr(e, 'id') === k || ($.ns(e) === 0 && ALL_NAMED.has($.name(e)) && $.attr(e, 'name') === k));
        const hits = matches();
        if (!hits.length) return null;
        if (hits.length === 1) return hits[0];
        return collection(matches);
      };
      const all = () => {
        const out = [];
        for (const e of items()) {
          const id = $.attr(e, 'id'); if (id && !out.includes(id)) out.push(id);
          if ($.ns(e) === 0 && ALL_NAMED.has($.name(e))) { const nm = $.attr(e, 'name'); if (nm && !out.includes(nm)) out.push(nm); }
        }
        return out;
      };
      self = liveList(HTMLAllCollection.prototype, () => $.query(this, '*', true), { get, all });
      return self;
    });
  }
  getElementsByName(n) { checkDocumentReceiver(this); need(1, arguments, "'getElementsByName' on 'Document'"); n = str(n); return cached(this, 'name ' + n, () => liveNodes(() => $.query(this, '[name]', true).filter(e => $.ns(e) === 0 && $.attr(e, 'name') === n))); }
  get currentScript() { checkDocumentReceiver(this); return docInfo(this) ? null : K.currentScript || null; }
  get defaultView() { checkDocumentReceiver(this); return K.left || docInfo(this) ? null : G; }
  get hidden() { checkDocumentReceiver(this); return !!docInfo(this) || !!K.hidden; }
  get visibilityState() { checkDocumentReceiver(this); return this.hidden ? 'hidden' : 'visible'; }
  get fullscreenEnabled() { fullRoot(this); return !docInfo(this) && !K.left && !!K.fullscreenAllowed; }
  set fullscreenEnabled(_) { fullRoot(this); }
  get activeElement() { checkDocumentReceiver(this); if (docInfo(this)) return this.body || this.documentElement; let a = $.focus() || K.focusedFrame(); while (a && $.kind($.root(a)) === 11) a = $.hostOf($.root(a)); return a || this.body || this.documentElement; }
  get scrollingElement() {
    if (!$.isNode(this) || $.kind(this) !== 9) illegal();
    if (docInfo(this)) return null;
    if (!$.quirks()) return this.documentElement;
    const b = this.body, d = this.documentElement;
    if (!b) return null;
    const scrolls = el => { const x = $.style(el, 'overflow-x'), y = $.style(el, 'overflow-y'); return x !== 'visible' && x !== 'clip' && y !== 'visible' && y !== 'clip'; };
    if (d && scrolls(d) && scrolls(b)) return null;
    return b;
  }
  get fonts() { if (!$.isNode(this) || $.kind(this) !== 9) throw new TypeError('Illegal invocation'); return docInfo(this) ? null : pageFonts(); }
  hasFocus() { checkDocumentReceiver(this); return !docInfo(this) && K.hasWindowFocus(); }
  getElementById(id) { checkDocumentReceiver(this); if (id === undefined) needCount(1, $.argumentCount(), "'getElementById' on 'Document'"); id = str(id); if (!id) return null; return $.byId(this, id); }
  write(...a) { checkDocumentReceiver(this); const s = writtenText(a, 'Document write'); noXML(this); K.write(this, s); }
  writeln(...a) { checkDocumentReceiver(this); const s = writtenText(a, 'Document writeln'); noXML(this); K.write(this, s + '\n'); }
  open(...a) { checkDocumentReceiver(this); if (a.length > 2) { if (docInfo(this)) fail('InvalidAccessError', 'The document has no window associated.'); return windowOpen(...a); } noXML(this); K.open(this); return this; }
  close() { checkDocumentReceiver(this); noXML(this); K.close(this); }
  execCommand(c, ui = false, v = '') {
    checkDocumentReceiver(this);
    need(1, arguments, "'execCommand' on 'Document'");
    c = lc(c);
    // A borrowed method edits the receiver's document with its own policy,
    // command guard, clipboard and selection.
    const home = K.keeperOf(this);
    const policy = home || K;
    if (policy.typesNeeded && c === 'inserthtml') v = policy.compliant('TrustedHTML', v, 'Document execCommand');
    else v = str(v);
    noXML(this);
    return !!home && home.document === this && !home.left && !!home.execCommand(c, v);
  }
  queryCommandSupported(c) { return edits(this, 'Supported', arguments, false); }
  queryCommandEnabled(c) { return edits(this, 'Enabled', arguments, false); }
  queryCommandState(c) { return edits(this, 'State', arguments, false); }
  queryCommandIndeterm(c) { return edits(this, 'Indeterm', arguments, false); }
  queryCommandValue(c) { return edits(this, 'Value', arguments, ''); }
  startViewTransition(cb = undefined) { checkDocumentReceiver(this); const p = Promise.resolve().then(cb); return { finished: p, ready: p, updateCallbackDone: p, skipTransition() {} }; }
  get designMode() { checkDocumentReceiver(this); return this[DESIGN] || 'off'; }
  set designMode(v) { checkDocumentReceiver(this); v = lc(v); if (v === 'on' || v === 'off') hide(this, DESIGN, v); }
  get bgColor() { checkDocumentReceiver(this); return bodyAttr(this, 'bgcolor'); } set bgColor(v) { checkDocumentReceiver(this); bodyAttr(this, 'bgcolor', nullStr(v)); }
  get fgColor() { checkDocumentReceiver(this); return bodyAttr(this, 'text'); } set fgColor(v) { checkDocumentReceiver(this); bodyAttr(this, 'text', nullStr(v)); }
  get linkColor() { checkDocumentReceiver(this); return bodyAttr(this, 'link'); } set linkColor(v) { checkDocumentReceiver(this); bodyAttr(this, 'link', nullStr(v)); }
  get vlinkColor() { checkDocumentReceiver(this); return bodyAttr(this, 'vlink'); } set vlinkColor(v) { checkDocumentReceiver(this); bodyAttr(this, 'vlink', nullStr(v)); }
  get alinkColor() { checkDocumentReceiver(this); return bodyAttr(this, 'alink'); } set alinkColor(v) { checkDocumentReceiver(this); bodyAttr(this, 'alink', nullStr(v)); }
  clear() { checkDocumentReceiver(this); } captureEvents() { checkDocumentReceiver(this); } releaseEvents() { checkDocumentReceiver(this); }
}
const DESIGN = $.symbol('design mode');
const bodyAttr = (d, n, v) => { const b = d.body; if (!b || $.name(b) !== 'body') return ''; if (v === undefined) return $.attr(b, n) || ''; b.setAttribute(n, nullStr(v)); };
const edits = (d, ask, args, or) => {
  checkDocumentReceiver(d);
  need(1, args, `'queryCommand${ask}' on 'Document'`);
  const c = lc(args[0]);
  noXML(d);
  const home = K.keeperOf(d);
  if (!home) return or;
  return home.editing(ask, c, or);
};
const noXML = d => { if (isXML(d)) fail('InvalidStateError', 'Only HTML documents support dynamic markup insertion.'); };
mixParentNode(Document, 9);
mixin(Document, DocumentOrShadow);
Object.defineProperty(Document.prototype, 'ariaNotify', {
  configurable: true, enumerable: true, writable: true,
  value: function ariaNotify(announcement, options = {}) {
    K.runAriaNotify(this, 'Document', 9, arguments);
  },
});
tag(Document, 'Document');
const bindDocument = realmMembers(Document.prototype, 'Document', [
  'URL', 'location', 'domain', 'referrer', 'cookie', 'lastModified', 'readyState',
  'currentScript', 'defaultView', 'hidden', 'activeElement', 'hasFocus', 'all',
  'open', 'write', 'writeln', 'close', 'execCommand', 'queryCommandEnabled',
  'queryCommandIndeterm', 'queryCommandState', 'queryCommandSupported', 'queryCommandValue',
]);
unscopable(Document, ...PARENT, 'fullscreen');
class HTMLDocument extends Document { constructor() { illegal(); } }
tag(HTMLDocument, 'HTMLDocument');
class XMLDocument extends Document { constructor() { illegal(); } }
tag(XMLDocument, 'XMLDocument');
onHandlers(Document.prototype, [...ON, 'readystatechange', 'visibilitychange', 'fullscreenchange', 'fullscreenerror', 'pointerlockchange', 'pointerlockerror']);
$.proto(-19, HTMLDocument.prototype);
const htmlDocument = (html, url) => {
  const was = $.quirks(), d = newDocument(HTMLDocument.prototype, { xml: false, type: 'text/html', url: url || K.url, quirks: false });
  if (html !== null) { const q = $.parse(d, null, html, 0, false); K.openParsed(); d[DOC].quirks = !!q; $.quirks(was); K.showChoices(d); for (const s of $.query(d, 'script', true)) $.setState(s, $.state(s) | 16); }
  return d;
};
class DOMImplementation {
  constructor() { illegal(); }
  createDocumentType(n, pub, sys) { const w = peerRealm(implementationDocument(this)); if (w) return w.DOMImplementation.prototype.createDocumentType.apply(this, arguments); need(3, arguments, "'createDocumentType' on 'DOMImplementation'"); n = str(n); if (/[\t\n\f\r \0>]/.test(n)) badChar(`Failed to execute 'createDocumentType' on 'DOMImplementation': The qualified name provided ('${n}') contains an invalid character.`); const t = own2($.create(10, n), implementationDocument(this)); $.doctype(t, str(pub), str(sys)); return t; }
  createDocument(ns, qn, type = null) {
    const w = peerRealm(implementationDocument(this)); if (w) return w.DOMImplementation.prototype.createDocument.apply(this, arguments);
    need(2, arguments, "'createDocument' on 'DOMImplementation'");
    ns = nsArg(ns); qn = qn === null ? '' : str(qn);
    if (type !== null && type !== undefined && !(type instanceof DocumentType)) throw new TypeError("Failed to execute 'createDocument' on 'DOMImplementation': parameter 3 is not of type 'DocumentType'.");
    const d = newDocument(XMLDocument.prototype, { xml: true, type: ns === NS[0] ? 'application/xhtml+xml' : ns === NS[1] ? 'image/svg+xml' : 'application/xml', url: 'about:blank' });
    const e = qn === '' ? null : d.createElementNS(ns, qn);
    if (type) insertNode(d, type, null);
    if (e) insertNode(d, e, null);
    return d;
  }
  createHTMLDocument(title = undefined) {
    const w = peerRealm(implementationDocument(this)); if (w) return w.DOMImplementation.prototype.createHTMLDocument.apply(this, arguments);
    const d = htmlDocument(null, 'about:blank');
    const t = own2($.create(10, 'html'), d), add = (p, n) => { const e = $.create(1, n); rawInsert(p, e, null); return e; };
    rawInsert(d, t, null);
    const h = add(d, 'html'), head = add(h, 'head');
    if (title !== undefined) { const x = add(head, 'title'); rawInsert(x, textIn(d, str(title)), null); }
    add(h, 'body');
    return d;
  }
  hasFeature() { implementationDocument(this); return true; }
}
tag(DOMImplementation, 'DOMImplementation');

// ---------------------------------------------------------- traversal
const NodeFilter = { NodeFilter() { illegal(); } }.NodeFilter;
expose('NodeFilter', NodeFilter);
for (const [k, v] of Object.entries({ FILTER_ACCEPT: 1, FILTER_REJECT: 2, FILTER_SKIP: 3, SHOW_ALL: 0xffffffff, SHOW_ELEMENT: 1, SHOW_ATTRIBUTE: 2, SHOW_TEXT: 4, SHOW_CDATA_SECTION: 8, SHOW_ENTITY_REFERENCE: 16, SHOW_ENTITY: 32, SHOW_PROCESSING_INSTRUCTION: 64, SHOW_COMMENT: 128, SHOW_DOCUMENT: 256, SHOW_DOCUMENT_TYPE: 512, SHOW_DOCUMENT_FRAGMENT: 1024, SHOW_NOTATION: 2048 })) Object.defineProperty(NodeFilter, k, { value: v, enumerable: true });
const W = $.symbol('walk');
// Enter the callback object's realm before resolving or invoking its
// operation. A missing method or a revoked proxy throws in that realm.
const acceptFilter = K.acceptFilter = (f, n) => {
  if (typeof f === 'function') return toULong(f(n)) & 0xffff;
  const a = f.acceptNode;
  if (typeof a !== 'function') throw new TypeError("Failed to execute 'acceptNode' on 'NodeFilter': The provided callback is not callable.");
  return toULong(Reflect.apply(a, f, [n])) & 0xffff;
};
const testNode = (w, n) => {
  if (w.active) fail('InvalidStateError', 'The filter is already running.');
  if (!((w.show >>> ($.kind(n) - 1)) & 1)) return 3;
  const f = w.filter;
  if (!f) return 1;
  const accept = K.realms ? $.nodeFilterCallback(f) : acceptFilter;
  if (!accept) throw new TypeError("Cannot invoke a filter from a detached frame.");
  w.active = true;
  try { return accept(f, n); }
  finally { w.active = false; }
};
const filterArg = f => { if (f !== null && f !== undefined && typeof f !== 'function' && typeof f !== 'object') throw new TypeError("parameter 3 is not of type 'NodeFilter'."); return f === undefined ? null : f; };
const makeWalker = (root, show, filter) => { const w = Object.create(TreeWalker.prototype); hide(w, W, { root, show: show >>> 0, filter: filterArg(filter), at: root, active: false }); return w; };
const makeIterator = (root, show, filter) => { const w = Object.create(NodeIterator.prototype), s = { root, show: show >>> 0, filter: filterArg(filter), at: root, before: true, active: false }; hide(w, W, s); iterators.push(s); return w; };
class TreeWalker {
  constructor() { illegal(); }
  get root() { return this[W].root; }
  get whatToShow() { return this[W].show; }
  get filter() { return this[W].filter; }
  get currentNode() { return this[W].at; }
  set currentNode(n) { this[W].at = isNode(n, 'currentNode'); }
  parentNode() { const w = this[W]; let n = w.at; while (n && n !== w.root) { n = $.parent(n); if (n && testNode(w, n) === 1) return w.at = n; } return null; }
  firstChild() { return walkChild(this[W], $.first, $.next); }
  lastChild() { return walkChild(this[W], $.last, $.prev); }
  previousSibling() { return walkSibling(this[W], $.prev, $.last); }
  nextSibling() { return walkSibling(this[W], $.next, $.first); }
  previousNode() {
    const w = this[W];
    let n = w.at;
    while (n !== w.root) {
      let s = $.prev(n);
      while (s) {
        n = s;
        let r = testNode(w, n);
        while (r !== 2 && $.last(n)) { n = $.last(n); r = testNode(w, n); }
        if (r === 1) return w.at = n;
        s = $.prev(n);
      }
      const p = $.parent(n);
      if (n === w.root || !p) return null;
      n = p;
      if (testNode(w, n) === 1) return w.at = n;
    }
    return null;
  }
  nextNode() {
    const w = this[W];
    if (w.filter === null) {
      const next = $.walkNext(w.at, w.root, w.show);
      if (next) w.at = next;
      return next;
    }
    let n = w.at, r = 1;
    for (;;) {
      while (r !== 2 && $.first(n)) { n = $.first(n); r = testNode(w, n); if (r === 1) return w.at = n; }
      let s = null;
      for (let t = n; t; t = $.parent(t)) { if (t === w.root) return null; s = $.next(t); if (s) break; }
      if (!s) return null;
      n = s;
      r = testNode(w, n);
      if (r === 1) return w.at = n;
    }
  }
}
if (K._prejit) K._prejit.push(Object.getOwnPropertyDescriptor(TreeWalker.prototype, 'currentNode').get, TreeWalker.prototype.nextNode);
const walkChild = (w, first, next) => {
  let n = first(w.at);
  while (n) {
    const r = testNode(w, n);
    if (r === 1) return w.at = n;
    if (r === 3) { const c = first(n); if (c) { n = c; continue; } }
    while (n) {
      const s = next(n);
      if (s) { n = s; break; }
      const p = $.parent(n);
      if (!p || p === w.root || p === w.at) return null;
      n = p;
    }
  }
  return null;
};
const walkSibling = (w, next, first) => {
  let n = w.at;
  if (n === w.root) return null;
  for (;;) {
    let s = next(n);
    while (s) {
      n = s;
      const r = testNode(w, n);
      if (r === 1) return w.at = n;
      s = first(n);
      if (r === 2 || !s) s = next(n);
    }
    n = $.parent(n);
    if (!n || n === w.root || testNode(w, n) === 1) return null;
  }
};
tag(TreeWalker, 'TreeWalker');
const following = (n, root) => { const c = $.first(n); if (c) return c; while (n && n !== root) { const s = $.next(n); if (s) return s; n = $.parent(n); } return null; };
const preceding = (n, root) => { if (n === root) return null; let p = $.prev(n); if (!p) return $.parent(n); while ($.last(p)) p = $.last(p); return p; };
const iterate = (w, next) => {
  if (w.active) fail('InvalidStateError', 'The filter is already running.');
  let n = w.at, before = w.before;
  for (;;) {
    if (next) { if (!before) { n = following(n, w.root); if (!n) return null; } else before = false; }
    else if (before) { n = preceding(n, w.root); if (!n) return null; } else before = true;
    // The filter must see the previous reference until it accepts a node.
    // Removal inside it adjusts the candidate too, even if it is accepted
    // and returned after leaving the tree.
    const candidate = w.filter ? w.candidate = {at:n, before} : null;
    let accept;
    try { accept = testNode(w, n) === 1; }
    finally { if (candidate) w.candidate = null; }
    if (accept) {
      w.at = candidate ? candidate.at : n;
      w.before = candidate ? candidate.before : before;
      return n;
    }
    if (candidate) { n = candidate.at; before = candidate.before; }
  }
};
class NodeIterator {
  constructor() { illegal(); }
  get root() { return this[W].root; }
  get referenceNode() { return this[W].at; }
  get pointerBeforeReferenceNode() { return this[W].before; }
  get whatToShow() { return this[W].show; }
  get filter() { return this[W].filter; }
  nextNode() { return iterate(this[W], true); }
  previousNode() { return iterate(this[W], false); }
  detach() {
    if (!this || !_hasOwn.call(this, W) || !('before' in this[W])) throw new TypeError('Illegal invocation');
  }
}
tag(NodeIterator, 'NodeIterator');

// ------------------------------------------------------------- ranges
// These lists hold only weak references. A range or iterator can be
// released as soon as the page drops its wrapper.
const {ranges, iterators} = treeState;
const R = $.symbol('range');
const nodeLen = n => { const k = $.kind(n); if (k === 10 || k === 2) return 0; if (k === 3 || k === 4 || k === 7 || k === 8) return $.data(n).length; const c = $.last(n); return c ? $.index(c) + 1 : 0; };
const indexOf = n => $.index(n);
// Compare boundary points: -1, 0 or 1.
const cmpPoint = (a, ao, b, bo) => { if (a === b) return ao < bo ? -1 : ao > bo ? 1 : 0; const o = $.order(a, b); if (o === -1 && $.contains(a, b)) { let c = b; while ($.parent(c) !== a) c = $.parent(c); return indexOf(c) < ao ? 1 : -1; } if (o === 1 && $.contains(b, a)) { let c = a; while ($.parent(c) !== b) c = $.parent(c); return indexOf(c) < bo ? -1 : 1; } return o; };
// Is n in node, or in a shadow tree in it?
const holdsWhole = (node, n) => {
  while (n) {
    if ($.contains(node, n)) return true;
    const root = $.root(n);
    if ($.kind(root) !== 11) break;
    n = $.hostOf(root);
  }
  return false;
};
// Asked once for a fragment that is emptied: most hold nothing that a range or
// an iterator points at, and then none has to be compared with each child.
const rangesReach = fragment => {
  for (let k = 0; k < ranges.length; k++) {
    const r = ranges[k];
    if (r.control !== undefined) { if (r.control && holdsWhole(fragment, r.control)) return true; }
    else if (holdsWhole(fragment, r.sc) || r.ec !== r.sc && holdsWhole(fragment, r.ec)) return true;
  }
  for (const w of iterators) if ($.contains(fragment, w.root)) return true;
  return false;
};
// i is the place of node in parent, if known.
const rangesRemove = (node, parent, moving = false, i = -1) => {
  let lostCaret = null;
  let gap = null;
  let kept = 0;
  // A command can create many live ranges before the next collection.
  // Avoid allocating an iterator result for each range on every mutation.
  for (let k = 0; k < ranges.length; k++) {
    const r = ranges[k];
    if (kept !== k) ranges[kept] = r;
    kept++;
    if (r.control !== undefined) {
      if (r.control && holdsWhole(node, r.control)) disconnectValueRange(r);
      continue;
    }
    // Ordinary containment already stops at a shadow root. Only composed
    // selection endpoints and control ranges follow the host chain.
    const sc = r.sc, ec = r.ec;
    const startInside = sc !== parent && (r.whole ? holdsWhole(node, sc) : $.contains(node, sc));
    const endInside = sc === ec ? startInside : ec !== parent && (r.whole ? holdsWhole(node, ec) : $.contains(node, ec));
    if (sc !== parent && ec !== parent && !startInside && !endInside) continue;
    // A caret inside a detached shadow tree has no insertion position
    // left in the document. Preserve its JS Range inside the old tree.
    // A nonempty composed selection still contracts around removed content.
    if (r.whole && sc === ec && r.so === r.eo && startInside && !$.contains(node, sc)) {
      if (!moving) lostCaret = r;
      continue;
    }
    if (i < 0) i = indexOf(node);
    if (startInside) { r.sc = parent; r.so = i; }
    else if (sc === parent && r.so > i) r.so--;
    if (endInside) { r.ec = parent; r.eo = i; }
    else if (ec === parent && r.eo > i) r.eo--;
    // Every ordinary range collapsed at the removed child now follows
    // the same gap. Track it once until a wrapper moves independently.
    if (!r.whole && r.sc === parent && r.ec === parent && r.so === i && r.eo === i) {
      if (!gap) {
        gap = r;
      } else if (r.owner) {
        gap.owner = null;
        r.owner.points = gap;
        kept--;
      }
    }
  }
  if (kept < ranges.length) ranges.length = kept;
  // Clearing removes the selection record from the shared ranges list.
  if (lostCaret) lostCaret.clear();
  for (const w of iterators) {
    if (node === w.root || !$.contains(w.root, node)) continue;
    adjustIterator(w, w.root, node, parent);
    if (w.candidate) adjustIterator(w.candidate, w.root, node, parent);
  }
};
const adjustIterator = (position, root, node, parent) => {
  if (!$.contains(node, position.at)) return;
  if (position.before) {
    for (let t = node; t && t !== root; t = $.parent(t)) {
      if ($.next(t)) { position.at = $.next(t); return; }
    }
    position.before = false;
  }
  let p = $.prev(node);
  if (!p) p = parent; else while ($.last(p)) p = $.last(p);
  position.at = p;
};
const rangesInsert = (parent, i, count) => {
  for (let k = 0; k < ranges.length; k++) {
    const r = ranges[k];
    if (r.sc === parent && r.so > i) r.so += count;
    if (r.ec === parent && r.eo > i) r.eo += count;
  }
};
const rangesReplace = (n, o, c, len) => {
  for (let k = 0; k < ranges.length; k++) {
    const r = ranges[k];
    if (r.sc !== n && r.ec !== n) continue;
    const so = r.so, eo = r.eo;
    if (r.sc === n) { if (r.so > o && r.so <= o + c) r.so = o; else if (r.so > o + c) r.so += len - c; }
    if (r.ec === n) { if (r.eo > o && r.eo <= o + c) r.eo = o; else if (r.eo > o + c) r.eo += len - c; }
    if (r.whole && (r.so !== so || r.eo !== eo)) r.moved();
  }
};
const rangesSplit = (n, t, o, p) => {
  const i = indexOf(n);
  for (let k = 0; k < ranges.length; k++) {
    const r = ranges[k];
    let moved = false;
    if (r.sc === n && r.so > o) { r.sc = t; r.so -= o; moved = true; }
    if (r.ec === n && r.eo > o) { r.ec = t; r.eo -= o; moved = true; }
    if (r.sc === p && r.so === i + 1) { r.so++; moved = true; }
    if (r.ec === p && r.eo === i + 1) { r.eo++; moved = true; }
    if (moved && r.whole) r.moved();
  }
};
// Text m is about to be merged into text c, at offset len.
const rangesMerge = (m, c, len) => {
  if (!ranges.length) return;
  const p = $.parent(m), i = indexOf(m);
  for (let k = 0; k < ranges.length; k++) {
    const r = ranges[k];
    const start = r.sc === m || (r.sc === p && r.so === i);
    const end = r.ec === m || (r.ec === p && r.eo === i);
    if (start) { r.so = len + (r.sc === m ? r.so : 0); r.sc = c; }
    if (end) { r.eo = len + (r.ec === m ? r.eo : 0); r.ec = c; }
    if ((start || end) && r.whole) r.moved();
  }
};
// A wrapper owns a stable cell, even when frozen. Shared points have no
// back reference to any cell, so dropping one wrapper cannot keep it alive.
const RANGE_CELL = $.symbol('range cell');
const newRangePoints = (owner, sc, so, ec, eo) => {
  const p = { owner, sc, so, ec, eo, control: undefined, whole: false };
  owner.points = p;
  ranges.push(p);
  return p;
};
const writableRangePoints = r => {
  const p = r[R];
  if (p.owner !== null) return p;
  return newRangePoints(r[RANGE_CELL], p.sc, p.so, p.ec, p.eo);
};
const setBoundary = (r, sc, so, ec, eo) => { const p = writableRangePoints(r); p.sc = sc; p.so = so; p.ec = ec; p.eo = eo; if (theSelection[SEL].r === r) rangeMoved(0); };
const contained = (p, n) => { const q = $.parent(n); if (!q) return false; const i = indexOf(n); return cmpPoint(n, 0, p.sc, p.so) > 0 && cmpPoint(n, nodeLen(n), p.ec, p.eo) < 0; };
const abstractRangePoints = range => {
  if (!_hasOwn.call(range, RANGE_CELL) && !_hasOwn.call(range, R)) throw new TypeError('Illegal invocation');
  return range[R];
};
class AbstractRange {
  constructor() { illegal(); }
  get startOffset() { return abstractRangePoints(this).so; }
  get endOffset() { return abstractRangePoints(this).eo; }
  get collapsed() { const p = abstractRangePoints(this); return p.sc === p.ec && p.so === p.eo; }
}
tag(AbstractRange, 'AbstractRange');
const nodeRangePoints = range => {
  const points = abstractRangePoints(range);
  if (!points || points.control !== undefined) throw new TypeError('Illegal invocation');
  return points;
};
class NodeRange extends AbstractRange {
  get startContainer() { return nodeRangePoints(this).sc; }
  get endContainer() { return nodeRangePoints(this).ec; }
}
tag(NodeRange, 'NodeRange');

// Opaque endpoints are UTF-16 offsets in a control value. Keep these
// records in the same weak list as live DOM ranges. No internal text
// node is exposed as a start or end container.
const disconnectValueRange = r => { r.control = null; r.so = r.eo = 0; };
const editValueRanges = (control, start, end, size) => {
  if (!ranges.length) return;
  const move = i => i <= start ? i : i <= end ? start : i + size - (end - start);
  for (const r of ranges) if (r.control === control) {
    r.so = move(r.so);
    r.eo = move(r.eo);
  }
};
const valueRects = r => r.control && $.connected(r.control) ? $.rangeRect(r.control, r.so, r.eo) : [];
class OpaqueRange extends AbstractRange {
  disconnect() { disconnectValueRange(this[R]); }
  getClientRects() { return rectList(this.collapsed ? [] : valueRects(this[R])); }
  getBoundingClientRect() { return rangeBounds(valueRects(this[R])); }
}
tag(OpaqueRange, 'OpaqueRange');
const rangeNode = (n, m) => { if (!$.isNode(n)) throw new TypeError(`Failed to execute '${m}' on 'Range': parameter 1 is not of type 'Node'.`); return n; };
const setPoint = (r, n, o, start) => {
  o = toULong(o);
  if ($.kind(n) === 10) fail('InvalidNodeTypeError', 'The node provided is of type DocumentType.');
  if (o > nodeLen(n)) fail('IndexSizeError', `There is no child at offset ${o}.`);
  const p = writableRangePoints(r);
  if (start) { if ($.root(n) !== $.root(p.sc) || cmpPoint(n, o, p.ec, p.eo) > 0) { p.ec = n; p.eo = o; } p.sc = n; p.so = o; }
  else { if ($.root(n) !== $.root(p.sc) || cmpPoint(n, o, p.sc, p.so) < 0) { p.sc = n; p.so = o; } p.ec = n; p.eo = o; }
  if (theSelection[SEL].r === r) rangeMoved(start ? 1 : 2);
};
const parentFor = n => $.parent(n) || fail('InvalidNodeTypeError', 'the given Node has no parent.');
const newRange = (sc, so, ec, eo) => { const r = new Range(); setBoundary(r, sc, so, ec, eo); return r; };
const isData = n => { const k = $.kind(n); return k === 3 || k === 4 || k === 7 || k === 8; };
const sliceOf = (n, s, e) => { const c = cloneNode(n, false, docOf(n)); $.setData(c, $.data(n).slice(s, e)); return c; };
const checkRange = range => {
  if (!range || !_hasOwn.call(range, RANGE_CELL)) throw new TypeError('Illegal invocation');
};
class Range extends NodeRange {
  constructor() {
    const r = Object.create(new.target.prototype), cell = {};
    hide(r, RANGE_CELL, cell);
    newRangePoints(cell, G.document, 0, G.document, 0);
    return r;
  }
  get [R]() { return this[RANGE_CELL].points; }
  get commonAncestorContainer() { const p = this[R]; let n = p.sc; while (n && !$.contains(n, p.ec)) n = $.parent(n); return n; }
  setStart(n, o) { checkRange(this); need(2, arguments, "'setStart' on 'Range'"); setPoint(this, rangeNode(n, 'setStart'), o, true); }
  setEnd(n, o) { checkRange(this); need(2, arguments, "'setEnd' on 'Range'"); setPoint(this, rangeNode(n, 'setEnd'), o, false); }
  setStartBefore(n) { checkRange(this); need(1, arguments, "'setStartBefore' on 'Range'"); setPoint(this, parentFor(rangeNode(n, 'setStartBefore')), indexOf(n), true); }
  setStartAfter(n) { checkRange(this); need(1, arguments, "'setStartAfter' on 'Range'"); setPoint(this, parentFor(rangeNode(n, 'setStartAfter')), indexOf(n) + 1, true); }
  setEndBefore(n) { checkRange(this); need(1, arguments, "'setEndBefore' on 'Range'"); setPoint(this, parentFor(rangeNode(n, 'setEndBefore')), indexOf(n), false); }
  setEndAfter(n) { checkRange(this); need(1, arguments, "'setEndAfter' on 'Range'"); setPoint(this, parentFor(rangeNode(n, 'setEndAfter')), indexOf(n) + 1, false); }
  collapse(start = false) { const p = writableRangePoints(this); if (start) { p.ec = p.sc; p.eo = p.so; } else { p.sc = p.ec; p.so = p.eo; } if (theSelection[SEL].r === this) rangeMoved(0); }
  selectNode(n) { checkRange(this); need(1, arguments, "'selectNode' on 'Range'"); const q = parentFor(rangeNode(n, 'selectNode')), i = indexOf(n); setBoundary(this, q, i, q, i + 1); }
  selectNodeContents(n) { checkRange(this); need(1, arguments, "'selectNodeContents' on 'Range'"); if ($.kind(rangeNode(n, 'selectNodeContents')) === 10) fail('InvalidNodeTypeError', 'The node provided is of type DocumentType.'); setBoundary(this, n, 0, n, nodeLen(n)); }
  compareBoundaryPoints(how, r) {
    need(2, arguments, "'compareBoundaryPoints' on 'Range'");
    checkRange(this);
    how = toULong(how) & 0xffff;
    checkRange(r);
    if (how > 3) fail('NotSupportedError', `The comparison method provided must be one of 'START_TO_START', 'START_TO_END', 'END_TO_END', or 'END_TO_START'.`);
    const a = this[R], b = r[R];
    if ($.root(a.sc) !== $.root(b.sc)) fail('WrongDocumentError', 'The source range is in a different document than this range.');
    const p = [[a.sc, a.so, b.sc, b.so], [a.ec, a.eo, b.sc, b.so], [a.ec, a.eo, b.ec, b.eo], [a.sc, a.so, b.ec, b.eo]][how];
    return cmpPoint(p[0], p[1], p[2], p[3]);
  }
  deleteContents() {
    if (this.collapsed) return;
    const p = this[R], { sc, so, ec, eo } = p;
    if (sc === ec && isData(sc)) { replaceData(sc, so, eo - so, ''); return; }
    const gone = [];
    const visit = x => { for (; x; x = $.next(x)) { if (contained(p, x)) gone.push(x); else visit($.first(x)); } };
    visit($.first(this.commonAncestorContainer));
    let node = sc, off = so;
    if (!$.contains(sc, ec)) { let n = sc; while ($.parent(n) && !$.contains($.parent(n), ec)) n = $.parent(n); node = $.parent(n); off = indexOf(n) + 1; }
    if (isData(sc)) replaceData(sc, so, nodeLen(sc) - so, '');
    for (const x of gone) removeNode(x);
    if (isData(ec)) replaceData(ec, 0, eo, '');
    setBoundary(this, node, off, node, off);
  }
  extractContents() { const w = peerRealm(this); if (w) return w.Range.prototype.extractContents.apply(this, arguments); return takeContents(this, true); }
  cloneContents() { const w = peerRealm(this); if (w) return w.Range.prototype.cloneContents.apply(this, arguments); return takeContents(this, false); }
  insertNode(n) {
    need(1, arguments, "'insertNode' on 'Range'");
    rangeNode(n, 'insertNode');
    const p = this[R], s = p.sc;
    if ($.kind(s) === 7 || $.kind(s) === 8 || (isText(s) && !$.parent(s)) || s === n) hierarchy();
    let ref = isText(s) ? s : $.kids(s, false)[p.so] || null;
    const parent = ref ? $.parent(ref) : s;
    mayInsert(parent, n, ref, false);
    if (isText(s)) ref = splitText(s, p.so);
    if (n === ref) ref = $.next(ref);
    if ($.parent(n)) removeNode(n);
    let off = ref ? indexOf(ref) : nodeLen(parent);
    off += $.kind(n) === 11 ? nodeLen(n) : 1;
    insertNode(parent, n, ref);
    if (this.collapsed) {
      const end = writableRangePoints(this);
      end.ec = parent;
      end.eo = off;
    }
  }
  surroundContents(n) {
    need(1, arguments, "'surroundContents' on 'Range'");
    rangeNode(n, 'surroundContents');
    const { sc, ec } = this[R], up = x => (isText(x) ? $.parent(x) : x);
    if (up(sc) !== up(ec)) fail('InvalidStateError', 'The Range has partially selected a non-Text node.');
    const k = $.kind(n);
    if (k === 9 || k === 10 || k === 11) fail('InvalidNodeTypeError', `The node provided is of type '${n.nodeName}'.`);
    const f = this.extractContents();
    if ($.first(n)) replaceAll(n, null);
    this.insertNode(n);
    insertNode(n, f, null);
    this.selectNode(n);
  }
  expand(unit = '') { expandRange(this, str(unit)); }
  cloneRange() { const w = peerRealm(this); if (w) return w.Range.prototype.cloneRange.apply(this, arguments); const p = this[R]; return newRange(p.sc, p.so, p.ec, p.eo); }
  detach() { checkRange(this); }
  isPointInRange(n, o) { need(2, arguments, "'isPointInRange' on 'Range'"); rangeNode(n, 'isPointInRange'); const p = this[R]; if ($.root(n) !== $.root(p.sc)) return false; pointOk(n, toULong(o)); o = toULong(o); return cmpPoint(n, o, p.sc, p.so) >= 0 && cmpPoint(n, o, p.ec, p.eo) <= 0; }
  comparePoint(n, o) { need(2, arguments, "'comparePoint' on 'Range'"); rangeNode(n, 'comparePoint'); const p = this[R]; if ($.root(n) !== $.root(p.sc)) fail('WrongDocumentError', 'The node provided and the Range are not in the same tree.'); o = toULong(o); pointOk(n, o); return cmpPoint(n, o, p.sc, p.so) < 0 ? -1 : cmpPoint(n, o, p.ec, p.eo) > 0 ? 1 : 0; }
  intersectsNode(n) { need(1, arguments, "'intersectsNode' on 'Range'"); rangeNode(n, 'intersectsNode'); const p = this[R]; if ($.root(n) !== $.root(p.sc)) return false; const q = $.parent(n); if (!q) return true; const i = indexOf(n); return cmpPoint(q, i, p.ec, p.eo) < 0 && cmpPoint(q, i + 1, p.sc, p.so) > 0; }
  toString() { return rangeTexts(this).map(([n, s, e]) => $.data(n).slice(s, e)).join(''); }
  createContextualFragment(h) {
    need(1, arguments, "'createContextualFragment' on 'Range'");
    let c = this[R].sc;
    if ($.kind(c) !== 1) c = $.kind(c) === 9 || $.kind(c) === 11 ? null : $.parent(c);
    if (!c || $.kind(c) !== 1 || ($.name(c) === 'html' && htmlNames(c))) c = bodyFor(c || this[R].sc);
    h = K.typesNeeded ? K.compliant('TrustedHTML', h, 'Range createContextualFragment') : str(h);
    // A script without an end tag never runs.
    if (/<script/i.test(h) && !isXML(docOf(c))) return markupInto(fragmentIn(docOf(c)), c, h, null, true);
    const f = fragmentFrom(c, h);
    // The document of a template's content has no registry.
    if (isTemplate(c) && globalRegistry(docOf(c))) for (const n of $.query(f, '*', true)) if (!$.noRegistry(n)) $.noRegistry(n, 1);
    if (watchCustom()) upgradeTree(f);
    return f;
  }
  getClientRects() { return rectList(rangeRects(this)); }
  getBoundingClientRect() {
    const l = rangeRects(this);
    if (!l.length && $.kind(this.startContainer) === 1 && !this.collapsed) return this.startContainer.getBoundingClientRect();
    return rangeBounds(l);
  }
}
const rangeBounds = rects => {
  const l = rects.map(r => makeRect(r[0], r[1], r[2], r[3]));
  if (!l.length) return makeRect(0, 0, 0, 0);
  const full = l.filter(r => r.width > 0 && r.height > 0);
  if (!full.length) return l[0];
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const r of full) {
    x0 = Math.min(x0, r.left);
    y0 = Math.min(y0, r.top);
    x1 = Math.max(x1, r.right);
    y1 = Math.max(y1, r.bottom);
  }
  return makeRect(x0, y0, x1 - x0, y1 - y0);
};

const rangeRects = r => { const out = []; for (const [n, s, e] of rangeTexts(r, true)) out.push(...(e < 0 ? $.rects(n) : $.rangeRect(n, s, e))); return out; };
// The parts of text nodes a range holds; `whole`: an element all of which it
// holds for what's in that.
const rangeTexts = (r, whole) => {
  const p = r[R], out = [], root = r.commonAncestorContainer;
  let n = root;
  if (!isText(root)) { n = p.sc; if (!isText(n)) { n = $.first(p.sc) ? $.kids(p.sc, false)[p.so] || null : null; if (!n) { n = p.sc; while (n && n !== root && !$.next(n)) n = $.parent(n); n = n && n !== root ? $.next(n) : null; } } }
  // The first node past the end. An end inside text stops the walk itself.
  let stop = null;
  if (!isText(p.ec)) {
    stop = $.kids(p.ec, false)[p.eo] || null;
    for (let c = p.ec; !stop && c && c !== root; c = $.parent(c)) stop = $.next(c);
  }
  for (; n && n !== stop; n = following(n, root)) {
    if (!isText(n)) {
      if (whole && n !== root && $.kind(n) === 1 && !$.contains(n, p.ec)) {
        if (whole === 'highlights') {
          if (['img', 'canvas', 'video'].includes($.name(n))) out.push([n, 0, 1]);
        } else if (!out.held || !$.contains(out.held, n)) {
          // A display:contents wrapper contributes no box of its own.
          // Leave its first boxed descendants eligible for the range.
          if ($.style(n, 'display') === 'contents') continue;
          out.push([n, 0, -1]);
          out.held = n;
        }
      }
      continue;
    }
    const len = $.data(n).length, s = n === p.sc ? p.so : 0;
    if (n === p.ec) { out.push([n, s, p.eo]); break; }
    out.push([n, s, len]);
    if (n === root) break;
  }
  return out;
};
const pointOk = (n, o) => { if ($.kind(n) === 10) fail('InvalidNodeTypeError', 'The node provided is of type DocumentType.'); if (o > nodeLen(n)) fail('IndexSizeError', `The offset ${o} is larger than the node's length (${nodeLen(n)}).`); };
// Copy a range's contents to a fragment, taking them out of the tree or not.
const takeContents = (range, take) => {
  const f = fragmentIn(docOf(range[R].sc));
  if (range.collapsed) return f;
  const p = range[R], { sc, so, ec, eo } = p;
  const cut = (n, s, e) => { const c = sliceOf(n, s, e); rawInsert(f, c, null); if (take) replaceData(n, s, e - s, ''); return c; };
  if (sc === ec && isData(sc)) { cut(sc, so, eo); return f; }
  const common = range.commonAncestorContainer;
  let first = null, last = null;
  if (!$.contains(sc, ec)) { first = sc; while ($.parent(first) !== common) first = $.parent(first); }
  if (!$.contains(ec, sc)) { last = ec; while ($.parent(last) !== common) last = $.parent(last); }
  // A child that holds an end of the range is only partly in it.
  const all = $.kids(common, false).slice(first ? indexOf(first) + 1 : so, last ? indexOf(last) : eo);
  if (all.some(c => $.kind(c) === 10)) hierarchy();
  let node = sc, off = so;
  if (first) { node = common; off = indexOf(first) + 1; }
  const part = (n, s1, o1, e1, o2) => { const c = cloneNode(n, false, docOf(n)); rawInsert(f, c, null); insertInto(c, takeContents(newRange(s1, o1, e1, o2), take), null, true); };
  if (first && isData(first)) cut(sc, so, nodeLen(sc));
  else if (first) part(first, sc, so, first, nodeLen(first));
  for (const c of all) if (take) insertInto(f, c, null, true); else rawInsert(f, cloneNode(c, true, docOf(c)), null);
  if (last && isData(last)) cut(ec, 0, eo);
  else if (last) part(last, last, 0, ec, eo);
  if (take) setBoundary(range, node, off, node, off);
  return f;
};
tag(Range, 'Range');
for (const [k, v] of [['START_TO_START', 0], ['START_TO_END', 1], ['END_TO_END', 2], ['END_TO_START', 3]]) for (const o of [Range, Range.prototype]) Object.defineProperty(o, k, { value: v, enumerable: true });
tag(class StaticRange extends NodeRange {
  constructor(i) {
    need(1, arguments, "'StaticRange'");
    if (i === null || (typeof i !== 'object' && typeof i !== 'function')) throw new TypeError("Failed to construct 'StaticRange': parameter 1 is not of type 'StaticRangeInit'.");
    for (const k of ['endContainer', 'endOffset', 'startContainer', 'startOffset']) if (i[k] === undefined) throw new TypeError(`Failed to construct 'StaticRange': required member ${k} is undefined.`);
    for (const k of ['startContainer', 'endContainer']) { if (!$.isNode(i[k])) throw new TypeError(`Failed to construct 'StaticRange': member ${k} is not of type 'Node'.`); if ($.kind(i[k]) === 10 || $.kind(i[k]) === 2) fail('InvalidNodeTypeError', 'Neither startContainer nor endContainer can be a DocumentType or Attr node.'); }
    const r = Object.create(new.target.prototype);
    hide(r, R, { sc: i.startContainer, so: toULong(i.startOffset), ec: i.endContainer, eo: toULong(i.endOffset) });
    return r;
  }
}, 'StaticRange');

// ---------------------------------------------------------- selection
const SEL = $.symbol('selection');
const MOVE_SELECTION = $.symbol('move selection');
// Whether a node is in the document, be it through shadow roots.
const ours = n => hostTop(n) === G.document;
// Compare boundary points across shadow roots: -1, 0, 1, or NaN for separate trees.
const treeSteps = n => { const l = []; for (;;) { const p = $.parent(n); if (p) { l.push(indexOf(n)); n = p; continue; } const h = $.kind(n) === 11 ? $.hostOf(n) : null; if (!h) break; l.push(-1); n = h; } return [n, l.reverse()]; };
const cmpComposed = (a, ao, b, bo) => {
  if (a === b) return ao < bo ? -1 : ao > bo ? 1 : 0;
  const [ra, x] = treeSteps(a), [rb, y] = treeSteps(b);
  if (ra !== rb) return NaN;
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  if (x.length === y.length) return 0;
  return x.length < y.length ? (ao <= y[n] ? -1 : 1) : bo <= x[n] ? 1 : -1;
};
const selected = (s, r, back, ends) => {
  const st = s[SEL], was = st.r, c = st.c;
  st.r = r;
  st.inlinePosition = null;
  st.back = !!back;
  if (ends) [c.sc, c.so, c.ec, c.eo] = ends;
  else if (r) { const p = r[R]; c.sc = p.sc; c.so = p.so; c.ec = p.ec; c.eo = p.eo; } else { c.sc = c.ec = null; }
  st.dir = r && (c.sc !== c.ec || c.so !== c.eo) ? (back ? 'backward' : 'forward') : 'none';
  // Track the composed selection endpoints with the same weak records
  // as live ranges, even when the mutation comes from another window.
  if (!was && r) ranges.push(c);
  else if (was && !r) forgetSelection(c);
  if (was === null && r === null) return;
  selectionMoved();
  if (r) focusSelected(s);
};
// What can be edited around the start of the selection gets the focus.
const focusSelected = s => {
  const host = K.richHost(s[SEL].c.sc);
  if (host && host !== $.focus()) K.focus(host, { preventScroll: true });
};
const forgetSelection = c => {
  const i = ranges.indexOf(c);
  if (i !== -1) ranges.splice(i, 1);
};
// Selection relevance includes elements between the two endpoints, even
// when there is no text to highlight. Keep the range in its own realm.
let selectionBoxVersion = null;
const updateSelectionBoxes = afterLayout => {
  const c = theSelection[SEL].c;
  const active = c.sc && (c.sc !== c.ec || c.so !== c.eo);
  if (!active && selectionBoxVersion === null) return;
  $.selectionRange(c.sc, c.so, c.ec, c.eo);
  // The next layout can register new boxes even if the DOM is unchanged.
  selectionBoxVersion = !active ? null : afterLayout ? $.version() : -1;
};
const selectionMoved = () => {
  updateSelectionBoxes(false);
  K.caretSince = K.now();
  if (!K.selScheduled) {
    K.selScheduled = true;
    setTimeout(() => { K.selScheduled = false; showSelection(); fireSimple(G.document, 'selectionchange'); }, 0);
  }
};
// Have what's selected painted as that.
let shown = false, shownField = null;
// What is selected in the field with the focus can change without the page's
// selection: ask before a picture is taken.
K.showField = () => {
  const n = $.focus(), r = n && n[SELR];
  if (r && r.start < r.end ? !shownField || shownField[0] !== n || shownField[1] !== r.start || shownField[2] !== r.end : shownField) showSelection();
};
const showSelection = () => {
  const n = $.focus();
  shownField = null;
  let list = [];
  const r = selRange0();
  if (n && n[SELR] && n[SELR].start < n[SELR].end) list.push(shownField = [n, n[SELR].start, n[SELR].end]);
  else if (r) {
    const c = theSelection[SEL].c;
    if ($.root(c.sc) === $.root(c.ec) && !K.shadows) { if (!r.collapsed) list = rangeTexts(r, 'highlights'); }
    else {
      // across shadow roots, what's seen between the two ends
      const visit = x => {
        if ($.kind(x) === 3) { const len = $.data(x).length; const s = x === c.sc ? c.so : cmpComposed(x, 0, c.sc, c.so) < 0 ? len : 0, e = x === c.ec ? c.eo : cmpComposed(x, len, c.ec, c.eo) > 0 ? 0 : len; if (s < e) list.push([x, s, e]); return; }
        if ($.kind(x) !== 1 && $.kind(x) !== 11) return;
        if (['img', 'canvas', 'video'].includes($.name(x)) && cmpComposed(c.sc, c.so, x, 0) <= 0 && cmpComposed(x, 0, c.ec, c.eo) <= 0) { list.push([x, 0, 1]); return; }
        const sh = $.kind(x) === 1 ? $.shadow(x, false) : null;
        const l = sh ? $.kids(sh, false) : isSlot(x) ? slotted(x) : [];
        for (const k of l.length || sh ? l : $.kids(x, false)) visit(k);
      };
      visit(document.documentElement);
    }
  }
  if (r && list.length) list = list.filter(([x]) => $.kind(x) !== 3 || !(blocked(x) || unselectable($.parent(x))));
  if (!list.length && !shown) return;
  shown = list.length > 0;
  $.selection(null);
  for (const [x, s, e] of list) $.selection(x, s, e);
};
// The selection's range was changed by itself: which end of it, 1 or 2, or 0 for both.
const rangeMoved = end => {
  const { r, c } = theSelection[SEL], p = r[R];
  if (end !== 2) { c.sc = p.sc; c.so = p.so; }
  if (end !== 1) { c.ec = p.ec; c.eo = p.eo; }
  if (end && cmpComposed(c.sc, c.so, c.ec, c.eo) > 0) { if (end === 1) { c.ec = c.sc; c.eo = c.so; } else { c.sc = c.ec; c.so = c.eo; } }
  selectionMoved();
};
// The selection's range, as long as it's in the document.
const selRange0 = (s = theSelection) => {
  const { r, c } = s[SEL];
  if (!r) return null;
  if (!ours(c.sc) || !ours(c.ec)) { forgetSelection(c); s[SEL].r = null; s[SEL].back = false; s[SEL].dir = 'none'; c.sc = c.ec = null; return null; }
  if (!ours(r[R].sc)) { const p = r[R]; const q = newRange(c.sc, c.so, c.sc, c.so); setPoint(q, c.ec, c.eo, false); void p; s[SEL].r = q; return q; }
  return r;
};
// Select from one point to another, either of which may come first.
const selectFrom = (s, a, ao, b, bo) => {
  const back = cmpComposed(a, ao, b, bo) > 0;
  if (back) [a, ao, b, bo] = [b, bo, a, ao];
  const r = newRange(a, ao, a, ao);
  setPoint(r, b, bo, false);
  selected(s, r, back, [a, ao, b, bo]);
};
const selAnchor = s => { const { c, back } = s[SEL]; return back ? [c.ec, c.eo] : [c.sc, c.so]; };
// Words, lines and characters, over the text of a document as it is shown.
const UNSEEN = ['template', 'textarea', 'select', 'option'];
const SEARCH_UNSEEN = ['script', 'style', 'head', 'title'];
// Caret movement and editing commands must agree on which subtrees
// have editable contents. An object can switch to its fallback children.
const isAtomicEditChild = (n, reading = false) => {
  if (!n || $.kind(n) !== 1) return false;
  // A caret moves past what it can't edit, and one in plain
  // content past what can be edited.
  const editing = $.attr(n, 'contenteditable');
  if (editing !== null && (lc(editing) === 'false') !== reading) return true;
  switch ($.name(n)) {
    case 'object': return !!($.state(n) & OBJECT_ACTIVE);
    case 'audio': return $.attr(n, 'controls') !== null;
    case 'embed': return !!$.attr(n, 'src');
    case 'img': case 'iframe': case 'video': case 'meter':
    case 'progress': case 'canvas': case 'input': case 'select': case 'textarea':
      return true;
    default: return false;
  }
};
// Hidden text that a search may find, and then shows.
const isUntilFound = n => $.ns(n) === 0 && lc($.attr(n, 'hidden') || '') === 'until-found';
// What a node is in the text of a document: 'text', 'atom', an element's display
// value, '' for omitted content or null for a break without text.
const runKind = (n, visible, editing) => {
  const k = $.kind(n);
  let parent = $.parent(n);
  // A rendered head participates alongside the body. Keep stray siblings
  // outside both the full text walk and single-step movement.
  if (parent && $.name(parent) === 'html' && parent === document.documentElement &&
      document.body && n !== document.body && n !== document.head) return '';
  if (k === 3) {
    if ($.kind(parent) === 11) parent = $.hostOf(parent);
    if (visible && parent && $.style(parent, 'visibility') !== 'visible') return '';
    return 'text';
  }
  if (k !== 1) return '';
  const atom = editing && isAtomicEditChild(n, editing === 'reading');
  if (!atom && UNSEEN.includes($.name(n))) return '';
  // SVG metadata has no rendered text even when its display is inline.
  if ($.ns(n) === 1 && ['defs', 'title', 'desc', 'metadata', 'script', 'style'].includes($.name(n))) return '';
  if (visible === 'found' && SEARCH_UNSEEN.includes($.name(n))) return '';
  const d = $.style(n, 'display');
  if (d === 'none') return '';
  // A locked block still separates the words before and after it.
  if (visible && $.style(n, 'content-visibility') === 'hidden' && !(visible === 'found' && isUntilFound(n))) {
    if (d === 'inline' || d === 'contents') return '';
    return null;
  }
  return atom ? 'atom' : d;
};
// Do not join the words on either side of replaced content, and
// never expose a descendant of a nested shadow tree as an endpoint.
const runCloses = n => $.shadow(n, false) || (isSlot(n) && slotted(n).length > 0) || /^(audio|video|img|canvas|iframe|input)$/.test($.name(n));
const textRun = (root = document, visible = false, editing = false) => {
  const list = [], starts = new Map(), extents = new Map(), breaks = new Set([0]), parts = [];
  let size = 0;
  // Joined at the end: adding to one string would copy all that came before.
  const take = s => { parts.push(s); size += s.length; };
  const visit = n => {
    const d = runKind(n, visible, editing);
    if (d === null) breaks.add(size);
    if (!d) return;
    starts.set(n, size);
    if (d === 'text') { const s = $.data(n); list.push({ n, at: size, len: s.length, text: true }); take(s); return; }
    if (d === 'atom') {
      list.push({ n, at: size, len: 1, text: false, atom: true });
      take('\ufffc');
      return;
    }
    if ($.name(n) === 'br') { breaks.add(size); list.push({ n, at: size, len: 1, text: false }); take('\n'); breaks.add(size); return; }
    const line = !/^(inline|ruby|contents|none)/.test(d);
    if (line) breaks.add(size);
    const from = size;
    // A caret stops on both sides of a table and of a rule.
    const beside = editing && (d === 'table' || $.name(n) === 'hr');
    if (beside) list.push({ n, at: from, len: 0, text: false, side: 0 });
    if (runCloses(n)) breaks.add(from);
    else for (let c = $.first(n); c; c = $.next(c)) visit(c);
    if (line) breaks.add(size);
    if (beside) list.push({ n, at: size, len: 0, text: false, side: 1 });
    extents.set(n, [from, size]);
  };
  if ($.kind(root) === 9) {
    if (root.documentElement) visit(root.documentElement);
  } else {
    starts.set(root, 0);
    for (let c = $.first(root); c; c = $.next(c)) visit(c);
    extents.set(root, [0, size]);
  }
  breaks.add(size);
  return { list, starts, extents, breaks, text: parts.join('') };
};
const runPlace = (run, n, o) => {
  if ($.kind(n) === 3) return run.starts.has(n) ? run.starts.get(n) + o : -1;
  const kids = $.kids(n, false);
  if (kids[o] && run.starts.has(kids[o])) return run.starts.get(kids[o]);
  if (!run.starts.has(n)) return -1;
  return (run.extents.get(n) || [0, run.starts.get(n)])[1];
};
// Can the text of a document go on from element n, of kind d, to what is in it?
const runOpens = (n, d) => d && d !== 'text' && d !== 'atom' && $.name(n) !== 'br' && !runCloses(n);
// Does n have a part in textRun(root, true, editing)? Asks only what it is in.
const runHolds = (root, n, editing) => {
  let top = root;
  if ($.kind(root) === 9) {
    const all = root.documentElement;
    if (!all || !runKind(all, true, editing)) return false;
    top = all;
  } else if (n === root) return true;
  if (!runKind(n, true, editing)) return false;
  for (let e = n; e !== top;) {
    e = $.parent(e);
    if (!e) return false;
    if (e === root) return top === root;
    if (!runOpens(e, runKind(e, true, editing))) return false;
  }
  return true;
};
// Does runPlace(textRun(root, true, editing), n, o) find a place?
const runPlaced = (root, n, o, editing) => {
  const kid = $.kind(n) === 3 ? null : $.kids(n, false)[o];
  return !!kid && runHolds(root, kid, editing) || runHolds(root, n, editing);
};
const runPoint = (run, p, forward) => {
  let before = null, after = null, last = null;
  for (const e of run.list) {
    if (!e.text) continue;
    last = e;
    if (e.at < p && p <= e.at + e.len) before = e;
    if (e.at === p && !after) after = e;
  }
  if (after && before && !forward) return [after.n, 0];
  if (before) return [before.n, p - before.at];
  return after ? [after.n, 0] : last ? [last.n, last.len] : null;
};
// A visibly collapsed space can span many UTF-16 offsets. Keep the
// mapping back to DOM positions as we feed rendered text to the segmenter.
const textSegment = (run, pos, unit, end, before) => {
  const {text, breaks} = run;
  let a = 0, b = text.length;
  if (unit !== 'document') for (const cut of breaks) {
    if (cut > pos || cut === pos && cut > 0 && before) { b = cut; break; }
    if (cut < text.length) a = cut;
  }
  const space = /[\t\n\f\r ]/;
  while (a < b && space.test(text[a])) a++;
  while (b > a && space.test(text[b-1])) b--;
  if (a === b) return -1;
  if (unit === 'block' || unit === 'document') return end ? b : a;
  const offsets = [a], chars = [];
  let at = 0, lastSpace = false;
  for (let i = a; i < b; i++) {
    const ws = space.test(text[i]);
    if (ws && lastSpace) continue;
    chars.push(ws ? ' ' : text[i]);
    offsets.push(i + 1);
    if (i < pos) at++;
    lastSpace = ws;
  }
  if (unit === 'word' && at === chars.length) return b;
  let left = 0, right = chars.length;
  const part = segmentsForText(new SegmenterForText('en', {granularity:unit}), chars.join(''));
  for (const {index} of part) {
    if (index <= at && !(unit === 'sentence' && !end && index === at)) left = index;
    if (index > at + (unit === 'sentence' && end ? 1 : 0)) { right = index; break; }
  }
  return offsets[end ? right : left];
};
const SegmenterForText = Intl.Segmenter;
const segmentsForText = Function.prototype.call.bind(SegmenterForText.prototype.segment);
// Keyboard navigation uses a virama immediately before a letter to
// join Indic consonants. A ZWJ between them introduces a caret stop.
// Unicode Indic_Syllabic_Category=Virama, except the Tamil pulli.
const editingVirama = /[\u094d\u09cd\u0a4d\u0acd\u0b4d\u0c4d\u0ccd\u0d4d\u0dca\u1b44\ua806\ua8c4\ua9c0\u{11046}\u{110b9}\u{111c0}\u{11235}\u{1134d}\u{11442}\u{114c2}\u{115bf}\u{1163f}\u{116b6}\u{11839}\u{119e0}\u{11c3f}]/u;
const previousScalar = (text, end) => end - (end >= 2 && text.codePointAt(end - 2) > 0xffff ? 2 : 1);
// Ask ICU about one cluster, without retaining versions of an edited field
// in the public Segmenter cache. Grow past long clusters and runs whose
// boundaries can depend on earlier text (e.g. pairs of regional indicators).
const clusterAt = (text, i) => {
  for (let radius = 16; ; radius *= 2) {
    let a = Math.max(0, i - radius), b = Math.min(text.length, i + radius);
    if (a && text.codePointAt(a - 1) > 0xffff) a--;
    if (b < text.length && text.codePointAt(b - 1) > 0xffff) b++;
    if (a && /^[\u200d\p{Grapheme_Extend}\p{Regional_Indicator}\p{Emoji_Modifier}]/u.test(text.slice(a, a + 2))) continue;
    const part = K.ask('intl', {cls:'Segmenter', method:'segmentAt', locales:['en'], options:{}, args:[text.slice(a,b),i-a]})?.value;
    if (!part || part.length !== 2) return null;
    const start = a + part[0], end = a + part[1];
    if (start < a || start > i || end <= i || end > b) return null;
    if ((start === a && a) || (end === b && b < text.length)) continue;
    return [start, end];
  }
};
const characterEdge = (text, offset, forward, deleting = false) => {
  const pos = forward ? offset : offset - 1;
  if (pos < 0 || pos >= text.length) return offset;
  const unit = text.charCodeAt(pos);
  if (forward && unit === 13 && text.charCodeAt(pos + 1) === 10) return offset + 2;
  if (!forward && unit === 10 && text.charCodeAt(pos - 1) === 13) return offset - 2;
  if (unit < 128 && (forward ? !(text.charCodeAt(pos + 1) >= 128) : !(text.charCodeAt(pos - 1) >= 128))) {
    return offset + (forward ? 1 : -1);
  }
  // Backspace can erase a single accent, but keeps emoji sequences,
  // flags, keycaps and variation selectors with their base.
  const scalar = forward ? pos + (text.codePointAt(pos) > 0xffff ? 2 : 1) : previousScalar(text, offset);
  if (!forward && deleting) {
    const ch = text.slice(scalar, offset);
    if (!/[\u20e3\ufe00-\ufe0f\u{e0020}-\u{e007f}\u{e0100}-\u{e01ef}\p{Regional_Indicator}\p{Emoji_Modifier}]/u.test(ch)
        && !(text.charCodeAt(scalar - 1) === 0x200d && /\p{Extended_Pictographic}/u.test(ch))) return scalar;
  }
  let i = pos;
  for (;;) {
    const bounds = clusterAt(text, i);
    if (!bounds) return scalar;
    const [start, end] = bounds;
    let edge = forward ? end : start;
    // Some ICU versions group consonants across joiners and stackers.
    for (let k = start; k < end;) {
      const cp = text.codePointAt(k);
      if (k > start && /\p{Lo}/u.test(String.fromCodePoint(cp))) {
        const prev = text.slice(previousScalar(text, k), k);
        if (/[\u200d\p{Grapheme_Extend}]/u.test(prev) && !editingVirama.test(prev)) {
          if (forward && k > i) return k;
          if (!forward && k <= i) edge = k;
        }
      }
      k += cp > 0xffff ? 2 : 1;
    }
    if (edge <= 0 || edge >= text.length || !editingVirama.test(text.slice(previousScalar(text, edge), edge))
        || !/\p{Lo}/u.test(String.fromCodePoint(text.codePointAt(edge)))) return edge;
    i = forward ? edge : edge - 1;
  }
};
const expandRange = (range, unit) => {
  const {sc, so, ec, eo} = range[R];
  if (!['word','sentence','block','document'].includes(unit) || !$.connected(sc)) return;
  const run = textRun($.root(sc), true);
  const start = runPlace(run, sc, so), end = runPlace(run, ec, eo);
  if (start < 0 || end < 0) return;
  // Adjacent blocks share a string offset. A caret at the end of one
  // block still belongs to it, not to the start of the next one.
  const a = textSegment(run, start, unit, false, so > 0);
  const b = textSegment(run, end, unit, true, eo > 0);
  if (a < 0 || a >= b) return;
  const first = runPoint(run, a, false), last = runPoint(run, b, true);
  if (first && last) setBoundary(range, first[0], first[1], last[0], last[1]);
};
const charScriptClass = ch => {
  if (!ch || /\s/.test(ch)) return 0;
  const cp = ch.codePointAt(0);
  if ((cp >= 0x1100 && cp <= 0x11ff) || (cp >= 0x3130 && cp <= 0x318f) || (cp >= 0xac00 && cp <= 0xd7af)) return 2;
  if ((cp >= 0x3040 && cp <= 0x30ff) || (cp >= 0x4e00 && cp <= 0x9fff)) return 3;
  if (/[A-Za-z0-9_]/.test(ch)) return 1;
  return 4;
};
const wordStep = (s, p, forward) => {
  if (forward) {
    while (p < s.length && charScriptClass(s[p]) === 0) p++;
    if (p < s.length) {
      const cls = charScriptClass(s[p]);
      while (p < s.length && charScriptClass(s[p]) === cls) p++;
    }
    return p;
  }
  while (p > 0 && charScriptClass(s[p - 1]) === 0) p--;
  if (p > 0) {
    const cls = charScriptClass(s[p - 1]);
    while (p > 0 && charScriptClass(s[p - 1]) === cls) p--;
  }
  return p;
};
K.wordStep = wordStep;
const runWord = (run, p, forward) => wordStep(run.text, p, forward);
// Where a step by a word from (n, o) ends, from as little of textRun(root, true,
// editing) as it takes. Nothing if that is not enough to tell.
const wordPoint = (root, n, o, forward, editing, deleting = false) => {
  let top = root;
  if ($.kind(root) === 9) {
    const all = root.documentElement;
    if (n === root || !all) return;
    top = all;
  }
  const inText = $.kind(n) === 3;
  if (inText && !runKind(n, true, editing)) return;
  for (let e = inText ? $.parent(n) : n; e !== root; e = $.parent(e)) {
    if (!e || !runOpens(e, runKind(e, true, editing))) return;
    if (e === top) break;
  }
  const beside = (n, ahead) => {
    for (; n !== top; n = $.parent(n)) { const s = ahead ? $.next(n) : $.prev(n); if (s) return s; }
    return null;
  };
  // What is known so far, with places counted from (n, o), and the nodes to look at next.
  const behind = [], list = [];
  let text = '', from = 0, to = 0, left, right;
  if (inText) {
    text = $.data(n);
    from = -o;
    to = text.length - o;
    list.push({ n, at: from, len: text.length, text: true });
    left = beside(n, false);
    right = beside(n, true);
  } else {
    const kid = $.kids(n, false)[o];
    if (kid && runKind(kid, true, editing)) { left = beside(kid, false); right = kid; }
    else { left = $.last(n) || beside(n, false); right = beside(n, true); }
  }
  // Take in the next text, atom or line break on one side. Returns its length, or -1 at the end.
  const more = ahead => {
    for (let n; (n = ahead ? right : left);) {
      // A word deletion must not flatten a whole intervening table or
      // rule into the same word as the text on either side.
      if (deleting && /^(table|hr)$/.test($.name(n))) return -1;
      const d = runKind(n, true, editing), open = runOpens(n, d);
      const next = open && (ahead ? $.first(n) : $.last(n)) || beside(n, ahead);
      if (ahead) right = next; else left = next;
      const s = d === 'text' ? $.data(n) : d === 'atom' ? '\ufffc' : d && $.name(n) === 'br' ? '\n' : null;
      if (s === null) continue;
      if (ahead) { list.push({ n, at: to, len: s.length, text: d === 'text' }); text += s; to += s.length; }
      else { from -= s.length; behind.push({ n, at: from, len: s.length, text: d === 'text' }); text = s + text; }
      return s.length;
    }
    return -1;
  };
  let p;
  // Each time twice as many, so that a word in many pieces isn't read again for each.
  for (let count = 1, last = false; ; count *= 2) {
    p = wordStep(text, -from, forward) + from;
    if (last || (forward ? p < to : p > from)) break;
    for (let i = 0; i < count && !last; i++) last = more(forward) < 0;
  }
  // Without a word on this side the place stays, and may belong to a text on the other,
  // past empty ones.
  if (p === 0) while (more(!forward) === 0);
  const near = behind.reverse().concat(list);
  if (near.some(e => e.text && e.at <= p && p <= e.at + e.len)) return runPoint({ list: near }, p, forward);
};
const directionAt = n => { for (; n; n = $.parent(n)) if ($.kind(n) === 1) return $.style(n, 'direction'); return 'ltr'; };
// Where a caret is: its left, top and height.
const caretPlace = (n, o) => {
  if ($.kind(n) === 3) { const l = $.rangeRect(n, o, o); return l.length ? l[l.length - 1] : null; }
  const kids = $.kids(n, false);
  for (let i = o; i < kids.length; i++) {
    const k = kids[i];
    const rects = $.kind(k) === 3 ? $.rangeRect(k, 0, 0) : $.rects(k);
    if (rects.length) return rects[0];
  }
  for (let i = Math.min(o, kids.length) - 1; i >= 0; i--) {
    const k = kids[i], end = $.kind(k) === 3 ? $.data(k).length : -1;
    const rects = end >= 0 ? $.rangeRect(k, end, end) : $.rects(k);
    if (rects.length) return rects[rects.length - 1];
  }
  // An editing host containing only hidden children has the same caret
  // position as an empty host.
  return $.kind(n) === 1 ? $.rects(n)[0] : null;
};
const caretIndent = n => !/[^\t\n\f\r ]/.test($.data(n)) &&
  !$.rangeRect(n, 0, $.data(n).length).some(r => r[2] > 0);
// A collapsed run has one visible space even across inline elements.
// Jump over its hidden offsets without changing preformatted whitespace.
const skipCollapsed = (run, p, step) => {
  let entry, normal;
  const collapses = i => {
    if (!/[\t\n\f\r ]/.test(run.text.charAt(i))) return false;
    if (!entry || i < entry.at || i >= entry.at + entry.len) {
      entry = run.list.find(e => e.at <= i && i < e.at + e.len);
      normal = entry?.text && /^(normal|nowrap)$/.test($.style($.parent(entry.n), 'white-space'));
    }
    return normal;
  };
  while (!run.breaks.has(p) && collapses(p - 1) && collapses(p)) p += step;
  return p;
};
const collapsing = n => /^(normal|nowrap)$/.test($.style($.parent(n), 'white-space'));
const editBoundary = (e, end) => e.side !== undefined ? [$.parent(e.n), indexOf(e.n) + e.side] : e.text ? [e.n, end ? e.len : 0] :
  [$.parent(e.n), indexOf(e.n) + (end && !($.kind(e.n) === 1 && $.name(e.n) === 'br') ? 1 : 0)];
// Cross block edges separately from stepping over a character. A
// non-editable subtree occupies one position in the editing host.
const editStep = (run, n, offset, p, forward, move) => {
  if ($.kind(n) === 3 && (forward ? offset < $.data(n).length : offset > 0) && !caretIndent(n)) return;
  for (let i = 0; i < run.list.length; i++) {
    const e = run.list[forward ? i : run.list.length - 1 - i];
    const edge = forward ? e.at : e.at + e.len;
    if (forward ? edge < p : edge > p) continue;
    if (e.side !== undefined) {
      const dest = editBoundary(e, false);
      if (cmpPoint(n, offset, dest[0], dest[1]) === (forward ? -1 : 1)) return dest;
      continue;
    }
    if (e.n === n || (e.text && caretIndent(e.n))) continue;
    // Cross a hard break in one step. Use a text endpoint on the other
    // side if present, retaining a DOM boundary for empty lines.
    if (!e.text && !e.atom && edge === p) {
      const next = run.list[forward ? i + 1 : run.list.length - 2 - i];
      if (next?.text && !caretIndent(next.n)) return editBoundary(next, !forward);
    }
    let dest = editBoundary(e, !forward);
    if (move && e.text && run.breaks.has(edge) && collapsing(e.n)) {
      // A line has no place for the caret before its first word or after
      // its last one, only for the blanks that show.
      const blank = (forward ? /^[\t\n\f\r ]+/ : /[\t\n\f\r ]+$/).exec($.data(e.n));
      if (blank && blank[0].length < e.len) dest = [e.n, forward ? blank[0].length : e.len - blank[0].length];
    } else if (forward && edge === p && !e.text && !e.atom && $.next(e.n)) {
      // Before a break the caret is still at the end of the line it ends.
      const here = caretPlace(n, offset), line = $.rects(e.n)[0];
      if (here && line && Math.abs(here[1] - line[1]) < 1) dest = [$.parent(e.n), indexOf(e.n) + 1];
    }
    if ((edge !== p || run.breaks.has(p)) && (dest[0] !== n || dest[1] !== offset)) return dest;
    if (e.atom) {
      const after = forward ? $.next(e.n) : $.prev(e.n);
      if (after && $.kind(after) === 3) return [after, forward ? 0 : $.data(after).length];
      return editBoundary(e, forward);
    }
    if (e.text) return;
  }
};
// A step over one ASCII character inside a text, where nothing beside the text
// matters. Nothing if something might.
const innerStep = (root, n, o, forward, editing) => {
  if ($.kind(n) !== 3) return;
  const s = $.data(n), over = forward ? o : o - 1, next = forward ? o + 1 : o - 2;
  // Blanks beside each other can show as one.
  if (over < 0 || next < 0 || next >= s.length || !(s.charCodeAt(over) < 128) || !(s.charCodeAt(next) < 128) || s[over] === '\r' || s[next] === '\r') return;
  const blank = i => /[\t\n\f\r ]/.test(s.charAt(i));
  if (blank(over) && (over === 0 || blank(over - 1) || blank(over + 1))) return;
  if (runHolds(root, n, editing)) return [n, forward ? o + 1 : o - 1];
};
// Keep the inline coordinate when crossing a short line or a margin.
// In vertical writing the next line is to the left or right.
const lineStep = (within, editing, c, inline, forward, root, mode, run, paragraph) => {
  const block = mode === 'horizontal-tb' ? 1 : 0;
  const size = block + 2;
  const sign = (forward ? 1 : -1) * (mode.endsWith('-rl') ? -1 : 1);
  const mid = r => r[block] + r[size] / 2;
  const hit = pos => {
    const at = block ? $.caretAt(inline, pos, root) : $.caretAt(pos, inline, root);
    if (!at || !runHolds(within, at[0], editing)) return;
    const rect = caretPlace(at[0], at[1]);
    if (rect && rect[block] <= pos && pos < rect[block] + rect[size]) return at;
    // At a soft wrap one DOM offset has two visual positions. A collapsed
    // range reports the preceding line, even for a hit on the next one.
    if ($.kind(at[0]) === 3 && at[1] < $.data(at[0]).length) {
      const next = $.rangeRect(at[0], at[1], at[1] + 1)[0];
      if (next && next[block] <= pos && pos < next[block] + next[size]) return at;
    }
  };
  if (!paragraph) {
    const direct = hit(mid(c) + sign * c[size]);
    if (direct) return direct;
    // The nearest first. More of them only if none of those has a part in the text.
    for (let most = 16;; most *= 8) {
      const near = $.linesBeyond(within, !!block, mid(c), sign, c[size] / 2, most);
      for (let i = 0; i < near.length; i += 2) {
        const n = near[i];
        if (!runHolds(within, n, editing)) continue;
        const d = runKind(n, true, editing), text = d === 'text';
        if (!text && (d === 'atom' || $.name(n) !== 'br' && !(editing && (d === 'table' || $.name(n) === 'hr')))) continue;
        return (text && hit(near[i + 1])) || [text ? n : $.parent(n), text ? 0 : indexOf(n)];
      }
      if (near.length < most * 2) return;
    }
  }
  // Restrict paragraph motion to the line beyond a hard break.
  let nearest = Infinity, target;
  for (const e of run.list) {
    if (e.atom || !paragraph(e)) continue;
    const rects = e.text ? $.rangeRect(e.n, 0, e.len) : $.rects(e.n);
    for (const r of rects) {
      const distance = (mid(r) - mid(c)) * sign;
      if (distance < c[size] / 2 || distance >= nearest || !(r[size] > 0)) continue;
      nearest = distance;
      target = [e, r];
    }
  }
  if (!target) return;
  const [e, r] = target;
  return (e.text && hit(mid(r))) || editBoundary(e, false);
};
const isSelection = s => { if (s === null || s === undefined || !s[SEL]) throw new TypeError('Illegal invocation'); return s; };
class Selection {
  constructor() { illegal(); }
  get anchorNode() { const r = selRange0(isSelection(this)); return r ? (this[SEL].back ? r.endContainer : r.startContainer) : null; }
  get anchorOffset() { const r = selRange0(isSelection(this)); return r ? (this[SEL].back ? r.endOffset : r.startOffset) : 0; }
  get focusNode() { const r = selRange0(isSelection(this)); return r ? (this[SEL].back ? r.startContainer : r.endContainer) : null; }
  get focusOffset() { const r = selRange0(isSelection(this)); return r ? (this[SEL].back ? r.startOffset : r.endOffset) : 0; }
  get isCollapsed() { const r = selRange0(isSelection(this)); return !r || r.collapsed; }
  get rangeCount() { return selRange0(isSelection(this)) ? 1 : 0; }
  get type() { const r = selRange0(isSelection(this)); return r ? (r.collapsed ? 'Caret' : 'Range') : 'None'; }
  get direction() { const r = selRange0(isSelection(this)), c = this[SEL].c; return r && (c.sc !== c.ec || c.so !== c.eo) ? this[SEL].dir : 'none'; }
  getRangeAt(i) { isSelection(this); need(1, arguments, "'getRangeAt' on 'Selection'"); const r = selRange0(this); if (toULong(i) !== 0 || !r) fail('IndexSizeError', `Failed to execute 'getRangeAt' on 'Selection': ${i} is not a valid index.`); return r; }
  addRange(r) { isSelection(this); need(1, arguments, "'addRange' on 'Selection'"); if (!r || typeof r !== 'object' || !r[R] || r[R].control !== undefined) throw new TypeError("Failed to execute 'addRange' on 'Selection': parameter 1 is not of type 'Range'."); if (!selRange0(this) && ours(r.startContainer)) selected(this, r); }
  removeRange(r) { isSelection(this); need(1, arguments, "'removeRange' on 'Selection'"); if (!r || typeof r !== 'object' || !r[R] || r[R].control !== undefined) throw new TypeError("Failed to execute 'removeRange' on 'Selection': parameter 1 is not of type 'Range'."); if (selRange0(this) !== r) fail('NotFoundError', 'The given range isn\'t in document.'); selected(this, null); }
  removeAllRanges() { K.lastSelControl = null; selected(isSelection(this), null); }
  empty() { K.lastSelControl = null; selected(isSelection(this), null); }
  getComposedRanges(options = undefined) {
    isSelection(this);
    const roots = [];
    if (options !== undefined && options !== null) {
      if (typeof options !== 'object' && typeof options !== 'function') throw new TypeError("Failed to execute 'getComposedRanges' on 'Selection': parameter 1 is not of type 'GetComposedRangesOptions'.");
      if (options.shadowRoots !== undefined) for (const r of options.shadowRoots) { if (!$.isNode(r) || $.kind(r) !== 11 || !$.hostOf(r)) throw new TypeError("Failed to execute 'getComposedRanges' on 'Selection': Failed to convert value to 'ShadowRoot'."); roots.push(r); }
    }
    if (!selRange0(this)) return [];
    const known = root => roots.some(r => { for (; r; r = $.kind(r) === 11 && $.hostOf(r) ? $.root($.hostOf(r)) : null) if (r === root) return true; return false; });
    const out = (n, o, after) => { for (;;) { const root = $.root(n), host = $.kind(root) === 11 ? $.hostOf(root) : null; if (!host || known(root)) return [n, o]; const p = $.parent(host); if (!p) return [n, o]; n = p; o = indexOf(host) + after; } };
    const c = this[SEL].c, [startContainer, startOffset] = out(c.sc, c.so, 0), [endContainer, endOffset] = out(c.ec, c.eo, 1);
    return [new G.StaticRange({ startContainer, startOffset, endContainer, endOffset })];
  }
  collapse(n, o = 0) {
    isSelection(this);
    need(1, arguments, "'collapse' on 'Selection'");
    if (n === null || n === undefined) { selected(this, null); return; }
    rangeNode(n, 'collapse');
    o = toULong(o);
    pointOk(n, o);
    if (ours(n)) {
      selected(this, newRange(n, o, n, o));
    }
  }
  setPosition(n, o = 0) { isSelection(this); need(1, arguments, "'setPosition' on 'Selection'"); this.collapse(n, o); }
  collapseToStart() { const r = selRange0(isSelection(this)); if (!r) fail('InvalidStateError', "Failed to execute 'collapseToStart' on 'Selection': there is no selection."); selected(this, newRange(r.startContainer, r.startOffset, r.startContainer, r.startOffset)); }
  collapseToEnd() { const r = selRange0(isSelection(this)); if (!r) fail('InvalidStateError', "Failed to execute 'collapseToEnd' on 'Selection': there is no selection."); selected(this, newRange(r.endContainer, r.endOffset, r.endContainer, r.endOffset)); }
  extend(n, o = 0) {
    isSelection(this);
    need(1, arguments, "'extend' on 'Selection'");
    rangeNode(n, 'extend');
    if (!ours(n)) return;
    if (!selRange0(this)) fail('InvalidStateError', "Failed to execute 'extend' on 'Selection': This Selection object doesn't have any Ranges.");
    o = toULong(o);
    pointOk(n, o);
    const [a, ao] = selAnchor(this);
    if (hostTop(a) !== hostTop(n)) { selected(this, newRange(n, o, n, o)); return; }
    selectFrom(this, a, ao, n, o);
  }
  setBaseAndExtent(a, ao, b, bo) {
    isSelection(this);
    need(4, arguments, "'setBaseAndExtent' on 'Selection'");
    rangeNode(a, 'setBaseAndExtent'); rangeNode(b, 'setBaseAndExtent');
    ao = toULong(ao); bo = toULong(bo);
    if (ao > nodeLen(a) || bo > nodeLen(b)) fail('IndexSizeError', "Failed to execute 'setBaseAndExtent' on 'Selection': the offset is larger than the node's length.");
    if (!ours(a) || !ours(b)) return;
    selectFrom(this, a, ao, b, bo);
  }
  selectAllChildren(n) { isSelection(this); need(1, arguments, "'selectAllChildren' on 'Selection'"); rangeNode(n, 'selectAllChildren'); if ($.kind(n) === 10) fail('InvalidNodeTypeError', 'The node provided is of type DocumentType.'); if (!ours(n)) return; const k = $.kids(n, false).length; selected(this, newRange(n, 0, n, isData(n) ? 0 : k)); }
  modify(alter = '', direction = '', by = '') {
    isSelection(this);
    this[MOVE_SELECTION](alter, direction, by, false);
  }
  [MOVE_SELECTION](alter, direction, by, keyboard, preview = false) {
    alter = lc(str(alter)); direction = lc(str(direction)); by = lc(str(by));
    if (!['move', 'extend'].includes(alter) || !['forward', 'backward', 'left', 'right'].includes(direction) || !['character', 'word', 'sentence', 'line', 'paragraph', 'lineboundary', 'sentenceboundary', 'paragraphboundary', 'documentboundary'].includes(by)) return;
    const now = selRange0(this);
    if (!now) return;
    const fn = this.focusNode, fo = this.focusOffset;
    const rtl = directionAt(fn) === 'rtl', forward = direction === 'forward' || direction === (rtl ? 'left' : 'right');
    const host = K.richHost(fn);
    const steps = host ? true : by === 'character' && 'reading';
    let point = by === 'word' && wordPoint(host || $.root(fn), fn, fo, forward, steps) || null, inlinePosition = null;
    const within = host || $.root(fn), sides = alter === 'move' && !now.collapsed && by === 'character';
    if (by === 'character' && !sides) point = innerStep(within, fn, fo, forward, steps) || null;
    // The text of all the document, if a step has to know it.
    let run = null, p = 0;
    const read = () => { run = textRun(within, true, steps); p = runPlace(run, fn, fo); };
    if (sides || by === 'line') { if (!runPlaced(within, fn, fo, steps)) return; }
    else if (!point) read();
    if (p < 0) return;
    if (sides) { point = forward ? [now.endContainer, now.endOffset] : [now.startContainer, now.startOffset]; }
    else if (by === 'line' || by === 'paragraph') {
      const c = caretPlace(fn, fo);
      const root = K.richHost(fn) || document.documentElement;
      if (c) {
        const mode = $.style($.kind(fn) === 3 ? $.parent(fn) : fn, 'writing-mode') || 'horizontal-tb';
        inlinePosition = this[SEL].inlinePosition ?? c[mode === 'horizontal-tb' ? 0 : 1];
        let paragraph;
        if (by === 'paragraph') {
          const e = run.list.find(e => e.n === fn);
          const edge = e ? e.at + (forward ? e.len : 0) : p;
          const cut = [...run.breaks].filter(b => forward ? b >= edge : b <= edge);
          const boundary = forward ? cut[0] : cut[cut.length - 1];
          paragraph = item => item.text && (forward ? item.at >= boundary : item.at + item.len <= boundary);
        }
        point = lineStep(within, steps, c, inlinePosition, forward, root, mode, run, paragraph);
      }
      if (!point) { if (!run) read(); p = forward ? run.text.length : 0; }
    } else if (by === 'documentboundary') p = forward ? run.text.length : 0;
    else if (by === 'character') {
      if (!point) point = editStep(run, fn, fo, p, forward, alter === 'move');
      if (!point) {
        if (forward) p = skipCollapsed(run, p, 1);
        const from = p;
        p = characterEdge(run.text, p, forward);
        if (!forward) p = skipCollapsed(run, p, -1);
        if (p === from && $.kind(fn) === 1) point = [fn, fo];
      }
    }
    else if (by === 'word') { if (!point) p = runWord(run, p, forward); }
    else if (by.startsWith('sentence')) { const m = forward ? /[.!?]\s+/.exec(run.text.slice(p)) : null; p = forward ? (m ? p + m.index + m[0].length : run.text.length) : Math.max(0, ...[...run.text.slice(0, Math.max(0, p - 1)).matchAll(/[.!?]\s+/g)].map(x => x.index + x[0].length)); }
    else { let best = forward ? run.text.length : 0; for (const b of run.breaks) if (forward ? b > p && b < best : (b === run.text.length || fo > 0 ? b < p : b <= p) && b > best) best = b; p = best; }
    if (!point) {
      // A boundary command lands on a rendered position, past any
      // indentation between block elements. Preserve preformatted text.
      if (by === 'documentboundary') {
        for (let i=0; i<run.list.length; i++) {
          const e = run.list[forward ? run.list.length-1-i : i];
          if (!e.text) break;
          const ws = $.style($.parent(e.n),'white-space');
          if (ws !== 'normal' && ws !== 'nowrap') break;
          if (forward) {
            while (p > e.at && /[\t\n\f\r ]/.test(run.text[p-1])) p--;
            if (p > e.at) break;
          } else {
            while (p < e.at+e.len && /[\t\n\f\r ]/.test(run.text[p])) p++;
            if (p < e.at+e.len) break;
          }
        }
      }
      point = runPoint(run, p, forward);
    }
    if (preview) return point;
    if (!point) return;
    if (alter === 'move') selectFrom(this, point[0], point[1], point[0], point[1]);
    else {
      const [a, ao] = selAnchor(this);
      if (keyboard && now.collapsed && (a !== point[0] || ao !== point[1])) {
        if (!fire(a, new Event('selectstart', { bubbles: true, cancelable: true }))) return;
        if (selRange0(this) !== now || !now.collapsed || now.startContainer !== a ||
            now.startOffset !== ao || !ours(point[0]) || point[1] > nodeLen(point[0])) return;
      }
      selectFrom(this, a, ao, point[0], point[1]);
    }
    this[SEL].inlinePosition = inlinePosition;
  }
  deleteFromDocument() { const r = selRange0(isSelection(this)); if (r) r.deleteContents(); }
  containsNode(n, part = false) {
    isSelection(this);
    need(1, arguments, "'containsNode' on 'Selection'");
    rangeNode(n, 'containsNode');
    const r = selRange0(this);
    if (!r || !ours(n)) return false;
    // A DOM range may enclose unassigned light children or displaced
    // slot fallback. Neither participates in the displayed selection.
    if (K.shadows) {
      for (let child = n; child; child = flatUp(child)) {
        const parent = $.parent(child);
        if (!parent || $.kind(parent) !== 1) continue;
        if ($.shadow(parent, false) && !slotOf(child)) return false;
        if (isSlot(parent) && slotted(parent).length) return false;
      }
    }
    const q = $.parent(n);
    if (!q) return n === r.commonAncestorContainer && part;
    const i = indexOf(n), p = r[R];
    if (part) return cmpPoint(q, i, p.ec, p.eo) < 0 && cmpPoint(q, i + 1, p.sc, p.so) > 0;
    return cmpPoint(p.sc, p.so, q, i) <= 0 && cmpPoint(p.ec, p.eo, q, i + 1) >= 0;
  }
  toString() {
    const a = $.focus(), r = selRange0(isSelection(this));
    if (a && a.value !== undefined && a[SELR] && (!r || r.collapsed)) return (K.rawValue ? K.rawValue(a) : a.value).slice(a[SELR].start, a[SELR].end);
    if ((!r || r.collapsed) && K.lastSelControl && $.connected(K.lastSelControl) && K.lastSelControl[SELR]) {
      const lc0 = K.lastSelControl;
      if (lc0[SELR].start < lc0[SELR].end) return (K.rawValue ? K.rawValue(lc0) : lc0.value).slice(lc0[SELR].start, lc0[SELR].end);
    }
    if (!r || r.collapsed) return '';
    // Use the same rendered text and block boundaries in every tree.
    showSelection();
    // Scope a selection enclosed by one table cell to that cell.
    // Neighbouring cells should not add rendered table separators.
    const cell = node => {
      for (let n = node; n; n = $.parent(n)) if ($.kind(n) === 1 && $.ns(n) === 0) {
        const name = $.name(n);
        if (name === 'td' || name === 'th') return n;
      }
      return null;
    };
    const start = cell(r.startContainer);
    const end = cell(r.endContainer);
    return $.selectedText(start && start === end ? start : document.documentElement);
  }
}
tag(Selection, 'Selection');
const theSelection = Object.create(Selection.prototype);
// Text operations update the shared weak range records directly. Only the
// composed record schedules a change, in its own document's realm.
hide(theSelection, SEL, { r: null, back: false, dir: 'none', shown: null,
  c: { sc: null, so: 0, ec: null, eo: 0, whole: true, moved: selectionMoved, clear: () => selected(theSelection, null) } });
