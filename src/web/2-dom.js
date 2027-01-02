// ------------------------------------------------------------- namespaces
const NS = ['http://www.w3.org/1999/xhtml', 'http://www.w3.org/2000/svg', 'http://www.w3.org/1998/Math/MathML', null, 'http://www.w3.org/1999/xlink', 'http://www.w3.org/XML/1998/namespace', 'http://www.w3.org/2000/xmlns/'];
const XMLNS = NS[6];
const nsOf = i => {
  let u = NS[i];
  if (u === undefined && i >= 7) {
    const shared = treeState.ns;
    if (shared && shared[i] !== undefined) u = NS[i] = shared[i];
  }
  return u;
};
const nsIndex = u => {
  let i = NS.indexOf(u);
  if (i < 0) {
    i = $.nsIndex(u);
    NS[i] = u;
    (treeState.ns ??= [])[i] = u;
  } else if (i >= 7) {
    (treeState.ns ??= [])[i] = u;
  }
  return i;
};
// An attribute's namespace is numbered apart: none is 0, XHTML 3.
const attrNs = u => (u === null ? 0 : u === NS[0] ? 3 : nsIndex(u));
const attrNsURI = i => (i === 0 ? null : i === 3 ? NS[0] : nsOf(i));
const nsArg = u => (u === null || u === undefined ? null : str(u) || null);
const badChar = what => fail('InvalidCharacterError', what);
const okAttrName = $.validAttrName;
const okElementName = n => (/^[A-Za-z]/.test(n) ? !/[\t\n\f\r \0\/>]/.test(n) : /^[:_\u0080-￿][A-Za-z0-9\-.:_\u0080-￿]*$/.test(n));
const okPrefix = n => n !== '' && !/[\t\n\f\r \0\/>]/.test(n);
// Validate and extract: [namespace, prefix, local name].
const extract = (ns, qn, element) => {
  ns = nsArg(ns);
  qn = str(qn);
  let prefix = null, local = qn;
  const i = qn.indexOf(':');
  if (i >= 0) { prefix = qn.slice(0, i); local = qn.slice(i + 1); if (!okPrefix(prefix)) badChar(`'${qn}' is not a valid qualified name.`); }
  if (!(element ? okElementName(local) : okAttrName(local))) badChar(`The qualified name provided ('${qn}') contains an invalid name.`);
  if ((prefix !== null && ns === null) || (prefix === 'xml' && ns !== NS[5]) || ((qn === 'xmlns' || prefix === 'xmlns') !== (ns === XMLNS))) fail('NamespaceError', `The namespace URI provided ('${ns}') is not valid for the qualified name provided ('${qn}').`);
  return [ns, prefix, local];
};
// The nodes in a same-origin frame can be edited, cloned and observed
// through the DOM methods of any other window sharing its tree.
// Keep the cross-realm brands on the existing treeState link. Additional
// direct references to parent objects would prevent frame seed reuse.
const treeState = K.treeState = embedder?.treeState || {
  sources: new Map(), // media sources by the URLs that were made for them
  // How much of the render version comes from animation samples that differ
  // only because time went by.
  clockSteps: 0, anyCustom: 0, anyShadows: false, faceReactions: false,
  ranges: [], iterators: [], editLog: null, bindings: new WeakMap(), storage: new WeakMap(), liveBrands: new WeakMap(), tokenLists: new WeakMap(), implementations: new WeakMap(), undoStacks: new WeakMap(),
};
// A borrowed operation must execute with the receiver's document, history,
// etc. Save the original implementations before page code can replace them.
// Register instances at start (after frame seed replay), never in the seed.
const applyMember = Reflect.apply;
const weakGet = Function.prototype.call.bind(WeakMap.prototype.get);
const weakSet = Function.prototype.call.bind(WeakMap.prototype.set);
// A getter here that only has to give something checks nothing but its receiver.
// What it gives is kept apart, for when the receiver is already known.
const givenBy = new Map();
const realmMembers = (proto, type, names = Object.getOwnPropertyNames(proto), fixed = null) => {
  const local = { type, ops: [], own: null, bare: undefined };
  const foreign = (slot, receiver, args) => {
    const owner = weakGet(treeState.bindings, receiver);
    if (owner && owner.type === type) return applyMember(owner.ops[slot], receiver, args);
    // Inert documents and isolated globals use the normal receiver checks.
    if (type === 'Document' || type === 'Window') return applyMember(local.ops[slot], receiver, args);
    throw new TypeError('Illegal invocation');
  };
  // Choose the short path once, when installing the descriptor. Keep the
  // original operation in its slot for borrowed calls and invalid receivers.
  const direct = (name, key, slot) => {
    if (type === 'Window' && key === 'value' && name === 'focus') {
      // focus ignores extra arguments. A bare call targets this window too.
      return { focus() {
        if (this === G || this === undefined || this === null) return K.focusWindow();
        return foreign(slot, this, []);
      } }.focus;
    }
    if (key !== 'get') return;
    const value = fixed?.[name];
    if (value) return { [name]() { return this === G ? value : foreign(slot, this, []); } }[name];
    // These values change during navigation. Read live state only for the
    // current object. A replaced document goes through its original getter.
    if (type === 'Document' && name === 'readyState')
      return { [name]() { return this === K.document ? K.readyState : foreign(slot, this, []); } }[name];
    if (type === 'Location' && name === 'href')
      return { [name]() { return this === location ? K.url : foreign(slot, this, []); } }[name];
  };
  for (const name of names) {
    if (name === 'constructor') continue;
    const d = Object.getOwnPropertyDescriptor(proto, name);
    for (const key of ['get', 'set', 'value']) {
      const op = d[key];
      if (typeof op !== 'function') continue;
      const slot = local.ops.push(op) - 1;
      const given = givenBy.get(op);
      // Nearly every call is for the object of this window. It needs no list of
      // arguments and nothing to be looked up.
      const fn = direct(name, key, slot) || (given ? { [name]() { return this === local.own ? given() : foreign(slot, this, []); } } :
        key === 'get' ? { [name]() { return this === local.own ? op.call(this) : foreign(slot, this, []); } } :
        key === 'set' ? { [name](v) { return this === local.own ? op.call(this, v) : foreign(slot, this, [v]); } } :
        { [name](...args) { return (this ?? local.bare) === local.own ? op.apply(this, args) : foreign(slot, this, args); } })[name];
      _defProp(fn, 'name', { value: op.name, configurable: true });
      _defProp(fn, 'length', { value: op.length, configurable: true });
      d[key] = fn;
    }
    _defProp(proto, name, d);
  }
  return instance => {
    local.own = instance;
    // focus() and the like are called without a receiver.
    if (type === 'Window') local.bare = instance;
    weakSet(treeState.bindings, instance, local);
  };
};
const PREFIX = $.symbol('prefix');

// -------------------------------------------------------------- documents
// A document other than the page's own notes what it is; a detached tree of
// such a document notes which at its root.
const DOC = $.symbol('document'), OWNER = $.symbol('owner document'), THOST = $.symbol('template'), REALM_WIN = $.symbol('realm window');
const peerRealm = t => K.realms && t && t[REALM_WIN] && t[REALM_WIN] !== G ? t[REALM_WIN] : null;
const HOME_DOC = $.symbol('node realm document');
const docOf = n => {
  // K.document is what G.document returns, without the two calls of its getter.
  if ($.kind(n) === 2) { const o = n[AOWNER]; if (o) return docOf(o); return n[OWNER] || K.document; }
  if (!K.docs && !K.realms) return K.document;
  let inert = false;
  for (;;) {
    const r = $.root(n);
    const kind = $.kind(r);
    // Follow the template itself so adoption also updates the document
    // of existing descendants, including nested templates and shadow trees.
    if (kind === 11 && r[THOST] && !r[OWNER]) { inert = true; n = r[THOST]; continue; }
    const host = kind === 11 && $.hostOf(r);
    if (host) { n = host; continue; }
    const doc = kind === 9 ? r : r[OWNER] || (K.realms && r[HOME_DOC]) || K.document;
    return inert ? K.templateOwner(doc) : doc;
  }
};
// Does a node's document match classes and IDs in any case? Selector methods
// ask this on every call, and the getter of compatMode costs more than a match.
const quirky = n => {
  const d = docOf(n);
  if (d !== K.document) return d.compatMode === 'BackCompat';
  const i = d[DOC];
  return i ? !!i.quirks : $.quirks();
};
const isXML = d => (d[DOC] ? !!d[DOC].xml : d === K.document ? !!K.mainXML : /^(text\/xml|application\/xml|[^;]*\+xml)$/i.test(d.contentType || ''));
const XML_OWNER = 32768; // NS_XML_DOC, independent of :tool-form-active.
const markXML = (n, d) => {
  const state = $.state(n), next = isXML(d) ? state | XML_OWNER : state & ~XML_OWNER;
  if (state !== next) $.setState(n,next);
};
const own2 = (n, d) => {
  if (d !== K.document) hide(n, OWNER, d);
  if (K.xmlDocs && isXML(d)) $.setState(n, $.state(n) | XML_OWNER);
  return n;
};
const newDocument = (proto, info) => {
  K.docs = true;
  const d = $.create(9);
  if (info.xml) { K.xmlDocs = true; $.setState(d,XML_OWNER); }
  Object.setPrototypeOf(d, proto);
  hide(d, DOC, info);
  if (K.located) K.located(d);
  return d;
};
// Does an element go by HTML's rules for names?
const htmlNames = n => $.ns(n) === 0 && !(K.xmlDocs && isXML(docOf(n)));
const textIn = (d, s) => { const t = $.create(3); if (s !== '') $.setData(t, s); return d === K.document ? t : own2(t, d); };
const fragmentIn = d => own2($.create(11), d);

// ------------------------------------------------------------------ nodes
const rawInsert = (parent, node, before) => $.insert(parent, node, before);
const toFragment = (parent, items) => {
  const d = docOf(parent);
  const list = items.map(x => ($.isNode(x) ? x : textIn(d, str(x))));
  if (list.length === 1) return list[0];
  const f = fragmentIn(d);
  for (const n of list) insertNode(f, n, null);
  return f;
};
const hierarchy = why => fail('HierarchyRequestError', "Failed to execute 'insertBefore' on 'Node': " + (why || 'This node type does not support this method.'));
const hostIncludes = (a, b) => { for (;;) { if ($.contains(a, b)) return true; const r = $.root(b), h = $.kind(r) === 11 ? $.hostOf(r) || r[THOST] : null; if (!h) return false; b = h; } };
const typeAfter = n => { for (n = n && $.next(n); n; n = $.next(n)) if ($.kind(n) === 10) return true; return false; };
const elementBefore = n => { for (n = n && $.prev(n); n; n = $.prev(n)) if ($.kind(n) === 1) return true; return false; };
const mayInsertIntoDocument = (parent, node, child, replacing, nk) => {
  let hasEl = false;
  if (replacing !== 'all') {
    const pels = $.kids(parent, true);
    for (let i = 0; i < pels.length; i++) {
      if (!replacing || pels[i] !== child) { hasEl = true; break; }
    }
  }
  if (nk === 11) {
    const kids = $.kids(node, false);
    let n = 0;
    for (let i = 0; i < kids.length; i++) {
      const k = $.kind(kids[i]);
      if (k === 1) { if (++n > 1) hierarchy('Only one element on document allowed.'); }
      else if (k === 3 || k === 4) hierarchy('Only one element on document allowed.');
    }
    if (replacing === 'all') {
      let seenEl = false, dt = 0;
      for (let i = 0; i < kids.length; i++) {
        const k = $.kind(kids[i]);
        if (k === 1) seenEl = true;
        else if (k === 10) { if (++dt > 1 || seenEl) hierarchy('Only one doctype on document allowed.'); }
      }
    }
    if (n === 1) {
      if (hasEl || (!replacing && child && $.kind(child) === 10) || (replacing !== 'all' && typeAfter(child))) hierarchy('Only one element on document allowed.');
    }
  } else if (nk === 1) {
    if (hasEl || (!replacing && child && $.kind(child) === 10) || (replacing !== 'all' && typeAfter(child))) hierarchy('Only one element on document allowed.');
  } else if (nk === 10) {
    if (replacing !== 'all') {
      let hasDt = false;
      const pkids = $.kids(parent, false);
      for (let i = 0; i < pkids.length; i++) {
        const c = pkids[i];
        if ($.kind(c) === 10 && !(replacing && c === child)) { hasDt = true; break; }
      }
      if (hasDt || elementBefore(child) || (!child && hasEl)) hierarchy('Only one doctype on document allowed.');
    }
  }
};
// May node go into parent before child (or, replacing, instead of it)?
const mayInsert = (parent, node, child, replacing) => {
  const pk = $.kind(parent), nk = $.kind(node);
  if (pk !== 1 && pk !== 9 && pk !== 11) hierarchy();
  if ((nk === 1 || nk === 11) && hostIncludes(node, parent)) hierarchy('The new child element contains the parent.');
  if (child && $.parent(child) !== parent) fail('NotFoundError', "Failed to execute 'insertBefore' on 'Node': The node before which the new node is to be inserted is not a child of this node.");
  if (nk === 9 || nk === 2 || (nk === 10 && pk !== 9) || ((nk === 3 || nk === 4) && pk === 9)) hierarchy(`Nodes of type '${node.nodeName}' may not be inserted inside nodes of type '${parent.nodeName}'.`);
  if (pk === 9) mayInsertIntoDocument(parent, node, child, replacing, nk);
};
// Only active during an editing transaction. A removed subtree can
// still be changed by the command before it rejoins the document.
const inEdit = node => $.contains(treeState.editLog.host, node) ||
  (treeState.editLog.removed.size && treeState.editLog.removed.has($.root(node)));
// Insert with DOM semantics: adoption, fragments, records and insertion steps.
const plainTree = () => !treeState.editLog && !K.shadows && !K.scoped && !ranges.length && !iterators.length && !customs.size;
// With other documents around, are both of this window's own, and has nothing
// come from another one that could have brought shadow trees or custom elements?
const bothHere = (a, b) => !K.docs && !K.realms || !treeState.adopted && docOf(a) === document && docOf(b) === document;
// Can an observer hear of children that come to this node?
const childrenWatched = node => observers.length > 0 && (watches.flags & 4) !== 0 && $.watched(node);
// The native way looks at the nodes, and refuses when anything else has to
// know: can_append in ks_web.goose.
const simpleAppend = (parent, node) => {
  const watched = childrenWatched(parent);
  // A fragment has a record of its own, before it is empty.
  if ($.kind(node) === 11 && (watched || childrenWatched(node))) return false;
  const prev = watched ? $.last(parent) : null;
  if (!$.tryAppend(parent, node)) return false;
  if (watched) record('childList', parent, { added: [node], prev });
  return true;
};
const SIMPLE_INSERT_SKIP_PARENT = new Set(['video', 'audio', 'picture', 'select', 'optgroup', 'option', 'script', 'style']);
const SIMPLE_INSERT_SKIP_NODE = new Set([
  'audio', 'video', 'select', 'optgroup', 'option', 'selectedcontent',
  'script', 'style', 'link', 'meta', 'img', 'image', 'feImage',
  'iframe', 'frame', 'object', 'embed',
  'input', 'details', 'form',
  'geolocation', 'usermedia', 'install',
  'animate', 'animateMotion', 'animateTransform', 'set',
]);
const simpleInsert = (parent, node, before) => {
  if (before === node || !plainTree() || treeState.anyCustom || treeState.anyShadows || !bothHere(parent, node)) return false;
  if ($.kind(parent) !== 1 || $.parent(before) !== parent || $.parent(node) !== null) return false;
  const nk = $.kind(node);
  if (nk !== 1 && nk !== 3 && nk !== 8) return false;
  const pr = $.root(parent), prk = $.kind(pr);
  if (prk === 11 || pr === node) return false;
  const pn = $.name(parent);
  if (pn !== 'div' && pn !== 'span' && SIMPLE_INSERT_SKIP_PARENT.has(pn)) return false;
  const conn = prk === 9;
  if (nk === 1) {
    if ($.first(node) || $.ns(node) !== 0) return false;
    const cn = $.name(node);
    if (cn !== 'div' && cn !== 'span' && SIMPLE_INSERT_SKIP_NODE.has(cn)) return false;
    if (conn && (K.attrGuard || $.attr(node, 'autofocus') !== null)) return false;
  }
  const watched = childrenWatched(parent);
  const prev = watched ? $.prev(before) : null;
  rawInsert(parent, node, before);
  if (watched) record('childList', parent, { added: [node], prev, next: before });
  return true;
};
const hasElementChild = n => { for (let c = $.first(n); c; c = $.next(c)) if ($.kind(c) === 1) return true; return false; };
const OPTION_PLACES = new Set(['select', 'optgroup', 'option']);
// Options can also come and go in a wrapper that is inside a select.
const holdsOptions = (parent, c) => OPTION_PLACES.has($.name(c)) || ($.kind(c) === 1 && hasElementChild(c) && !!$.closest(parent, 'select') && $.query(c, 'option', true).length > 0);
const hasSourceElement = list => {
  for (let i = 0; i < list.length; i++) if ($.kind(list[i]) === 1 && $.name(list[i]) === 'source') return true;
  return false;
};
const anyHoldsOptions = (parent, list) => {
  for (let i = 0; i < list.length; i++) if (holdsOptions(parent, list[i])) return true;
  return false;
};
const anyFormLegend = list => {
  for (let i = 0; i < list.length; i++) if (isFormLegend(list[i])) return true;
  return false;
};
const detachedFormRadios = list => {
  let radios = null;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if ($.kind(c) !== 1) continue;
    if (($.state(c) & 1) && isRadio(c)) (radios ||= []).push(c);
    if ($.first(c)) {
      const sub = $.query(c, 'input:checked', true);
      for (let j = 0; j < sub.length; j++) {
        const r = sub[j];
        if (($.state(r) & 1) && isRadio(r)) (radios ||= []).push(r);
      }
    }
  }
  if (radios) oneOfEach(radios);
};
const insertNode = (parent, node, before) => {
  if (before === null ? simpleAppend(parent, node) : simpleInsert(parent, node, before)) return node;
  mayInsert(parent, node, before, false);
  if (before === node) before = $.next(node);
  return insertInto(parent, node, before, false);
};
let keepRegistries = false; // while the parser moves what it made for a shadow root
const insertInto = (parent, node, before, quiet, moving) => {
  const mv = !!moving;
  const frag = $.kind(node) === 11;
  const list = frag ? $.kids(node, false) : [node];
  if (!list.length) return node;
  // A node arriving from another realm can bring its own shadow trees
  // even when nothing in this realm has called attachShadow yet.
  const from = K.docs || K.realms ? docOf(node) : null;
  const batch = watchCustom() ? [] : null;
  if (frag) {
    if ((ranges.length || iterators.length) && rangesReach(node)) for (let i = 0; i < list.length; i++) rangesRemove(list[i], node, false, 0); // each is the first when it goes
    if (observers.length) record('childList', node, { removed: list });
    if (batch && $.connected(node)) for (let i = 0; i < list.length; i++) disconnectCustom(list[i], batch, false);
  } else if ($.parent(node)) { if ($.name(node) === 'option') keepChoice(node); removeNode(node, false, batch, mv); }
  if (ranges.length && before) rangesInsert(parent, indexOf(before), list.length);
  const prev = observers.length && !quiet ? (before ? $.prev(before) : $.last(parent)) : null;
  if (treeState.editLog) {
    const inside = inEdit(parent);
    for (let i = 0; i < list.length; i++) {
      const child = list[i];
      if (inside || treeState.editLog.removed.has(child)) {
        treeState.editLog.changes.push({ target: parent, child, add: true, next: before });
      }
    }
  }
  for (let i = 0; i < list.length; i++) rawInsert(parent, list[i], before);
  if (observers.length && !quiet) record('childList', parent, { added: list, prev, next: before });
  if (K.shadows) slotsAfterInsert(parent, list);
  if (from && from !== docOf(parent)) {
    treeState.adopted = true;
    const to = docOf(parent);
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      clearForeignSheets(c, to);
      if (!keepRegistries) adoptRegistries(c, to);
      K.imagesAdopted(c);
      if (batch) {
        const els = customTree(c);
        for (let j = 0; j < els.length; j++) ceQueue(batch, els[j], 'adoptedCallback', [from, to]);
      }
    }
  }
  const name = $.kind(parent) === 1 ? $.name(parent) : '';
  if (name === 'video' || name === 'audio') {
    K.syncTextTracks(parent);
    if (hasSourceElement(list)) K.mediaSource(parent);
  }
  if (name === 'picture') {
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      if ($.kind(c) !== 1) continue;
      const cn = $.name(c);
      if (cn === 'img') K.image(c, true);
      else if (cn === 'source') for (let s = $.next(c); s; s = $.next(s)) if ($.kind(s) === 1 && $.name(s) === 'img') K.image(s, true);
    }
  }
  if (OPTION_PLACES.has(name) || anyHoldsOptions(parent, list)) K.optionsChanged(parent, list);
  if (name === 'script' && $.connected(parent)) { K.scriptFilled(parent); K.script(parent); }
  else if (name === 'style' && $.connected(parent)) K.style(parent);
  if (K.attrGuard && $.connected(parent) && docOf(parent) === document) K.hideNonces(list);
  if ($.connected(parent)) inserted(list, batch, mv);
  else if (name && $.closest(parent, 'form')) detachedFormRadios(list);
  if (batch && !$.connected(parent)) {
    if (treeState.faceReactions) {
      for (let i = 0; i < list.length; i++) {
        const els = customTree(list[i]);
        for (let j = 0; j < els.length; j++) ceFormState(batch, els[j]);
      }
      if (anyFormLegend(list)) ceFieldset(batch, parent);
    }
    ceFlush(batch);
  }
  return node;
};
const removeNode = (node, quiet, batch, moving) => {
  const mv = !!moving;
  const parent = $.parent(node);
  if (!parent) return;
  const was = K.docs || K.realms ? docOf(node) : null;
  const nk = $.kind(node), pk = $.kind(parent), pn = pk === 1 ? $.name(parent) : '';
  const wasConnected = nk === 1 && $.connected(node);
  const prev = observers.length ? $.prev(node) : null, next = observers.length ? $.next(node) : null;
  const nextPic = pn === 'picture' && nk === 1 && $.name(node) === 'source' ? $.next(node) : null;
  const act = wasConnected ? $.focus() : null;
  if (act && encloses(node, act)) $.focus(null);
  if (wasConnected) K.keepTabPlace(node, mv);
  if (K.pointing && !mv) K.pointedRemoved(node);
  if (ranges.length || iterators.length) rangesRemove(node, parent, mv);
  const slot = K.shadows ? slotOf(node) : null;
  if (treeState.editLog && inEdit(parent)) {
    treeState.editLog.changes.push({ target: parent, child: node, add: false, next: $.next(node) });
    treeState.editLog.removed.add(node);
  }
  $.remove(node, moving);
  if (nk === 1 && $.name(node) === 'track' && parent instanceof HTMLMediaElement) K.syncTextTracks(parent);
  if (pn === 'picture') {
    if (nk === 1 && $.name(node) === 'img') K.image(node, true);
    else if (nextPic) for (let s = nextPic; s; s = $.next(s)) if ($.kind(s) === 1 && $.name(s) === 'img') K.image(s, true);
  }
  if (OPTION_PLACES.has(pn) || holdsOptions(parent, node)) K.optionsChanged(parent, null);
  if (pn === 'textarea' && $.ns(parent) === 0) K.textareaChildrenChanged(parent);
  if (pn === 'style' && !quiet) styleChanged(parent);
  if (was && K.xmlDocs) markXML(node,was);
  if (was && (was !== G.document || node[OWNER] || (K.realms && !(node instanceof Node)))) hide(node, OWNER, was);
  if (wasConnected) {
    K.mediaRemoved();
    // When a different window performs the removal, the old document
    // still owns the browsing contexts of the removed subtree.
    const movingRoot = mv ? node : null;
    if (was && was !== document) was[FRAMES_GONE]?.(movingRoot, node);
    else K.framesGone(movingRoot, node);
    if (!mv) (was && was !== document ? K.keeperOf(was) ?? K : K).topGone();
  }
  if (observers.length) {
    if (!quiet) record('childList', parent, { removed: [node], prev, next });
    watchRemoved(node, parent);
  }
  if (K.shadows) slotsAfterRemove(parent, node, slot);
  if ((wasConnected && watchCustom()) || (treeState.faceReactions && nk === 1)) {
    const reactions = batch || [];
    if (wasConnected) disconnectCustom(node, reactions, mv);
    else if (!mv) {
      const els = customTree(node);
      for (let i = 0; i < els.length; i++) ceFormState(reactions, els[i]);
    }
    if (treeState.faceReactions) {
      if (!mv && isFormLegend(node)) ceFieldset(reactions, parent);
      ceRetargetSubtree(reactions, $.root(parent), node);
    }
    if (!batch) ceFlush(reactions);
  }
};
const inclusive = node => ($.kind(node) === 1 ? [node, ...$.query(node, '*', true)] : []);
const guarded = f => { try { f(); } catch (e) { report(e); } };
// Post-connection steps for an element subtree.
const inserted = (list,batch,moving) => {
  let last = null, radios = null, opened = null;
  const contents = $.contents(), since = choices.made;
  for (const node of list) {
    if ($.kind(node) !== 1) continue;
    const all = batch || K.shadows || contents ? customTree(node) :
        hasElementChild(node) ? [node, ...$.query(node, 'script,style,link,img,image,video,audio,animate,animateMotion,animateTransform,set,iframe,frame,object,embed,meta,geolocation,usermedia,install,[autofocus],form[toolname],input:checked,input[value],details[open][name]', true)] : [node];
    for (const el of all) {
      const n = $.name(el);
      if ($.attr(el,'autofocus')!==null) K.offerAutofocus(el);
      // Scripts run and frames load once the rest is in place.
      if (n === 'script' || n === 'iframe' || n === 'frame' || n === 'object' || (n === 'embed' && K.isEmbedFrame(el)) || contents && (n === 'option' || n === 'selectedcontent')) (last ||= []).push(el);
      else if (n === 'input' && $.state(el) & 1 && isRadio(el)) (radios ||= []).push(el);
      else if (n === 'details' && $.attr(el, 'open') !== null && $.attr(el, 'name')) (opened ||= []).push(el);
      else nowIn(el, n);
      if (batch) {
        if (el[UP]) {
          ceQueue(batch, el, moving && el[UP].connectedMoveCallback ? 'connectedMoveCallback' : 'connectedCallback');
          if (treeState.faceReactions) ceFormState(batch, el);
        } else if (el[UP] === undefined && mayBeCustom(el)) ceQueue(batch, el, null);
      }
    }
  }
  if (radios) oneOfEach(radios);
  if (opened) oneOpen(opened);
  if (batch && treeState.faceReactions) for (const node of list) {
    const parent = $.parent(node);
    if (!parent) continue;
    if (isFormLegend(node)) ceFieldset(batch, parent);
    ceRetargetSubtree(batch, $.root(parent), node);
  }
  if (last) for (const el of last) if ($.connected(el)) {
    if ($.name(el) === 'script') K.script(el);
    else if ($.name(el) === 'option' || $.name(el) === 'selectedcontent') K.choiceInserted(el, moving, since, list);
    // A live iframe retained by moveBefore already has its document.
    else if (!moving || $.name(el) !== 'iframe' || !K.frameKey(el)) K.frameChanged(el);
  }
  if (batch) ceFlush(batch);
};
const nowIn = (el, n) => {
    if ((n === 'animate' || n === 'animateMotion' || n === 'animateTransform' || n === 'set') && $.ns(el) === 1) svgMount(el);
    else if (isPermissionTag(n)) K.permissionAttached(el);
    else if (n === 'link') K.link(el);
    else if (n === 'meta') K.meta(el);
    else if (n === 'img' || (n === 'embed' && !K.isEmbedFrame(el)) || ((n === 'image' || n === 'feImage') && $.ns(el) === 1) || (n === 'input' && lc($.attr(el, 'type') || '') === 'image')) K.image(el);
    else if (n === 'audio' || n === 'video') { K.media(el); if (n === 'video' && $.attr(el, 'poster')) K.image(el); }
    else if (n === 'style') K.style(el);
    else if (n === 'form' && $.attr(el, 'toolname') !== null) K.formToolTouched?.();
    else if (n === 'input') K.checkParsed(el);
};
const customName = el => { const n = $.name(el); return n.includes('-') ? n : $.isName(el) || n; };
// The text of a style element became shorter or another one.
const styleChanged = n => { if ($.kind(n) === 1 && $.name(n) === 'style' && $.connected(n)) K.style(n); };
// Take all children out when nothing but the document itself has to know: what
// removeNode() looks at for each of them is the same for all.
const KIDS_MATTER = new Set(['audio', 'optgroup', 'option', 'picture', 'select', 'style', 'textarea', 'video']);
const removePlain = (parent, list) => {
  if (K.docs || K.realms || K.shadows || ranges.length || iterators.length || treeState.editLog || treeState.faceReactions || watchCustom()) return false;
  if ($.kind(parent) !== 1 || KIDS_MATTER.has($.name(parent)) || $.closest(parent, 'select')) return false;
  const connected = $.connected(parent), act = connected ? $.focus() : null;
  if (act && $.contains(parent, act)) return false;
  for (let i = 0; i < list.length; i++) {
    const c = list[i], shown = connected && $.kind(c) === 1;
    if (shown) K.keepTabPlace(c, false);
    if (K.pointing) K.pointedRemoved(c);
    $.remove(c);
    if (shown) { K.mediaRemoved(); K.framesGone(null, c); K.topGone(); }
    if (observers.length) watchRemoved(c, parent);
  }
  return true;
};
const replaceAll = (parent, node) => {
  if (!$.first(parent)) {
    if (node && !simpleAppend(parent, node)) insertInto(parent, node, null, false);
    return;
  }
  const old = $.kids(parent, false);
  const added = node ? ($.kind(node) === 11 ? $.kids(node, false) : [node]) : [];
  if (!removePlain(parent, old)) for (const c of old) removeNode(c, true);
  if (node) { if (childrenWatched(node) || !$.tryAppend(parent, node)) insertInto(parent, node, null, true); }
  else styleChanged(parent);
  if (observers.length) record('childList', parent, { added, removed: old });
};
const replaceNode = (parent, node, child) => {
  mayInsert(parent, node, child, true);
  let next = $.next(child);
  if (next === node) next = $.next(node);
  if ($.kind(node) !== 11) removeNode(node);
  const prev = $.prev(child), gone = $.parent(child) === parent ? [child] : [];
  const added = $.kind(node) === 11 ? $.kids(node, false) : [node];
  if (gone.length) removeNode(child, true);
  insertInto(parent, node, next, true);
  if (observers.length) record('childList', parent, { added, removed: gone, prev, next });
  return child;
};
const isNode = (n, m, i) => { if (!$.isNode(n)) throw new TypeError(`Failed to execute '${m}' on 'Node': parameter ${i || 1} is not of type 'Node'.`); return n; };
const isNodeOrNull = (n, m, i) => (n === null || n === undefined ? null : isNode(n, m, i));
// Check the receiver before nullable arguments, list caches or conversions
// can return early without consulting the underlying node.
const checkNodeReceiver = n => { if (!$.isNode(n)) throw new TypeError('Illegal invocation'); };

// Disconnected trees are in the order they were first compared in.
let treeSeq = 0;
const TREE = $.symbol('tree');
const apart = (a, b) => { const t = n => { const r = $.kind(n) === 2 ? n : $.root(n); return r[TREE] || hide(r, TREE, ++treeSeq); }; return t(a) < t(b) ? 37 : 35; };
class Node extends EventTarget {
  get [HOME_DOC]() { return G.document; }
  constructor() { illegal(); }
  get nodeType() { return $.kind(this); }
  get nodeName() { const k = $.kind(this); return k === 1 ? this.tagName : k === 2 ? this.name : k === 4 ? '#cdata-section' : $.name(this); }
  get baseURI() {
    const d = docOf(this);
    if (d === G.document) return K.baseURL();
    const own = d.URL;
    const b = $.query(d, '*|base[href]', true).find(e => $.ns(e) === 0);
    if (b) try { return new URL($.attr(b, 'href'), own).href; } catch {}
    return own;
  }
  get isConnected() { return $.connected(this); }
  get ownerDocument() { return $.kind(this) === 9 ? null : docOf(this); }
  getRootNode(opts) {
    if (opts === undefined || opts === null) return $.root(this);
    checkNodeReceiver(this);
    // Converting the dictionary can move this node before the root lookup.
    const composed = dictionary(opts, "'getRootNode' on 'Node'").composed;
    let r = $.root(this);
    if (composed) while ($.kind(r) === 11 && $.hostOf(r)) r = $.root($.hostOf(r));
    return r;
  }
  get parentNode() { return $.parent(this); }
  get parentElement() { const p = $.parent(this); return p && $.kind(p) === 1 ? p : null; }
  hasChildNodes() { return $.first(this) !== null; }
  get childNodes() {
    checkNodeReceiver(this);
    const c = this[CACHE];
    return (c && c.childNodes) || cached(this, 'childNodes', () => liveNodes(() => $.kids(this, false), this));
  }
  get firstChild() { return $.first(this); }
  get lastChild() { return $.last(this); }
  get previousSibling() { return $.prev(this); }
  get nextSibling() { return $.next(this); }
  get nodeValue() { const k = $.kind(this); return k === 2 ? this.value : k === 1 || k === 9 || k === 10 || k === 11 ? null : $.data(this); }
  set nodeValue(v) { const k = $.kind(this); v = v === null ? '' : str(v); if (k === 2) this.value = v; else if (k === 3 || k === 4 || k === 7 || k === 8) replaceData(this, 0, $.data(this).length, v); }
  get textContent() { const k = $.kind(this); return k === 9 || k === 10 ? null : k === 1 || k === 11 ? $.text(this) : this.nodeValue; }
  set textContent(v) {
    const k = $.kind(this);
    v = v === null || v === undefined ? '' : str(v);
    if (k === 1 && !childrenWatched(this) && $.name(this) !== 'style' && $.name(this) !== 'script' && $.tryInitialText(this, v)) return;
    if (k === 1 || k === 11) replaceAll(this, v === '' ? null : textIn(docOf(this), v));
    else this.nodeValue = v;
  }
  normalize() {
    let c = $.first(this);
    while (c) {
      const next = $.next(c);
      if ($.kind(c) === 3) {
        if ($.data(c) === '') { removeNode(c); c = next; continue; }
        let more = '', n = next;
        while (n && $.kind(n) === 3) { more += $.data(n); n = $.next(n); }
        if (n !== next) {
          let len = $.data(c).length;
          if (more !== '') replaceData(c, len, 0, more);
          for (let m = $.next(c); m && $.kind(m) === 3; m = $.next(m)) { rangesMerge(m, c, len); len += $.data(m).length; }
          for (let m = $.next(c); m && $.kind(m) === 3; m = $.next(c)) removeNode(m);
        }
        c = n;
        continue;
      }
      if ($.first(c)) c.normalize();
      c = next;
    }
  }
  cloneNode(deep = false) {
    if (isRoot(this)) fail('NotSupportedError', "Failed to execute 'cloneNode' on 'Node': ShadowRoot nodes are not clonable.");
    return cloneNode(this, !!deep, docOf(this));
  }
  isEqualNode(o) {
    checkNodeReceiver(this);
    if (o === undefined) needCount(1, $.argumentCount(), "'isEqualNode' on 'Node'");
    return isNodeOrNull(o, 'isEqualNode') !== null && equalNodes(this, o);
  }
  isSameNode(o) {
    checkNodeReceiver(this);
    if (o === undefined) needCount(1, $.argumentCount(), "'isSameNode' on 'Node'");
    return this === isNodeOrNull(o, 'isSameNode');
  }
  compareDocumentPosition(o) {
    if (o === undefined) needCount(1, $.argumentCount(), "'compareDocumentPosition' on 'Node'");
    isNode(o, 'compareDocumentPosition');
    if (this === o) return 0;
    let a = this, b = o;
    const aa = $.kind(a) === 2, ba = $.kind(b) === 2;
    if (aa) a = this[AOWNER];
    if (ba) b = o[AOWNER];
    if (aa && ba && a && a === b) { for (const x of a.attributes) { if (x === o) return 34; if (x === this) return 36; } }
    if (!a || !b) return apart(this, o);
    if (a === b) return aa ? 10 : 20;
    const r = $.order(a, b);
    if (r === 2) return apart(a, b);
    // Only the earlier node can contain the later one.
    if (r < 0) {
      if (!aa && $.contains(a, b)) return 20;
      return 4;
    }
    if (!ba && $.contains(b, a)) return 10;
    return 2;
  }
  contains(o) {
    checkNodeReceiver(this);
    if (o === undefined) needCount(1, $.argumentCount(), "'contains' on 'Node'");
    return isNodeOrNull(o, 'contains') !== null && $.contains(this, o);
  }
  lookupPrefix(ns) {
    checkNodeReceiver(this);
    need(1, arguments, "'lookupPrefix' on 'Node'");
    ns = nsArg(ns);
    if (ns === null) return null;
    for (let e = elementFor(this); e; e = e.parentElement) {
      if (e.namespaceURI === ns && e.prefix !== null) return e.prefix;
      for (const a of attrsOf(e)) if (a.ns === XMLNS && a.name !== 'xmlns' && a.value === ns) return a.local;
    }
    return null;
  }
  lookupNamespaceURI(p) { need(1, arguments, "'lookupNamespaceURI' on 'Node'"); return locateNS(this, p === null || p === undefined || p === '' ? null : str(p)); }
  isDefaultNamespace(ns) { need(1, arguments, "'isDefaultNamespace' on 'Node'"); return locateNS(this, null) === nsArg(ns); }
  insertBefore(n, ref) { if (ref === undefined) needCount(2, $.argumentCount(), "'insertBefore' on 'Node'"); return insertNode(this, isNode(n, 'insertBefore'), isNodeOrNull(ref, 'insertBefore', 2)); }
  appendChild(n) { if (n === undefined) needCount(1, $.argumentCount(), "'appendChild' on 'Node'"); return insertNode(this, isNode(n, 'appendChild'), null); }
  replaceChild(n, old) { if (old === undefined) needCount(2, $.argumentCount(), "'replaceChild' on 'Node'"); return replaceNode(this, isNode(n, 'replaceChild'), isNode(old, 'replaceChild', 2)); }
  removeChild(n) {
    checkNodeReceiver(this);
    if (n === undefined) needCount(1, $.argumentCount(), "'removeChild' on 'Node'");
    if ($.parent(isNode(n, 'removeChild')) !== this) fail('NotFoundError', "Failed to execute 'removeChild' on 'Node': The node to be removed is not a child of this node.");
    removeNode(n);
    return n;
  }
}
_defProp(Node.prototype.getRootNode, 'length', { value: 0 });
tag(Node, 'Node');
for (const [k, v] of Object.entries({ ELEMENT_NODE: 1, ATTRIBUTE_NODE: 2, TEXT_NODE: 3, CDATA_SECTION_NODE: 4, ENTITY_REFERENCE_NODE: 5, ENTITY_NODE: 6, PROCESSING_INSTRUCTION_NODE: 7, COMMENT_NODE: 8, DOCUMENT_NODE: 9, DOCUMENT_TYPE_NODE: 10, DOCUMENT_FRAGMENT_NODE: 11, NOTATION_NODE: 12, DOCUMENT_POSITION_DISCONNECTED: 1, DOCUMENT_POSITION_PRECEDING: 2, DOCUMENT_POSITION_FOLLOWING: 4, DOCUMENT_POSITION_CONTAINS: 8, DOCUMENT_POSITION_CONTAINED_BY: 16, DOCUMENT_POSITION_IMPLEMENTATION_SPECIFIC: 32 })) for (const o of [Node, Node.prototype]) Object.defineProperty(o, k, { value: v, enumerable: true });
const isRoot = n => $.kind(n) === 11 && $.hostOf(n) !== null;
// The element whose namespaces a node sees.
const elementFor = n => { const k = $.kind(n); return k === 1 ? n : k === 9 ? n.documentElement : k === 2 ? n[AOWNER] : k === 10 || k === 11 ? null : n.parentElement; };
const locateNS = (n, p) => {
  for (let e = elementFor(n); e; e = e.parentElement) {
    if (p === 'xml') return NS[5];
    if (p === 'xmlns') return XMLNS;
    const ns = e.namespaceURI;
    if (ns !== null && e.prefix === p) return ns;
    for (const a of attrsOf(e)) if (a.ns === XMLNS && (p === null ? a.name === 'xmlns' : a.name !== 'xmlns' && a.local === p)) return a.value || null;
  }
  return null;
};
// A clone for document d.
// Which registry the copy of a node gets in document `d`: a page's own one
// stays, the window's one is the one of the new window. `other` is for what
// has none.
const cloneRegistry = (source, copy, d, other) => {
  const none = $.noRegistry(source);
  if (none === 2) return;
  const was = registryFor(source), now = !was ? other : was[CE_DATA].global ? globalRegistry(d) : was;
  if (now !== globalRegistry(d) || none || copy[CE_REG]) setRegistry(copy, now);
};
const cloneNode = (n, deep, d, other = null) => {
  if ($.kind(n) === 2) return newAttr(n.name, n.localName, attrNs(n.namespaceURI), n.value, d);
  if ($.kind(n) === 9) {
    const c = newDocument(Object.getPrototypeOf(n), n[DOC] || { xml: false, type: 'text/html', url: K.url });
    if (deep) for (const k of $.kids(n, false)) rawInsert(c, cloneNode(k, true, c), null);
    return c;
  }
  const c = own2($.clone(n, deep),d);
  const mixed = mixedRegistries() || !!d[CE_REG];
  if (treeState.prefixes || treeState.cloneShadows || treeState.nonces || mixed) copyNodeState(n, c, deep, d, mixed, other);
  if (customs.size && d === G.document || mixed) upgradeTree(c);
  return c;
};
// The native clone copied the light tree. Shadow roots opt into cloning
// separately, and always take their entire tree, even on a shallow clone.
const copyNodeState = (source, copy, deep, d, mixed, other) => {
  if (source[PREFIX]) hide(copy, PREFIX, source[PREFIX]);
  if (source[NONCE]) hide(copy, NONCE, source[NONCE]);
  if ($.kind(source) === 1) {
    if (mixed) cloneRegistry(source, copy, d, other);
    if (other && $.noRegistry(source) === 2) other = null;
    const shadow = $.shadow(source, false);
    if (shadow && shadow[SROOT]?.clonable) {
      const was = registryFor(shadow), registry = was?.[CE_DATA].global ? globalRegistry(d) : was;
      const root = makeShadow(copy, source[SMODE], {...shadow[SROOT], early: false, registry: was ? registry : null});
      for (let n = $.first(shadow); n; n = $.next(n)) rawInsert(root, cloneNode(n, true, d, registry), null);
    }
    if (deep && $.name(source) === 'template' && $.ns(source) === 0)
      copyNodeState($.content(source), $.content(copy), true, docOf($.content(copy)), mixed, null);
  }
  if (!deep) return;
  let c = $.first(copy);
  for (let n = $.first(source); n && c; n = $.next(n), c = $.next(c)) copyNodeState(n, c, true, d, mixed, other);
};
const equalNodes = (a, b) => {
  const k = $.kind(a);
  if (a === b) return true;
  if (k !== $.kind(b)) return false;
  if (k === 2) return a.namespaceURI === b.namespaceURI && a.localName === b.localName && a.value === b.value;
  if (k === 10) return a.name === b.name && a.publicId === b.publicId && a.systemId === b.systemId;
  if (k === 3 || k === 4 || k === 8) return $.data(a) === $.data(b);
  if (k === 7) return $.name(a) === $.name(b) && $.data(a) === $.data(b);
  if (k === 1) {
    if ($.name(a) !== $.name(b) || $.ns(a) !== $.ns(b) || a.prefix !== b.prefix) return false;
    const x = attrsOf(a), y = attrsOf(b);
    if (x.length !== y.length || !x.every(p => y.some(q => p.ns === q.ns && p.local === q.local && p.value === q.value))) return false;
  }
  let c = $.first(a), e = $.first(b);
  while (c && e) { if (!equalNodes(c, e)) return false; c = $.next(c); e = $.next(e); }
  return !c && !e;
};

// -------------------------------------------------------- character data
const replaceData = (n, o, c, s, split = null) => {
  const d = $.data(n), len = d.length;
  if (o > len) fail('IndexSizeError', `The offset ${o} is greater than the node's length (${len}).`);
  if (o + c > len) c = len - o;
  if (treeState.editLog && inEdit(n)) {
    const old = d.slice(o, o + c);
    if (old !== s) treeState.editLog.changes.push({ target: n, offset: o, old, value: s, split });
  }
  if (observers.length) record('characterData', n, { old: d });
  $.setData(n, c === len ? s : d.slice(0, o) + s + d.slice(o + c));
  if (ranges.length) rangesReplace(n, o, c, s.length);
  const p = $.kind(n) === 3 ? $.parent(n) : null;
  if (p && $.kind(p) === 1 && $.name(p) === 'script' && $.connected(p)) K.script(p);
  else if (p) styleChanged(p);
};
class CharacterData extends Node {
  get data() { return $.data(this); }
  set data(v) { replaceData(this, 0, $.data(this).length, v === null ? '' : str(v)); }
  get length() { return $.data(this).length; }
  substringData(o, c) { need(2, arguments, "'substringData' on 'CharacterData'"); o = toULong(o); c = toULong(c); const d = $.data(this); if (o > d.length) fail('IndexSizeError', `Failed to execute 'substringData' on 'CharacterData': The offset ${o} is greater than the node's length (${d.length}).`); return d.slice(o, o + c); }
  appendData(s) { need(1, arguments, "'appendData' on 'CharacterData'"); replaceData(this, $.data(this).length, 0, str(s)); }
  insertData(o, s) { need(2, arguments, "'insertData' on 'CharacterData'"); replaceData(this, toULong(o), 0, str(s)); }
  deleteData(o, c) { need(2, arguments, "'deleteData' on 'CharacterData'"); replaceData(this, toULong(o), toULong(c), ''); }
  replaceData(o, c, s) { need(3, arguments, "'replaceData' on 'CharacterData'"); replaceData(this, toULong(o), toULong(c), str(s)); }
}
tag(CharacterData, 'CharacterData');
const splitText = (n, o) => {
  const len = $.data(n).length;
  if (o > len) fail('IndexSizeError', `Failed to execute 'splitText' on 'Text': The offset ${o} is larger than the Text node's length.`);
  const t = $.kind(n) === 4 ? own2($.create(4, '#cdata-section'), docOf(n)) : textIn(docOf(n), '');
  $.setData(t, $.data(n).slice(o));
  const p = $.parent(n);
  if (p) { insertInto(p, t, $.next(n), false); if (ranges.length) rangesSplit(n, t, o, p); }
  replaceData(n, o, len - o, '', t);
  return t;
};
const isText = n => !!n && ($.kind(n) === 3 || $.kind(n) === 4);
class Text extends CharacterData {
  constructor(d = '') { const n = $.create(3); $.setData(n, str(d)); return Object.setPrototypeOf(n, new.target.prototype); }
  splitText(o) { const w = peerRealm(this); if (w) return w.Text.prototype.splitText.apply(this, arguments); need(1, arguments, "'splitText' on 'Text'"); return splitText(this, toULong(o)); }
  get wholeText() { let n = this, s = ''; while (isText($.prev(n))) n = $.prev(n); for (; isText(n); n = $.next(n)) s += $.data(n); return s; }
  get assignedSlot() { return slotFor(this); }
}
tag(Text, 'Text');
class CDATASection extends Text { constructor() { illegal(); } }
tag(CDATASection, 'CDATASection');
class Comment extends CharacterData { constructor(d = '') { const n = $.create(8); $.setData(n, str(d)); return Object.setPrototypeOf(n, new.target.prototype); } }
tag(Comment, 'Comment');
const piAttrs = pi => {
  const map = new Map(), list = $.piAttrs(pi);
  if (!list) throw new TypeError('Illegal invocation');
  for (let i = 0; i < list.length; i += 2) map.set(list[i], list[i + 1]);
  return map;
};
const writePiAttrs = (pi, map) => { pi.data = [...map].map(([name, value]) => `${name}="${value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}"`).join(' '); };
class ProcessingInstruction extends CharacterData {
  constructor(target, data = '') {
    need(1, arguments, "'ProcessingInstruction'");
    const pi = makeProcessingInstruction(G.document, target, data);
    return Object.setPrototypeOf(pi, new.target.prototype);
  }
  get target() { return $.name(this); }
  // Its data can be read and written as attributes.
  getAttribute(name) { need(1, arguments, "'getAttribute' on 'ProcessingInstruction'"); return piAttrs(this).get(str(name)) ?? null; }
  hasAttribute(name) { need(1, arguments, "'hasAttribute' on 'ProcessingInstruction'"); return piAttrs(this).has(str(name)); }
  hasAttributes() { return piAttrs(this).size > 0; }
  getAttributeNames() { return [...piAttrs(this).keys()]; }
  setAttribute(name, value) {
    need(2, arguments, "'setAttribute' on 'ProcessingInstruction'");
    name = str(name); value = str(value);
    if (!$.piAttrs(name, true)) badChar(`Failed to execute 'setAttribute' on 'ProcessingInstruction': '${name}' is not a valid attribute name.`);
    if (!$.piAttrs(value, false)) badChar(`Failed to execute 'setAttribute' on 'ProcessingInstruction': The value has characters that XML doesn't allow.`);
    const map = piAttrs(this);
    map.set(name, value);
    writePiAttrs(this, map);
  }
  removeAttribute(name) { need(1, arguments, "'removeAttribute' on 'ProcessingInstruction'"); const map = piAttrs(this); if (map.delete(str(name))) writePiAttrs(this, map); }
  toggleAttribute(name, force = undefined) {
    need(1, arguments, "'toggleAttribute' on 'ProcessingInstruction'");
    name = str(name);
    if (!$.piAttrs(name, true)) badChar(`Failed to execute 'toggleAttribute' on 'ProcessingInstruction': '${name}' is not a valid attribute name.`);
    const map = piAttrs(this), has = map.has(name), on = force === undefined ? !has : !!force;
    if (on !== has) { if (on) map.set(name, ''); else map.delete(name); writePiAttrs(this, map); }
    return on;
  }
  get sheet() {
    if ($.name(this) !== 'xml-stylesheet' || !$.connected(this)) return null;
    const raw = $.data(this);
    const attrs = Object.create(null);
    const re = /([A-Za-z_][\w.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let m;
    while ((m = re.exec(raw))) attrs[m[1]] = (m[2] !== undefined ? m[2] : m[3]).replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (_, e) => e === 'amp' ? '&' : e === 'lt' ? '<' : e === 'gt' ? '>' : e === 'quot' ? '"' : e === 'apos' ? "'" : String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)));
    if (!attrs.href || (attrs.type && lc(attrs.type) !== 'text/css')) return null;
    if (!this[PI_SHEET]) {
      const s = new CSSStyleSheet();
      const d = s[K.SH];
      if (d) { d.owner = this; d.href = resolved(attrs.href) || attrs.href; }
      if (attrs.media) s.media.mediaText = attrs.media;
      hide(this, PI_SHEET, s);
    }
    return this[PI_SHEET];
  }
}
const PI_SHEET = $.symbol('pi sheet');
tag(ProcessingInstruction, 'ProcessingInstruction');
class DocumentType extends Node { constructor() { illegal(); } get name() { return $.name(this); } get publicId() { return $.doctype(this)[0]; } get systemId() { return $.doctype(this)[1]; } }
tag(DocumentType, 'DocumentType');

// Mixins.
// Adds a mixin's member; each class after the first gets accessors of its own.
const mixedIn = new Set();
const mixMember = (C, k, d) => {
  const { get, set } = d;
  if (get && mixedIn.has(get)) d = { ...d, ...Object.getOwnPropertyDescriptor({ get [k]() { return get.call(this); } }, k), enumerable: d.enumerable, set: set && Object.getOwnPropertyDescriptor({ set [k](v) { set.call(this, v); } }, k).set };
  mixedIn.add(get);
  Object.defineProperty(C.prototype, k, d);
};
const mixin = (C, o) => { const d = Object.getOwnPropertyDescriptors(o); for (const k of Object.keys(d)) mixMember(C, k, d[k]); };
const unscopable = (C, ...names) => { const o = Object.create(null); for (const n of names) o[n] = true; Object.defineProperty(C.prototype, Symbol.unscopables, { value: o, configurable: true }); };
const nextElement = n => { while (n && $.kind(n) !== 1) n = $.next(n); return n; };
const prevElement = n => { while (n && $.kind(n) !== 1) n = $.prev(n); return n; };
const mixParentNode = (C, kind) => {
  const check = node => {
    if (!$.isNode(node) || $.kind(node) !== kind) throw new TypeError('Illegal invocation');
  };
  mixin(C, {
    get children() {
      check(this);
      const c = this[CACHE];
      return (c && c.children) || cached(this, 'children', () => collection(() => $.kids(this, true), null, this));
    },
    get firstElementChild() { check(this); return nextElement($.first(this)); },
    get lastElementChild() { check(this); return prevElement($.last(this)); },
    get childElementCount() { check(this); return $.kids(this, true).length; },
  });
  mixin(C, ParentNode);
};
const ParentNode = {
  prepend(...a) { insertNode(this, toFragment(this, a), $.first(this)); },
  append(...a) {
    const watched = childrenWatched(this), prev = watched ? $.last(this) : null;
    if ($.tryAppendMany(this, a)) { if (watched) record('childList', this, { added: a, prev }); return; }
    insertNode(this, toFragment(this, a), null);
  },
  replaceChildren(...a) {
    // Removing all children requires no temporary DocumentFragment.
    if (!a.length) {
      const k = $.kind(this);
      if (k !== 1 && k !== 9 && k !== 11) throw new TypeError('Illegal invocation');
      return replaceAll(this, null);
    }
    const f = toFragment(this, a);
    mayInsert(this, f, null, 'all');
    replaceAll(this, f);
  },
  moveBefore(n, ref) {
    need(2, arguments, "'moveBefore'");
    isNode(n, 'moveBefore'); ref = isNodeOrNull(ref, 'moveBefore', 2);
    const k = $.kind(n);
    if (k === 11 || k === 9 || k === 10 || k === 2 || $.root(n) !== $.root(this) && ($.connected(n) !== $.connected(this) || hostTop(n) !== hostTop(this))) hierarchy('State-preserving atomic move cannot be performed on nodes participating in an invalid hierarchy.');
    mayInsert(this, n, ref, false);
    if (!$.parent(n)) hierarchy('State-preserving atomic move cannot be performed on nodes participating in an invalid hierarchy.');
    const act = $.focus();
    if (ref === n) ref = $.next(n);
    insertInto(this, n, ref, false, true);
    if (act && encloses(n, act)) $.focus(act);
  },
  querySelector(s) { if (s === undefined) needCount(1, $.argumentCount(), "'querySelector'"); return query(this, s, false); },
  querySelectorAll(s) {
    const w = peerRealm(this);
    if (w) {
      const fn = w[$.kind(this) === 9 ? 'Document' : $.kind(this) === 11 ? 'DocumentFragment' : 'Element'].prototype.querySelectorAll;
      return s === undefined && $.argumentCount() === 0 ? fn.call(this) : fn.call(this, s);
    }
    if (s === undefined) needCount(1, $.argumentCount(), "'querySelectorAll'");
    return nodeList(query(this, s, true));
  },
};
const hostTop = n => { for (;;) { const r = $.root(n), h = $.kind(r) === 11 ? $.hostOf(r) : null; if (!h) return r; n = h; } };
const ChildNode = {
  before(...a) { const p = $.parent(this); if (!p) return; let prev = $.prev(this); while (prev && a.includes(prev)) prev = $.prev(prev); const f = toFragment(this, a); insertNode(p, f, prev ? $.next(prev) : $.first(p)); },
  after(...a) { const p = $.parent(this); if (!p) return; let n = $.next(this); while (n && a.includes(n)) n = $.next(n); insertNode(p, toFragment(this, a), n); },
  replaceWith(...a) { const p = $.parent(this); if (!p) return; let n = $.next(this); while (n && a.includes(n)) n = $.next(n); const f = toFragment(this, a); if ($.parent(this) === p) replaceNode(p, f, this); else insertNode(p, f, n); },
  remove() { removeNode(this); },
};
const mixSiblings = C => {
  const check = node => {
    if (!$.isNode(node)) throw new TypeError('Illegal invocation');
    const k = $.kind(node);
    if (C === Element) {
      if (k !== 1) throw new TypeError('Illegal invocation');
    } else if (k !== 3 && k !== 4 && k !== 7 && k !== 8) throw new TypeError('Illegal invocation');
  };
  mixin(C, {
    get nextElementSibling() { check(this); return nextElement($.next(this)); },
    get previousElementSibling() { check(this); return prevElement($.prev(this)); },
  });
};
mixin(CharacterData, ChildNode);
mixSiblings(CharacterData);
mixin(DocumentType, ChildNode);
const CHILD = ['before', 'after', 'replaceWith', 'remove'], PARENT = ['prepend', 'append', 'replaceChildren'];
unscopable(CharacterData, ...CHILD);
unscopable(DocumentType, ...CHILD);

class DocumentFragment extends Node {
  constructor() { return Object.setPrototypeOf($.create(11), new.target.prototype); }
  getElementById(id) {
    if (!$.isNode(this) || $.kind(this) !== 11) throw new TypeError('Illegal invocation');
    need(1, arguments, "'getElementById' on 'DocumentFragment'");
    id = str(id);
    if (!id) return null;
    return $.byId(this, id);
  }
}
mixParentNode(DocumentFragment, 11);
unscopable(DocumentFragment, ...PARENT);
tag(DocumentFragment, 'DocumentFragment');
const ADOPTED = $.symbol('adopted sheets');
const ADOPTED_LIST = $.symbol('adopted sheet list');
// Template contents have an inert owner document. Keep their sheets
// when moving in and out of a template within the same document.
const clearForeignSheets = (node, destination) => {
  if (K.xmlDocs && !$.parent(node)) markXML(node,destination);
  if (!destination.defaultView || $.kind(node) !== 1) return;
  const visit = host => {
    const shadow = $.shadow(host, false);
    if (!shadow) return;
    const sheets = shadow[ADOPTED_LIST];
    if (sheets && sheets.length && K.sheetDocument(sheets[0]) !== destination) {
      sheets.length = 0;
      $.adopted('', shadow);
    }
    for (const child of $.query(shadow,'*',true)) visit(child);
  };
  for (const el of inclusive(node)) visit(el);
};
// Updating an observable array creates own indexed properties. An
// inherited setter must never receive the private backing array.
const setSheet = (target, key, value) => Object.defineProperty(target, key,
  { __proto__:null, value, writable:true, enumerable:true, configurable:true });
const adopt = (root, list) => {
  const sheets = [...list];
  for (const sheet of sheets) K.checkSheet(root, sheet);
  // Assignment replaces the contents of the same observable array. Validate
  // all entries first so an invalid sheet cannot remove the current styles.
  if (root[ADOPTED]) {
    const target = root[ADOPTED_LIST];
    target.length = 0;
    for (const sheet of sheets) setSheet(target, target.length, sheet);
    return root[ADOPTED];
  }
  const update = (t,k,v) => {
    const i = indexKey(k);
    if (i >= 0) {
      if (i > t.length) return false;
      K.checkSheet(root,v);
      setSheet(t, k, v);
    } else {
      if (k === 'length' && Number(v) > t.length) return false;
      t[k] = v;
    }
    syncAdopted(root);
    return true;
  };
  hide(root, ADOPTED_LIST, sheets);
  return hide(root, ADOPTED, new Proxy(sheets, Object.assign(Object.create(null), {
    set: update,
    defineProperty(t,k,d) {
      if (k !== 'length' && indexKey(k) < 0) return Reflect.defineProperty(t,k,d);
      if ('get' in d || 'set' in d || d.writable === false) return false;
      if (k === 'length' ? d.enumerable || d.configurable : d.enumerable === false || d.configurable === false) return false;
      return !('value' in d) || update(t,k,d.value);
    },
    deleteProperty(t,k) {
      const i = indexKey(k);
      if (i < 0) return Reflect.deleteProperty(t,k);
      if (i !== t.length - 1) return false;
      t.length = i;
      syncAdopted(root);
      return true;
    }
  })));
};
const finiteArg = (v, what) => { v = +v; if (!Number.isFinite(v)) throw new TypeError(`Failed to execute ${what}: The provided double value is non-finite.`); return v; };
// Is a node in a document that isn't shown?
const viewless = n => { const d = $.kind(n) === 9 ? n : n.ownerDocument; return !d.defaultView; };
const DocumentOrShadow = {
  elementFromPoint(x, y) {
    if (!$.isNode(this) || ($.kind(this) !== 9 && !isRoot(this))) illegal();
    if (y === undefined) needCount(2, $.argumentCount(), "'elementFromPoint' on 'Document'");
    x = finiteArg(x, "'elementFromPoint' on 'Document'"); y = finiteArg(y, "'elementFromPoint' on 'Document'");
    K.motionCheck();
    const e = viewless(this) ? null : K.hitTest(x, y);
    return e ? retarget(e, this) : null;
  },
  elementsFromPoint(x, y) {
    if (!$.isNode(this) || ($.kind(this) !== 9 && !isRoot(this))) illegal();
    if (y === undefined) needCount(2, $.argumentCount(), "'elementsFromPoint' on 'Document'");
    x = finiteArg(x, "'elementsFromPoint' on 'Document'"); y = finiteArg(y, "'elementsFromPoint' on 'Document'");
    K.motionCheck();
    const out = [];
    if (viewless(this)) return out;
    for (const e of K.hitAll(x, y)) {
      const t = retarget(e, this);
      if (t && $.kind(t) === 1 && out[out.length - 1] !== t) out.push(t);
    }
    return out;
  },
  getSelection() { if (!$.isNode(this)) throw new TypeError('Illegal invocation'); return $.kind(this) === 9 && !this.defaultView ? null : G.getSelection(); },
  get adoptedStyleSheets() { if (!$.isNode(this) || ($.kind(this) !== 9 && !($.kind(this) === 11 && $.hostOf(this)))) throw new TypeError('Illegal invocation'); return this[ADOPTED] || adopt(this, []); },
  set adoptedStyleSheets(v) { if (!$.isNode(this) || ($.kind(this) !== 9 && !($.kind(this) === 11 && $.hostOf(this)))) throw new TypeError('Illegal invocation'); adopt(this, v); syncAdopted(this); },
  get styleSheets() { if (!$.isNode(this) || ($.kind(this) !== 9 && !($.kind(this) === 11 && $.hostOf(this)))) throw new TypeError('Illegal invocation'); return styleSheetsOf(this); },
  get pictureInPictureElement() { return inPip(this); },
  getAnimations() { return K.animationsIn ? K.animationsIn(this) : []; },
};
const SROOT = $.symbol('shadow options');
const shadowOptions = root => {
  if (!$.isNode(root) || !isShadow(root)) throw new TypeError('Illegal invocation');
  return root[SROOT];
};
class ShadowRoot extends DocumentFragment {
  get customElementRegistry() { return registryFor(this); }
  constructor() { illegal(); }
  get host() { return $.hostOf(this); }
  get mode() { return $.hostOf(this)[SMODE] || 'open'; }
  get delegatesFocus() { return !!shadowOptions(this)?.delegatesFocus; }
  get slotAssignment() { return shadowOptions(this)?.slotAssignment || 'named'; }
  get clonable() { return !!shadowOptions(this)?.clonable; }
  get serializable() { return !!shadowOptions(this)?.serializable; }
  get referenceTarget() { return this[SROOT]?.referenceTarget ?? null; }
  set referenceTarget(v) { if (this[SROOT]) { this[SROOT].referenceTarget = v === null ? null : str(v); K.retargets = true; } }
  get innerHTML() { return K.xmlDocs && isXML(docOf(this)) ? K.xmlOf(this, false) : $.html(this, false, htmlScripting(this)); }
  set innerHTML(v) { setHTML(this, this, v, 'ShadowRoot innerHTML'); }
  getHTML(options = undefined) { shadowOptions(this); return htmlWith(this, options); }
  get activeElement() { shadowOptions(this); let a = $.focus(); while (a) { const r = $.root(a); if (r === this) return a; a = $.kind(r) === 11 ? $.hostOf(r) : null; } return null; }
}
mixin(ShadowRoot, DocumentOrShadow);
onHandlers(ShadowRoot.prototype, ['slotchange']);
tag(ShadowRoot, 'ShadowRoot');
const SMODE = $.symbol('shadow mode'), UP = $.symbol('upgraded');

// Whether an element can have a shadow root.
const canHost = n => { const t = $.name(n); return $.ns(n) === 0 && (t.includes('-') || /^(article|aside|blockquote|body|div|footer|h[1-6]|header|main|nav|p|section|span)$/.test(t)); };
// What is inside a node as HTML, with the shadow roots asked for.
const htmlScripting = n => { const d = docOf(n); return !docInfo(d) && K.may('scripts'); };
const htmlWith = (node, options) => {
  const all = !!options?.serializableShadowRoots, named = options?.shadowRoots === undefined ? [] : Array.from(options.shadowRoots);
  if (!all && !named.length) return $.html(node, false, htmlScripting(node));
  const wanted = n => { const s = $.kind(n) === 1 && $.shadow(n, false); return s && ((all && s.serializable) || named.includes(s)) ? s : null; };
  const inside = n => {
    let out = '';
    const s = wanted(n);
    if (s) {
      out += `<template shadowrootmode="${s.mode}"`;
      if (s.delegatesFocus) out += ' shadowrootdelegatesfocus=""';
      if (s.serializable) out += ' shadowrootserializable=""';
      if (s.slotAssignment === 'manual') out += ' shadowrootslotassignment="manual"';
      if (s.clonable) out += ' shadowrootclonable=""';
      if (s[SROOT]?.adoptedStylesheetsAttr != null) out += ` shadowrootadoptedstylesheets="${s[SROOT].adoptedStylesheetsAttr.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`;
      if (s[SROOT]?.referenceTarget != null) out += ` shadowrootreferencetarget="${s[SROOT].referenceTarget.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`;
      const registry = registryFor(s);
      if (registry !== globalRegistry(docOf(s)) || docOf(s)[CE_REG]) out += ' shadowrootcustomelementregistry=""';
      out += `>${inside(s)}</template>`;
    }
    if (!$.query(n, '*', true).some(wanted)) return out + $.html(n, false);
    for (const c of $.kids(n, false)) {
      const one = $.html(c.cloneNode($.kind(c) !== 1 || $.name(c) === 'template'), true), end = `</${$.name(c)}>`;
      out += $.kind(c) === 1 && $.name(c) !== 'template' && one.endsWith(end) ? one.slice(0, -end.length) + inside(c) + end : one;
    }
    return out;
  };
  return inside(node);
};
const setHTML = (target, ctxEl, html, sink) => {
  html = K.typesNeeded || typeof html === 'object' ? K.compliant('TrustedHTML', html === null ? '' : html, sink) : str(html);
  // In the HTML root context even EOF inserts a head and body. Other
  // contexts, including an XHTML document, can still skip an empty parse.
  const parseRoot = html === '' && $.kind(ctxEl) === 1 && $.ns(ctxEl) === 0 &&
    $.name(ctxEl) === 'html' && !isXML(docOf(ctxEl));
  const f = html !== '' || parseRoot ? fragmentFrom(ctxEl, html) : null;
  if ($.kind(target) === 1 && $.name(target) === 'template' && $.ns(target) === 0) target = target.content;
  replaceAll(target, f);
  if (f && watchCustom() && !$.connected(target)) for (const n of $.kids(target, true)) upgradeTree(n);
};
// A body element that stands for the place of markup.
const bodyFor = p => {
  const body = own2($.create(1, 'body'), docOf(p));
  if (mixedRegistries() && ($.kind(p) === 1 || isRoot(p))) setRegistry(body, registryFor(p));
  return body;
};
const fragmentFrom = (ctxEl, html, asHTML = false) => {
  // With one document and one registry an HTML element has nothing else to say.
  const at = ctxEl && $.kind(ctxEl) === 11 ? $.hostOf(ctxEl) : ctxEl;
  if (!K.docs && !K.xmlDocs && !K.attrGuard && at && $.kind(at) === 1 && $.ns(at) === 0 && !mixedRegistries() && !docInfo(K.document)) {
    const f = $.create(11), name = $.name(at);
    $.parse(f, name, html, 0, name !== 'template' && K.may('scripts'), undefined);
    K.openParsed();
    K.showChoices(f);
    return f;
  }
  const d = ctxEl ? docOf(ctxEl) : G.document, f = fragmentIn(d);
  // The content of a template is in a document of its own.
  const registry = ctxEl && ($.kind(ctxEl) === 1 ? !isTemplate(ctxEl) : isRoot(ctxEl)) && mixedRegistries() ? registryFor(ctxEl) : undefined;
  if (registry !== undefined) registryBefore(f, registry, d);
  const el = ctxEl && $.kind(ctxEl) === 1 ? ctxEl : ctxEl && $.kind(ctxEl) === 11 ? $.hostOf(ctxEl) || ctxEl[THOST] || null : null;
  if (K.xmlDocs && !asHTML && isXML(d)) K.parseXML(html, f, el);
  else {
    // 8 more says that a MathML annotation holds HTML.
    const name = el ? $.name(el) : 'body', ns = !el ? 0 : name === 'annotation-xml' && $.ns(el) === 2 && /^(?:text\/html|application\/xhtml\+xml)$/i.test($.attr(el, 'encoding') || '') ? 10 : $.ns(el);
    const info = docInfo(d);
    const scripts = !(name === 'template' && ns === 0) && !info && K.may('scripts');
    $.parse(f, name, html, ns, scripts, info ? !!info.quirks : undefined);
    K.openParsed();
    K.showChoices(f);
  }
  if (K.attrGuard) guardParsed($.guarded(f), !!docInfo(d) || inTemplate(f) || !!el && (inTemplate(el) || $.name(el) === 'template' && !$.ns(el)));
  if (registry) registryAfter(f, registry, d);
  return f;
};

// ------------------------------------------------------------- attributes
// The native element keeps its attributes' names and values; an Attr node
// stands for one, and holds the value only while it has no element.
const AOWNER = $.symbol('owner element'), AINFO = $.symbol('attribute'), ATTRS = $.symbol('attribute nodes');
const attrsOf = el => { const l = $.attrs(el), out = []; for (let i = 0; i < l.length; i += 4) out.push({ name: l[i], local: l[i + 1], i: l[i + 2], ns: attrNsURI(l[i + 2]), value: l[i + 3] }); return out; };
const newAttr = (name, local, i, value, d) => {
  const a = Object.setPrototypeOf($.create(2, name), Attr.prototype);
  hide(a, AINFO, { name, local, i });
  hide(a, AOWNER, null);
  $.setData(a, value);
  return own2(a, d || G.document);
};
// The Attr node of an element's attribute.
const attrNode = (el, x) => {
  const map = el[ATTRS] || hide(el, ATTRS, new Map()), key = x.i === 0 ? x.local : x.i + '|' + x.local;
  let a = map.get(key);
  if (!a) { map.set(key, a = newAttr(x.name, x.local, x.i, x.value)); hide(a, AOWNER, el); }
  return a;
};
const findAttr = (el, name) => attrsOf(el).find(x => x.name === name) || null;
const findAttrNS = (el, ns, local) => { const i = attrNs(ns); return attrsOf(el).find(x => x.i === i && x.local === local) || null; };
// An attribute's node keeps the value it last had on leaving its element.
const loseAttr = (el, i, local, old) => { const map = el[ATTRS], key = i === 0 ? local : i + '|' + local, a = map && map.get(key); if (a) { map.delete(key); hide(a, AOWNER, null); $.setData(a, old); own2(a, docOf(el)); } };
const putAttr = (el, x, value) => {
  const old = x.value === undefined ? null : x.value;
  if (!x.ns) holdChoice(el, x.local);
  if (x.i) treeState.namesTwice = true;
  $.putAttr(el, x.name, value, x.i, x.local);
  attrChanged(el, x.local, old, value, x.ns);
};
const dropAttr = (el, x) => {
  if (!x.ns) holdChoice(el, x.local);
  $.dropAttr(el, x.i, x.local);
  if (el[ATTRS]) loseAttr(el, x.i, x.local, x.value);
  attrChanged(el, x.local, x.value, null, x.ns);
};
const checkAttrReceiver = attr => {
  if (!$.isNode(attr) || $.kind(attr) !== 2) throw new TypeError('Illegal invocation');
};
class Attr extends Node {
  constructor() { illegal(); }
  get namespaceURI() { return attrNsURI(this[AINFO].i); }
  get prefix() { const { name, local, i } = this[AINFO]; return i !== 0 && name !== local ? name.slice(0, name.length - local.length - 1) : null; }
  get localName() { return this[AINFO].local; }
  get name() { return this[AINFO].name; }
  get value() {
    const el = this[AOWNER];
    if (!el) return $.data(this) || '';
    const info = this[AINFO];
    // By name alone, unless one with a namespace may have the same name.
    if (info.i === 0 && !treeState.namesTwice) return $.attr(el, info.name) ?? '';
    const x = findAttrNS(el, attrNsURI(info.i), info.local);
    return x ? x.value : '';
  }
  set value(v) { checkAttrReceiver(this); let el = this[AOWNER]; v = str(v); if (el) v = K.attrText(el, this[AINFO].local, this.namespaceURI, v); el = this[AOWNER]; if (!el) $.setData(this, v); else { const x = findAttrNS(el, this.namespaceURI, this[AINFO].local); if (x) putAttr(el, x, v); } }
  get ownerElement() { checkAttrReceiver(this); return this[AOWNER]; }
  get specified() { checkAttrReceiver(this); return true; }
}
tag(Attr, 'Attr');
const isAttr = (a, m) => { if (!$.isNode(a) || $.kind(a) !== 2) throw new TypeError(`Failed to execute '${m}' on 'Element': parameter 1 is not of type 'Attr'.`); };
const setAttrNode = (el, a) => {
  isAttr(a, 'setAttributeNode');
  const { name, local, i } = a[AINFO], ns = a.namespaceURI;
  const value = K.attrText(el, local, ns, a.value);
  if (a[AOWNER] === el) return a;
  if (a[AOWNER]) fail('InUseAttributeError', "Failed to execute 'setAttributeNode' on 'Element': The node provided is an attribute node that is already an attribute of another Element; attribute nodes must be explicitly cloned.");
  const x = findAttrNS(el, ns, local);
  let was = null;
  if (x) { was = attrNode(el, x); loseAttr(el, i, local, x.value); if (x.name !== name) $.dropAttr(el, i, local); }
  (el[ATTRS] || hide(el, ATTRS, new Map())).set(i === 0 ? local : i + '|' + local, a);
  hide(a, AOWNER, el);
  putAttr(el, { name, local, i, ns, value: x ? x.value : undefined }, value);
  return was;
};
const ELEMENT = $.symbol('element');
class NamedNodeMap {
  constructor() { illegal(); }
  get length() {
    if (treeState.liveBrands.get(this) !== 'NamedNodeMap') throw new TypeError('Illegal invocation');
    return itemsOf(this).length;
  }
  item(i) { need(1, arguments, "'item' on 'NamedNodeMap'"); return itemsOf(this)[toULong(i)] || null; }
  getNamedItem(n) { need(1, arguments, "'getNamedItem' on 'NamedNodeMap'"); return this[ELEMENT].getAttributeNode(n); }
  getNamedItemNS(ns, n) { need(2, arguments, "'getNamedItemNS' on 'NamedNodeMap'"); return this[ELEMENT].getAttributeNodeNS(ns, n); }
  setNamedItem(a) { need(1, arguments, "'setNamedItem' on 'NamedNodeMap'"); return setAttrNode(this[ELEMENT], a); }
  setNamedItemNS(a) { need(1, arguments, "'setNamedItemNS' on 'NamedNodeMap'"); return setAttrNode(this[ELEMENT], a); }
  removeNamedItem(n) { need(1, arguments, "'removeNamedItem' on 'NamedNodeMap'"); const a = this.getNamedItem(n); if (!a) fail('NotFoundError', `Failed to execute 'removeNamedItem' on 'NamedNodeMap': No item with name '${n}' was found.`); return this[ELEMENT].removeAttributeNode(a); }
  removeNamedItemNS(ns, n) { need(2, arguments, "'removeNamedItemNS' on 'NamedNodeMap'"); const a = this.getNamedItemNS(ns, n); if (!a) fail('NotFoundError', `Failed to execute 'removeNamedItemNS' on 'NamedNodeMap': No item with name '${ns}::${n}' was found.`); return this[ELEMENT].removeAttributeNode(a); }
}
hide(NamedNodeMap.prototype, Symbol.iterator, Array.prototype[Symbol.iterator]);
tag(NamedNodeMap, 'NamedNodeMap');
K.NamedNodeMapProto = NamedNodeMap.prototype;
const attributeMap = el => {
  let shown = -1, names = [];
  const list = () => { if (shown !== $.version()) { shown = $.version(); const html = htmlNames(el); names = [...new Set(attrsOf(el).map(x => x.name))].filter(n => !html || n === lc(n)); } return names; };
  const map = liveList(NamedNodeMap.prototype, () => {
    const l = $.attrs(el);
    const n = l.length;
    if (n === 0) return [];
    const out = new Array(n >> 2);
    const cache = el[ATTRS] || hide(el, ATTRS, new Map());
    for (let i = 0, j = 0; i < n; i += 4, j++) {
      const name = l[i], local = l[i + 1], nsIdx = l[i + 2];
      const key = nsIdx === 0 ? local : nsIdx + '|' + local;
      let a = cache.get(key);
      if (!a) { a = newAttr(name, local, nsIdx, l[i + 3]); hide(a, AOWNER, el); cache.set(key, a); }
      out[j] = a;
    }
    return out;
  }, { get: k => (list().includes(k) ? attrNode(el, findAttr(el, k)) : null), all: () => list() });
  treeState.liveBrands.set(map, 'NamedNodeMap');
  const t = map; // the hidden link to the element lives on the list itself
  LIST_HIDDEN.add(ELEMENT);
  Reflect.defineProperty(t, ELEMENT, { value: el, configurable: true });
  return t;
};

// ------------------------------------------------------------ token lists
const TL = $.symbol('tokens'), WS = /[ \t\n\f\r]+/;
LIST_HIDDEN.add(TL);
const tokensOf = v => {
  if (v === null || v === '') return [];
  const out = [], n = v.length;
  let i = 0;
  while (i < n) {
    let c = v.charCodeAt(i);
    if (c === 32 || c === 9 || c === 10 || c === 12 || c === 13) { i++; continue; }
    let j = i + 1;
    while (j < n) {
      c = v.charCodeAt(j);
      if (c === 32 || c === 9 || c === 10 || c === 12 || c === 13) break;
      j++;
    }
    const tok = v.slice(i, j);
    if (!out.includes(tok)) out.push(tok);
    i = j;
  }
  return out;
};
const checkTokenList = list => {
  if (treeState.liveBrands.get(list) !== 'DOMTokenList') throw new TypeError('Illegal invocation');
};
// The stringifier reads the reflected attribute, including whitespace and
// duplicates, even if script shadows the public value property.
const tokenListValue = list => {
  checkTokenList(list);
  const { el, attr } = list[TL];
  return $.attr(el, attr) || '';
};
// The element and attribute of a list, without the traps of its proxy.
const tokenSource = list => treeState.tokenLists.get(list) || illegalElement();
// Adds or removes one token. False if it isn't one, which okTokens() tells about.
const putToken = (list, t, on) => {
  const { el, attr } = tokenSource(list), v = $.editToken(el, attr, t, on);
  if (v === undefined) return false;
  if (v !== null) setStringAttribute(el, attr, v);
  return true;
};
class DOMTokenList {
  constructor() { illegal(); }
  get length() { checkTokenList(this); return itemsOf(this).length; }
  get value() { return tokenListValue(this); }
  set value(v) { const { el, attr } = this[TL]; el.setAttribute(attr, v); }
  item(i) { need(1, arguments, "'item' on 'DOMTokenList'"); const l = itemsOf(this); i = toULong(i); return i < l.length ? l[i] : null; }
  contains(t) { if (t === undefined) needCount(1, $.argumentCount(), "'contains' on 'DOMTokenList'"); const of = treeState.tokenLists.get(this); if (!of) illegalElement(); return $.hasToken(of.el, of.attr, typeof t === 'string' ? t : str(t)); }
  add(...ts) { if (ts.length === 1 && putToken(this, ts[0] = str(ts[0]), true)) return; const l = itemsOf(this).slice(); for (const t of okTokens(ts)) if (!l.includes(t)) l.push(t); saveTokens(this, l); }
  remove(...ts) { if (ts.length === 1 && putToken(this, ts[0] = str(ts[0]), false)) return; ts = okTokens(ts); saveTokens(this, itemsOf(this).filter(x => !ts.includes(x))); }
  toggle(t, force = undefined) {
    checkTokenList(this);
    need(1, arguments, "'toggle' on 'DOMTokenList'");
    t = str(t);
    const { el, attr } = tokenSource(this), has = $.hasToken(el, attr, t);
    if (force !== undefined && !!force === has && $.editToken(el, attr, t, has) !== undefined) return has;
    if (!putToken(this, t, !has)) okTokens([t]);
    return !has;
  }
  replace(a, b) {
    need(2, arguments, "'replace' on 'DOMTokenList'");
    if (str(a) === '' || str(b) === '') okTokens(['']);
    [a, b] = okTokens([a, b]);
    const l = itemsOf(this).slice(), i = l.indexOf(a);
    if (i < 0) return false;
    l[i] = b;
    saveTokens(this, [...new Set(l)]);
    return true;
  }
  supports(t) { need(1, arguments, "'supports' on 'DOMTokenList'"); const { known } = this[TL]; if (!known) throw new TypeError("Failed to execute 'supports' on 'DOMTokenList': DOMTokenList has no supported tokens."); return known.includes(lc(t)); }
  toString() { return tokenListValue(this); }
}
const okTokens = ts => {
  ts = ts.map(str);
  for (const t of ts) if (t === '') fail('SyntaxError', 'The token provided must not be empty.'); else if (/[ \t\n\f\r]/.test(t)) fail('InvalidCharacterError', `The token provided ('${t}') contains HTML space characters, which are not valid in tokens.`);
  return ts;
};
const saveTokens = (t, l) => { const { el, attr } = t[TL]; if ($.attr(el, attr) === null && !l.length) return; el.setAttribute(attr, l.join(' ')); };
for (const m of ['entries', 'keys', 'values', 'forEach']) Object.defineProperty(DOMTokenList.prototype, m, { value: Array.prototype[m], writable: true, configurable: true, enumerable: true });
hide(DOMTokenList.prototype, Symbol.iterator, Array.prototype[Symbol.iterator]);
tag(DOMTokenList, 'DOMTokenList');
K.DOMTokenListProto = DOMTokenList.prototype;
const tokenList = (el, attr, known) => {
  let lastRaw = undefined, lastList = null;
  const list = liveList(DOMTokenList.prototype, () => {
    const raw = $.attr(el, attr);
    if (raw === lastRaw) return lastList;
    lastRaw = raw;
    return (lastList = tokensOf(raw));
  });
  Reflect.defineProperty(list, TL, { value: { el, attr, known }, configurable: true });
  treeState.liveBrands.set(list, 'DOMTokenList');
  treeState.tokenLists.set(list, { el, attr });
  $.tokenList(list);
  return list;
};
// A property that is an attribute's token list.
const tokens = (C, prop, attr, known) => Object.defineProperty(C.prototype, prop, { get() { if ($.kind(this) !== 1) illegalElement(); const c = this[CACHE]; return (c && c[prop]) || cached(this, prop, () => tokenList(this, attr, known)); }, set(v) { Reflect.set(this[prop], 'value', v); }, configurable: true, enumerable: true });

// --------------------------------------------------------------- Element
const CACHE = $.symbol('cache');
K.domCacheSym = CACHE;
const cached = (el, key, make) => { const c = el[CACHE] || hide(el, CACHE, {}); return c[key] ?? (c[key] = make()); };
// CSS preprocessing changes NUL and lone surrogates. DOM lookups compare
// the original code units, so use the literal comparison path for those.
const needsLiteral = s => /[\0\ud800-\udfff]/u.test(s);
const byTag = (root, qn) => {
  qn = str(qn);
  if (qn === '*') return cached(root, 'tag *', () => collection(() => $.query(root, '*', true)));
  const html = !isXML(docOf(root));
  return cached(root, (html ? 'tagH ' : 'tagX ') + qn, () => {
    const low = lc(qn), simple = html && low === qn && !qn.includes(':') && qn !== '' && !needsLiteral(qn), sel = simple ? CSSV.idText(qn) : '*';
    return collection(() => { const useSimple = simple && !K.xmlDocs && !treeState.prefixes; const l = $.query(root, useSimple ? sel : '*', true); if (useSimple) return l; return l.filter(e => qualified(e) === (html && $.ns(e) === 0 ? low : qn)); });
  });
};
const qualified = e => { const p = treeState.prefixes ? e[PREFIX] : undefined; return p ? p + ':' + $.name(e) : $.name(e); };
const byTagNS = (root, ns, local) => {
  ns = nsArg(ns); local = str(local);
  // Use the tree's namespace number for both caching and matching. The
  // string "null" is distinct from no namespace, and URIs can contain '|'.
  const index = ns === '*' ? -1 : nsIndex(ns);
  return cached(root, 'ns ' + index + '|' + local, () => collection(() =>
    $.query(root, '*', true).filter(e => (index < 0 || $.ns(e) === index) &&
                                        (local === '*' || $.name(e) === local))));
};
const byClass = (root, names) => {
  names = str(names);
  return cached(root, 'class ' + names, () => {
    const c = tokensOf(names);
    if (needsLiteral(names)) return collection(() => {
      const fold = quirky(root);
      let wanted = c;
      if (fold) wanted = c.map(lc);
      return $.query(root, '*', true).filter(e => {
        let value = $.attr(e, 'class') || '';
        if (fold) value = lc(value);
        const have = tokensOf(value);
        return wanted.every(x => have.includes(x));
      });
    });
    const selector = c.map(x => '.' + CSSV.idText(x)).join('');
    return collection(() => {
      if (!c.length) return [];
      return $.query(root, selector, true, quirky(root));
    });
  });
};
const adjacent = (el, where, node, m) => {
  switch (lc(where)) {
    case 'beforebegin': return $.parent(el) ? insertNode($.parent(el), node, el) : null;
    case 'afterbegin': return insertNode(el, node, $.first(el));
    case 'beforeend': return insertNode(el, node, null);
    case 'afterend': return $.parent(el) ? insertNode($.parent(el), node, $.next(el)) : null;
  }
  fail('SyntaxError', `Failed to execute '${m}' on 'Element': The value provided ('${where}') is not one of 'beforebegin', 'afterbegin', 'beforeend', or 'afterend'.`);
};
const nullStr = v => (v === null ? '' : str(v));
// Reflected attributes use the same DOM steps even when a page
// provides its own setAttribute method.
const setStringAttribute = (el, n, v) => {
  v = str(v);
  // Most names mean nothing to the prelude on most elements. Preserve
  // attribute node identity, observer records and upgrade callbacks.
  const watchedId = treeState.faceReactions && n === 'id' && $.root(el)[CE_FORM_IDS]?.size;
  if (!watchedId && !(K.attrGuard && n === 'style') && !(treeState.faceReactions && (n === 'form' || n === 'disabled')) && !(el[ARIA_REFS] && n.startsWith('aria-')) &&
      !treeState.editLog && !mayObserveAttr(el, n, null) && !el[ATTRS] && !el[UP] && !$.followed(el, n)) {
    $.setAttr(el, n, v);
    return;
  }
  const old = $.attr(el, n);
  if (el[ATTRS] && old !== null) { const x = findAttr(el, n); if (x.i) { putAttr(el, x, v); return; } }
  holdChoice(el, n);
  $.setAttr(el, n, v);
  attrChanged(el, n, old, v, null);
};
// A borrowed method accepts elements from other realms. Check the native
// node before argument conversion, which can run arbitrary page code.
const illegalElement = () => { throw new TypeError('Illegal invocation'); };
const checkElementReceiver = el => {
  if ($.kind(el) !== 1) illegalElement();
};
const checkHtmlEl = el => { if ($.kind(el) !== 1 || $.ns(el) !== 0) illegalElement(); };
const checkSvgEl = el => { if ($.kind(el) !== 1 || $.ns(el) !== 1) illegalElement(); };
const checkMathEl = el => { if ($.kind(el) !== 1 || $.ns(el) !== 2) illegalElement(); };
const checkHtmlTag = (el, tag) => { if ($.kind(el) !== 1 || $.ns(el) !== 0 || $.name(el) !== tag) illegalElement(); };
const checkHtmlTags = (el, re) => { if ($.kind(el) !== 1 || $.ns(el) !== 0 || !re.test($.name(el))) illegalElement(); };
const attrLookupName = (el, n) => {
  if (typeof n === 'string') {
    // When ASCII folding changes nothing, the namespace and document don't matter.
    const lower = $.asciiLower(n);
    if (lower === n || htmlNames(el)) return lower;
    return n;
  }
  if (htmlNames(el)) return lc(n);
  return str(n);
};
let geometryRender = -1, geometryDoc = -1;
// Consecutive client and scroll getters commonly read the same element.
let metricsEl, metricsEntry;
const metricsCache = new Map(), rectCache = new Map();
const cacheGeometry = (cache, el, entry) => {
  // Layout can advance either version. Invalidate both caches after the read.
  const rv = $.renderVersion(2), dv = $.version();
  if (rv !== geometryRender || dv !== geometryDoc) {
    metricsEl = metricsEntry = undefined;
    metricsCache.clear();
    rectCache.clear();
    geometryRender = rv;
    geometryDoc = dv;
  }
  if (cache.size >= 4096) cache.clear();
  cache.set(el, entry);
  return entry;
};
const cachedMetrics = el => {
  if ($.renderVersion(2) === geometryRender && $.version() === geometryDoc) {
    if (metricsEntry && metricsEl === el) return metricsEntry;
    const hit = metricsCache.get(el);
    if (hit !== undefined) {
      metricsEl = el;
      metricsEntry = hit;
      return hit;
    }
  }
  metricsEntry = cacheGeometry(metricsCache, el, [$.metrics(el), $.zoom(el)]);
  metricsEl = el;
  return metricsEntry;
};
const cachedRect = el => {
  if ($.renderVersion(2) === geometryRender && $.version() === geometryDoc) {
    const hit = rectCache.get(el);
    if (hit !== undefined) return hit;
  }
  return cacheGeometry(rectCache, el, $.rect(el));
};
class Element extends Node {
  get customElementRegistry() { return registryFor(this); }
  constructor() { illegal(); }
  get namespaceURI() { return nsOf($.ns(this)); }
  get prefix() { checkElementReceiver(this); return (treeState.prefixes && this[PREFIX]) || null; }
  get localName() { return $.name(this); }
  get tagName() {
    const n = treeState.prefixes ? qualified(this) : $.name(this);
    return $.ns(this) || K.xmlDocs && isXML(docOf(this)) ? n : UC_CACHE.get(n) ?? uc(n);
  }
  get id() { if ($.kind(this) !== 1) illegalElement(); return $.attr(this, 'id') || ''; }
  set id(v) { checkElementReceiver(this); setStringAttribute(this, 'id', v); }
  get className() { if ($.kind(this) !== 1) illegalElement(); return $.attr(this, 'class') || ''; }
  set className(v) { checkElementReceiver(this); setStringAttribute(this, 'class', v); }
  get slot() { checkElementReceiver(this); return $.attr(this, 'slot') || ''; }
  set slot(v) { checkElementReceiver(this); setStringAttribute(this, 'slot', v); }
  hasAttributes() { checkElementReceiver(this); return $.attrNames(this).length > 0; }
  get attributes() { checkElementReceiver(this); const c = this[CACHE]; return (c && c.attributes) || cached(this, 'attributes', () => attributeMap(this)); }
  getAttributeNames() { if ($.kind(this) !== 1) illegalElement(); return $.attrNames(this); }
  getAttribute(n) {
    if ($.kind(this) !== 1) illegalElement();
    if (n === undefined) needCount(1, $.argumentCount(), "'getAttribute' on 'Element'");
    return $.attr(this, attrLookupName(this, n));
  }
  getAttributeNS(ns, n) { checkElementReceiver(this); if (n === undefined) needCount(2, $.argumentCount(), "'getAttributeNS' on 'Element'"); const x = findAttrNS(this, nsArg(ns), str(n)); return x ? x.value : null; }
  setAttribute(n, v) {
    checkElementReceiver(this);
    if (v === undefined) needCount(2, $.argumentCount(), "'setAttribute' on 'Element'");
    n = str(n);
    if (typeof v !== 'string') v = K.typesNeeded || K.realms ? K.typeOrText(v) : str(v);
    if (!okAttrName(n)) badChar(`Failed to execute 'setAttribute' on 'Element': '${n}' is not a valid attribute name.`);
    if (htmlNames(this)) n = lc(n);
    if (K.typesNeeded || K.typedName(n)) v = K.attrText(this, n, null, v);
    else if (typeof v !== 'string') v = str(v);
    setStringAttribute(this, n, v);
  }
  setAttributeNS(ns, n, v) {
    checkElementReceiver(this);
    need(3, arguments, "'setAttributeNS' on 'Element'");
    ns = nsArg(ns);
    n = str(n);
    v = K.typesNeeded || K.realms ? K.typeOrText(v) : str(v);
    const [uri, , local] = extract(ns, n, false);
    if (K.typesNeeded || K.realms) v = K.attrText(this, local, uri, v);
    const x = findAttrNS(this, uri, local);
    putAttr(this, x || { name: n, local, i: attrNs(uri), ns: uri }, v);
  }
  removeAttribute(n) { checkElementReceiver(this); if (n === undefined) needCount(1, $.argumentCount(), "'removeAttribute' on 'Element'"); n = attrLookupName(this, n); if ($.attr(this, n) === null) return; dropAttr(this, findAttr(this, n)); }
  removeAttributeNS(ns, n) { checkElementReceiver(this); need(2, arguments, "'removeAttributeNS' on 'Element'"); const x = findAttrNS(this, nsArg(ns), str(n)); if (x) dropAttr(this, x); }
  toggleAttribute(n, force = undefined) {
    checkElementReceiver(this);
    need(1, arguments, "'toggleAttribute' on 'Element'");
    n = str(n);
    if (!okAttrName(n)) badChar(`Failed to execute 'toggleAttribute' on 'Element': '${n}' is not a valid attribute name.`);
    if (this.hasAttribute(n)) { if (force !== undefined && force) return true; this.removeAttribute(n); return false; }
    if (force !== undefined && !force) return false;
    if (K.typesNeeded) setStringAttribute(this, htmlNames(this) ? lc(n) : n, '');
    else this.setAttribute(n, '');
    return true;
  }
  hasAttribute(n) {
    if ($.kind(this) !== 1) illegalElement();
    if (n === undefined) needCount(1, $.argumentCount(), "'hasAttribute' on 'Element'");
    return $.attr(this, attrLookupName(this, n)) !== null;
  }
  hasAttributeNS(ns, n) { checkElementReceiver(this); if (n === undefined) needCount(2, $.argumentCount(), "'hasAttributeNS' on 'Element'"); return findAttrNS(this, nsArg(ns), str(n)) !== null; }
  getAttributeNode(n) { checkElementReceiver(this); if (n === undefined) needCount(1, $.argumentCount(), "'getAttributeNode' on 'Element'"); const x = findAttr(this, attrLookupName(this, n)); return x ? attrNode(this, x) : null; }
  getAttributeNodeNS(ns, n) { checkElementReceiver(this); need(2, arguments, "'getAttributeNodeNS' on 'Element'"); const x = findAttrNS(this, nsArg(ns), str(n)); return x ? attrNode(this, x) : null; }
  setAttributeNode(a) { checkElementReceiver(this); need(1, arguments, "'setAttributeNode' on 'Element'"); return setAttrNode(this, a); }
  setAttributeNodeNS(a) { checkElementReceiver(this); need(1, arguments, "'setAttributeNodeNS' on 'Element'"); return setAttrNode(this, a); }
  removeAttributeNode(a) { checkElementReceiver(this); need(1, arguments, "'removeAttributeNode' on 'Element'"); isAttr(a, 'removeAttributeNode'); const x = a[AOWNER] === this && findAttrNS(this, a.namespaceURI, a.localName); if (!x) fail('NotFoundError', "Failed to execute 'removeAttributeNode' on 'Element': The node provided is owned by another element."); dropAttr(this, x); return a; }
  attachShadow(init) {
    need(1, arguments, "'attachShadow' on 'Element'");
    init = init || {};
    const mode = str(init.mode), slots = init.slotAssignment === undefined ? 'named' : str(init.slotAssignment);
    if (mode !== 'open' && mode !== 'closed') throw new TypeError(`Failed to execute 'attachShadow' on 'Element': Failed to read the 'mode' property from 'ShadowRootInit': The provided value '${mode}' is not a valid enum value of type ShadowRootMode.`);
    if (slots !== 'named' && slots !== 'manual') throw new TypeError("Failed to execute 'attachShadow' on 'Element': The provided value is not a valid enum value of type SlotAssignmentMode.");
    const n = $.name(this);
    if (!canHost(this)) fail('NotSupportedError', "Failed to execute 'attachShadow' on 'Element': This element does not support attachShadow");
    const def = registryFor(this)?.[CE_DATA].defs.get(customName(this));
    if (def && def.noShadow) fail('NotSupportedError', "Failed to execute 'attachShadow' on 'Element': attachShadow() is disabled for this element.");
    const was = $.shadow(this, false);
    if (was) {
      if (!was[SROOT].declared || this[SMODE] !== mode) fail('NotSupportedError', "Failed to execute 'attachShadow' on 'Element': Shadow root cannot be created on a host which already hosts a shadow tree.");
      was[SROOT].declared = false;
      for (const c of $.kids(was, false)) removeNode(c);
      return was;
    }
    const registry = init.customElementRegistry;
    if (registry !== undefined) checkRegistry(registry, docOf(this));
    // Its internals don't show what the element had before it was a custom one.
    return makeShadow(this, mode, { registry, early: !this[UP] && !this[CE_UPGRADING], delegatesFocus: !!init.delegatesFocus, slotAssignment: slots, clonable: !!init.clonable, serializable: !!init.serializable, referenceTarget: init.referenceTarget === undefined || init.referenceTarget === null ? null : str(init.referenceTarget) });
  }
  get shadowRoot() { checkElementReceiver(this); if (!K.shadows && !treeState.anyShadows) return null; const r = $.shadow(this, false); return r && this[SMODE] !== 'closed' ? r : null; }
  closest(s) { if (s === undefined) needCount(1, $.argumentCount(), "'closest' on 'Element'"); const r = $.closest(this, str(s), quirky(this)); if (r === undefined) fail('SyntaxError', `Failed to execute 'closest' on 'Element': '${s}' is not a valid selector.`); return r; }
  matches(s) { if (s === undefined) needCount(1, $.argumentCount(), "'matches' on 'Element'"); const r = $.matches(this, str(s), quirky(this)); if (r === undefined) fail('SyntaxError', `Failed to execute 'matches' on 'Element': '${s}' is not a valid selector.`); return r; }
  webkitMatchesSelector(s) { need(1, arguments, "'webkitMatchesSelector' on 'Element'"); return this.matches(s); }
  getElementsByTagName(n) { checkElementReceiver(this); if (n === undefined) needCount(1, $.argumentCount(), "'getElementsByTagName' on 'Element'"); return byTag(this, n); }
  getElementsByTagNameNS(ns, n) { checkElementReceiver(this); need(2, arguments, "'getElementsByTagNameNS' on 'Element'"); return byTagNS(this, ns, n); }
  getElementsByClassName(n) { checkElementReceiver(this); if (n === undefined) needCount(1, $.argumentCount(), "'getElementsByClassName' on 'Element'"); return byClass(this, n); }
  insertAdjacentElement(where, el) { need(2, arguments, "'insertAdjacentElement' on 'Element'"); if (!$.isNode(el) || $.kind(el) !== 1) throw new TypeError("Failed to execute 'insertAdjacentElement' on 'Element': parameter 2 is not of type 'Element'."); return adjacent(this, where, el, 'insertAdjacentElement'); }
  insertAdjacentText(where, t) { need(2, arguments, "'insertAdjacentText' on 'Element'"); adjacent(this, where, textIn(docOf(this), str(t)), 'insertAdjacentText'); }
  insertAdjacentHTML(where, html) {
    checkElementReceiver(this);
    need(2, arguments, "'insertAdjacentHTML' on 'Element'");
    where = str(where);
    html = K.typesNeeded ? K.compliant('TrustedHTML', html, 'Element insertAdjacentHTML') : str(html);
    const w = lc(where), outside = w === 'beforebegin' || w === 'afterend';
    if (!outside && w !== 'afterbegin' && w !== 'beforeend') adjacent(this, where, null, 'insertAdjacentHTML');
    let ctx = outside ? $.parent(this) : this;

    if (outside && (!ctx || $.kind(ctx) === 9)) fail('NoModificationAllowedError', "Failed to execute 'insertAdjacentHTML' on 'Element': The element has no parent.");
    if ($.kind(ctx) === 1 && $.name(ctx) === 'html' && $.ns(ctx) === 0) ctx = bodyFor(ctx);
    adjacent(this, w, fragmentFrom($.kind(ctx) === 1 ? ctx : bodyFor(ctx), html), 'insertAdjacentHTML');
  }
  get innerHTML() { return K.xmlDocs && isXML(docOf(this)) ? K.xmlOf(this, false) : $.html(this, false, htmlScripting(this)); }
  set innerHTML(v) { setHTML(this, this, v, 'Element innerHTML'); }
  get outerHTML() { return K.xmlDocs && isXML(docOf(this)) ? K.xmlOf(this, true) : $.html(this, true, htmlScripting(this)); }
  set outerHTML(v) {
    v = K.typesNeeded ? K.compliant('TrustedHTML', v === null ? '' : v, 'Element outerHTML') : v === null ? '' : str(v);
    const p = $.parent(this);
    if (!p) return;
    if ($.kind(p) === 9) fail('NoModificationAllowedError', "Failed to set the 'outerHTML' property on 'Element': This element's parent is of type '#document', which is not an element node.");
    const f = fragmentFrom($.kind(p) === 1 ? p : bodyFor(p), v);
    replaceNode(p, f, this);
  }
  getHTML(options = undefined) { checkElementReceiver(this); return htmlWith(this, options); }
  get assignedSlot() { return slotFor(this); }
  getBoundingClientRect() { K.motionCheck(); const r = cachedRect(this); return makeRect(r[0], r[1], r[2], r[3]); }
  getClientRects() { K.motionCheck(); return rectList($.rects(this)); }
  get clientWidth() { K.motionCheck(); const e = cachedMetrics(this); return Math.round(e[0][0] / e[1]); }
  get clientHeight() { K.motionCheck(); const e = cachedMetrics(this); return Math.round(e[0][1] / e[1]); }
  get clientTop() { const e = cachedMetrics(this); return Math.round(e[0][2] / e[1]); }
  get clientLeft() { const e = cachedMetrics(this); return Math.round(e[0][3] / e[1]); }
  get scrollWidth() { K.motionCheck(); const e = cachedMetrics(this); return Math.round(e[0][4] / e[1]); }
  get scrollHeight() { K.motionCheck(); const e = cachedMetrics(this); return Math.round(e[0][5] / e[1]); }
  get scrollTop() { const e = cachedMetrics(this); return e[0][6] / e[1]; }
  set scrollTop(v) { const y = finiteScrollOffset(v), z = $.zoom(this); K.scroll(this, this.scrollLeft * z, y * z, null, 'auto', 0, 2); }
  get scrollLeft() { const e = cachedMetrics(this); return e[0][7] / e[1]; }
  set scrollLeft(v) { const x = finiteScrollOffset(v), z = $.zoom(this); K.scroll(this, x * z, this.scrollTop * z, null, 'auto', 0, 1); }
  scrollTo(...a) { if (!$.isNode(this) || $.kind(this) !== 1) return Promise.reject(new TypeError('Illegal invocation')); return K.scrolls(a, false, this); }
  scroll(...a) { if (!$.isNode(this) || $.kind(this) !== 1) return Promise.reject(new TypeError('Illegal invocation')); return K.scrolls(a, false, this); }
  scrollBy(...a) { if (!$.isNode(this) || $.kind(this) !== 1) return Promise.reject(new TypeError('Illegal invocation')); return K.scrolls(a, true, this); }
  scrollIntoView(opts = undefined) { if (!$.isNode(this) || $.kind(this) !== 1) return Promise.reject(new TypeError('Illegal invocation')); return K.reveal(this, opts) || Promise.resolve({interrupted:false}); }
  scrollIntoViewIfNeeded() { K.reveal(this, { block: 'center', inline: 'center', ifNeeded: true }); }
  checkVisibility(o = undefined) {
    if (!$.connected(this) || $.locked(this, false) || !$.rects(this).length) return false;
    const checkOp = !!(o && (o.checkOpacity || o.opacityProperty));
    const checkVis = !!(o && (o.checkVisibilityCSS || o.visibilityProperty));
    const checkCVA = !!(o && o.contentVisibilityAuto);
    if (checkVis && $.style(this, 'visibility') !== 'visible') return false;
    if (checkOp && parseFloat($.style(this, 'opacity')) === 0) return false;
    for (let cur = this, first = true; cur; cur = flatUp(cur), first = false) {
      if ($.kind(cur) !== 1) continue;
      if (!first) {
        const cv = $.style(cur, 'content-visibility');
        if (cv === 'hidden') return false;
        if (checkCVA && cv === 'auto' && $.skipsContents(cur)) return false;
        if (checkOp && parseFloat($.style(cur, 'opacity')) === 0) return false;
      }
    }
    return true;
  }
  setPointerCapture(id) { need(1,arguments,'setPointerCapture'); K.capturePointer(this,toLong(id),'set'); }
  releasePointerCapture(id) { need(1,arguments,'releasePointerCapture'); K.capturePointer(this,toLong(id),'release'); }
  hasPointerCapture(id) { need(1,arguments,'hasPointerCapture'); return K.capturePointer(this,toLong(id),'has'); }
  get currentCSSZoom() { return !$.connected(this) || !$.rects(this).length ? 1 : $.zoom(this); }
  computedStyleMap() { return cached(this, 'computed', () => computedMap(this)); }
}
tokens(Element, 'classList', 'class');
tokens(Element, 'part', 'part');
// Pseudo-element identity belongs to the originating element, even while
// a style change removes its generated box from the display list.
const PSEUDOS = $.symbol('pseudo elements'), PSEUDO = $.symbol('pseudo');
class CSSPseudoElement {
  constructor() { illegal(); }
  get type() { return this[PSEUDO].type; }
  get element() { return this[PSEUDO].element; }
  get parent() { return this[PSEUDO].parent; }
  get selectorText() { return this[PSEUDO].text; }
  pseudo(type) { return getPseudo(this,str(type)); }
}
tag(CSSPseudoElement,'CSSPseudoElement');
Object.defineProperty(CSSPseudoElement.prototype, 'selectorText', { enumerable: true });
const pseudoIn = (parent, element, text) => {
  const by = parent[PSEUDOS] || hide(parent, PSEUDOS, new Map());
  let p = by.get(text);
  if (!p) {
    p = Object.create(CSSPseudoElement.prototype);
    hide(p, PSEUDO, { type: text.replace(/\(.*/s, ''), element, parent, text });
    by.set(text, p);
  }
  return p;
};
const PSEUDO_TEXT = /^(?::(?:before|after)|::(?:before|after|marker|backdrop|scroll-marker|scroll-button\(\s*(?:up|down|left|right|(?:block|inline)-(?:start|end))\s*\)))$/;
// What a part of a view transition is in.
const vtPath = (part, name) => part === '' ? [''] : part === 'group' ? ['', 'group'] : part === 'image-pair' || part === 'group-children' ? ['', 'group', part] : ['', 'group', 'image-pair', part];
const getPseudo = (parent, name) => {
  const element = parent instanceof CSSPseudoElement ? parent.element : parent;
  name = name.trim();
  const vt = name.startsWith('::') && vtParse(name);
  if (vt) {
    let p = element, under = parent === element;
    for (const part of vtPath(...vt)) {
      p = pseudoIn(p, element, '::view-transition' + (part && `-${part}(${G.CSS.escape(vt[1])})`));
      if (p === parent && part !== vt[0]) under = true;
    }
    return under ? p : null;
  }
  const text = lc(name);
  if (!PSEUDO_TEXT.test(text)) return null;
  if (parent !== element && !(text === '::marker' && (parent.type === '::before' || parent.type === '::after'))) return null;
  return pseudoIn(parent, element, (text[1] === ':' ? text : ':' + text).replace(/\s/g, ''));
};
// The pseudo-element that one of the nodes the browser has for them stands for.
const WAYS = ['up', 'down', 'left', 'right'];
const logicalWay = (el, way) => {
  const css = G.getComputedStyle(el), mode = css.writingMode, across = way > 1, end = way === 1 || way === 3;
  const down = mode.startsWith('vertical') || mode.startsWith('sideways');
  if (across === down) return 'block-' + (end !== (mode === 'vertical-rl' || mode === 'sideways-rl') ? 'end' : 'start');
  return 'inline-' + (end !== ((css.direction === 'rtl') !== (mode === 'sideways-lr')) ? 'end' : 'start');
};
const physicalWay = (el, way) => { const i = WAYS.indexOf(way); return i >= 0 ? i : [0, 1, 2, 3].find(w => logicalWay(el, w) === way); };
const partText = n => {
  const info = $.partInfo(n);
  if (!info) return null;
  return info[0] === PART_BUTTON ? `::scroll-button(${logicalWay($.parent(n), info[1])})` : info[0] === PART_GROUP ? '::scroll-marker-group' : info[0] === PART_COLUMN ? '::column::scroll-marker' : '::scroll-marker';
};
const partPseudo = n => { const text = n && partText(n); return text ? getPseudo($.parent(n), text) : null; };
// Where a pseudo-element, or an element, has its boxes: a node and the number
// that the engine knows it by.
const HIT_PARTS = ['', '::before', '::after', '::marker', '', '', '', '', '::before::marker', '::after::marker', '::backdrop'];
const pseudoAt = (el, hit) => {
  let p = el;
  for (const text of HIT_PARTS[hit].match(/::[a-z]+/g) || []) p = getPseudo(p, text);
  return p === el ? null : p;
};
const pseudoPlace = p => {
  if (!(p instanceof CSSPseudoElement)) return [p, 0];
  const { element: el, parent, text, type } = p[PSEUDO];
  if (type.startsWith('::view-transition')) return [vtNode(el, text), 0];
  if (type === '::scroll-button') {
    const way = physicalWay(el, text.slice(16, -1));
    return [$.scrollParts().find(b => $.parent(b) === el && $.partInfo(b)?.[0] === PART_BUTTON && $.partInfo(b)[1] === way), 0];
  }
  if (type === '::scroll-marker') {
    for (const g of $.scrollParts()) for (const m of $.partInfo(g)?.[0] === PART_GROUP ? $.scrollParts(g) : []) if ($.parent(m) === el && $.partInfo(m)[0] !== PART_COLUMN) return [m, 0];
    return [null, 0];
  }
  return [el, HIT_PARTS.indexOf((parent === el ? '' : parent[PSEUDO].text) + text)];
};
mixin(Element,{pseudo(type) {
  need(1,arguments,"'pseudo' on 'Element'");
  return getPseudo(this,str(type));
}});
mixParentNode(Element, 1);
mixin(Element, ChildNode);
mixSiblings(Element);
tag(Element, 'Element');
unscopable(Element, ...CHILD, ...PARENT, 'slot');
const imgCoState = x => (x === null ? 0 : lc(x) === 'use-credentials' ? 2 : 1);
const IMG_RP_RE = /^(no-referrer|no-referrer-when-downgrade|same-origin|origin|strict-origin|origin-when-cross-origin|strict-origin-when-cross-origin|unsafe-url)$/i;
const imgRpState = x => (x !== null && IMG_RP_RE.test(x) ? lc(x) : '');
const attrChangedSpecial = (el, t, n, old, v, ns) => {
  if ((t === 'animate' || t === 'animateMotion' || t === 'animateTransform' || t === 'set') && $.ns(el) === 1 && $.connected(el)) svgMount(el);
  if (t === 'style' && n === 'type' && !ns && $.ns(el) === 1 && $.connected(el)) K.style(el);
  if (K.svgObject && t === 'svg' && !ns && (n === 'width' || n === 'height' || n === 'viewBox' || n === 'style') && el === document.documentElement) K.sendIntrinsic();
  if ((t === 'image' || t === 'feImage' || t === 'script') && $.ns(el) === 1) {
    const xlink = ns === NS[4] && n === 'href' || !ns && n === 'xlink:href';
    if ((!ns && n === 'href') || (xlink && !findAttrNS(el, null, 'href'))) {
      if (t !== 'script') K.image(el, true);
      else if (v !== null) K.script(el);
    }
  }
  if (!ns) {
    if (t === 'input' && (n === 'src' || n === 'type') && lc($.attr(el, 'type') || '') === 'image') K.image(el, true);
    if (t === 'input' && n === 'type') K.typeChanged(el, old, v);
    else if (t === 'input' && n === 'value' && old !== v && inputType($.attr(el, 'type')) === 'password') K.clearControlUndo(el);
    else if (t === 'input' && n === 'multiple') K.multipleChanged(el);
    else if (t === 'input' && n === 'checked') { const s = $.state(el); if (!(s & 2)) $.setState(el, v === null ? s & ~1 : s | 1); }
    else if (t === 'option' && n === 'selected') { const s = $.state(el); if (!(s & 8) && (v === null) === !!(s & 4)) { $.setState(el, s ^ 4); K.optionMarked(el); } }
    else if ((t === 'option' || t === 'optgroup') && n === 'disabled') K.optionEnabled(el);
    else if (t === 'select' && (n === 'multiple' || n === 'size')) { if (n === 'multiple' && old === null && v !== null) K.selectWidened(el); K.selectChanged(el, n === 'multiple' && v === null); }
    else if (t === 'img' && (n === 'src' || n === 'srcset' || n === 'sizes' || n === 'crossorigin' || n === 'referrerpolicy')) {
      const relevant = n === 'src' || n === 'srcset' || n === 'sizes'
        || (n === 'crossorigin' && imgCoState(old) !== imgCoState(v))
        || (n === 'referrerpolicy' && imgRpState(old) !== imgRpState(v));
      if (relevant) K.image(el, true);
    }
    else if (t === 'img' && n === 'loading') K.imageDue(el);
    else if (t === 'source' && (n === 'srcset' || n === 'sizes' || n === 'media' || n === 'type')) { const p = $.parent(el); if (p && $.kind(p) === 1 && $.name(p) === 'picture') for (let c = $.next(el); c; c = $.next(c)) if ($.kind(c) === 1 && $.name(c) === 'img') K.image(c, true); }
    else if (t === 'track' && n === 'src') loadTrackElement(el, true);
    else if ((t === 'audio' || t === 'video') && n === 'src') { if (v !== null) K.loadMedia(el); }
    else if (t === 'video' && n === 'poster') { K.image(el, true); if (!v) K.posterGone(el); }
    else if ((t === 'audio' || t === 'video') && n === 'loading') K.mediaDue(el);
    else if ((t === 'audio' || t === 'video') && n === 'controls') { if (v !== null) K.controlsShown(el); }
    else if ((t === 'audio' || t === 'video') && n === 'muted') K.mutedChanged(el);
    else if (t === 'video' && n === 'disablepictureinpicture' && v !== null) K.pipLeaves(el);
    else if ((t === 'iframe' || t === 'frame') && (n === 'src' || n === 'srcdoc')) K.frameChanged(el);
    else if (t === 'object' && (n === 'data' || n === 'type')) K.objectChanged(el);
    else if (t === 'embed' && (n === 'src' || n === 'type')) { $.touch(); if (K.isEmbedFrame(el) || K.frameKey(el)) K.frameChanged(el); else K.image(el, true); }
    else if (t === 'iframe' && n === 'loading') K.frameDue(el);
    else if (t === 'iframe' && n === 'sandbox') K.sandboxChanged(el);
    else if (t === 'iframe' && (n === 'allow' || n === 'allowfullscreen')) K.allowChanged(el);
    else if (t === 'iframe' && n === 'csp') K.cspChanged(el);
    else if (t === 'form' && (n === 'toolname' || n === 'tooldescription')) K.formToolTouched?.();
    else if (t === 'meta' && (n === 'content' || n === 'http-equiv' || n === 'name')) K.meta(el);
    else if (t === 'canvas' && (n === 'width' || n === 'height')) K.canvasSized(el);
    else if (t === 'script' && n === 'async' && v !== null && $.ns(el) === 0) hide(el, FORCE_ASYNC, false);
    else if (t === 'script' && n === 'src' && v !== null && $.ns(el) === 0) K.script(el);
    else if (t === 'link' && (n === 'href' || n === 'rel' || n === 'disabled' || n === 'as')) K.link(el);
    else if (n === 'open') { if (t === 'dialog') { if ((old === null) !== (v === null)) K.dialogChanged(el, v); } else if (t === 'details' && (old === null) !== (v === null)) K.detailsToggled(el, v !== null); }
    else if (n === 'name' && t === 'details' && v && $.attr(el, 'open') !== null && $.ns(el) === 0) oneOpen([el]);
    if (n === 'inert' && v !== null) K.inertChanged();
    if (n === 'popover' && $.ns(el) === 0) K.popoverChanged(el, old, v);
    if (K.shadows) { if (n === 'slot') { const p = $.parent(el), sr = p && $.kind(p) === 1 ? $.shadow(p, false) : null; if (sr) assignSlots(sr); } else if (n === 'name' && t === 'slot') assignSlots($.root(el)); }
    if ((t === 'input' || t === 'textarea' || t === 'select') &&
        /^(type|value|checked|required|disabled|readonly|multiple|pattern|min|max|step|minlength|maxlength|name|form|size)$/.test(n)) {
      K.constraintChanged(el);
      if (t === 'input' && (n === 'name' || n === 'form')) K.radioRegrouped(el);
    }
    // setting an inline handler's attribute replaces the handler
    if (n.charCodeAt(0) === 111 && n.charCodeAt(1) === 110 && `on${n.slice(2)}` in el) {
      const type = n.slice(2), win = (t === 'body' || t === 'frameset') && BODY_EVENTS.has(type) ? G : el, h = win[HAND];
      if (h && type in h) delete h[type];
      if (win !== el && el !== G.document.body) (h || hide(win, HAND, {}))[type] = v === null ? null : inlineHandler(el, type);
      const arr = v === null ? win[LIST] && win[LIST].get(type) : listOf(win, type);
      if (arr) {
        let idx = -1;
        for (let i = 0; i < arr.length; i++) if (arr[i].handler) { idx = i; break; }
        if (v === null) { if (idx >= 0) { arr[idx].gone = true; arr.splice(idx, 1); } }
        else if (idx < 0) arr.push({ handler: true, capture: false });
      }
    }
  }
};
const attrChanged = (el, n, old, v, ns, own) => {
  if (K.attrGuard && !ns && !own && v !== null && (n === 'style' || n.startsWith('on'))) K.attrGuard(el, n, v);
  if (!ns && n.charCodeAt(0) === 97 && n.startsWith('aria-') && el[ARIA_REFS]) delete el[ARIA_REFS][n];
  if (!ns && (n === 'popovertarget' || n === 'commandfor') && el[AIM]) delete el[AIM][n];
  if (treeState.editLog && !ns && old !== v && inEdit(el)) treeState.editLog.changes.push({ target: el, name: n, old, value: v });
  if (observers.length) record('attributes', el, { name: n, ns, old });
  const t = $.name(el);
  // Keep attr_follow in ks_web.goose in sync: only what it names has a
  // follow-up there.
  if (ns || $.followed(el, n)) attrChangedSpecial(el, t, n, old, v, ns);
  const def = el[UP];
  const observed = def && def.observed.includes(n);
  const recalc = treeState.faceReactions && !ns && old !== v && (n === 'form' || n === 'disabled' || n === 'id');
  if (recalc) {
    const batch = [];
    if (observed) ceQueue(batch, el, 'attributeChangedCallback', [n, old, v, null]);
    ceFormState(batch, el);
    if (n === 'disabled') ceFieldset(batch, el);
    if (n === 'id') {
      const root = $.root(el);
      ceRetarget(batch, root, old);
      ceRetarget(batch, root, v);
    }
    ceFlush(batch);
  } else if (observed) ceCallback(el, 'attributeChangedCallback', n, old, v, ns === undefined ? null : ns);
};

// --------------------------------------------------------------- shadows
const ASSIGNED = $.symbol('assigned'), MANUAL = $.symbol('manual');
const makeShadow = (host, mode, options) => {
  domWatch[20] = true; K.shadows = treeState.anyShadows = true;
  if (options.clonable) treeState.cloneShadows = true;
  hide(host, SMODE, mode);
  const s = $.shadow(host, true, mode === 'closed');
  hide(s, SROOT, options);
  if (options.referenceTarget != null) K.retargets = true;
  if (options.slotAssignment === 'manual') $.setSlotMode(s, true);
  const d = docOf(host), registry = options.registry === undefined ? documentRegistry(d) : options.registry;
  if (registry !== globalRegistry(d)) setRegistry(s, registry);
  return s;
};
const isSlot = n => $.kind(n) === 1 && $.name(n) === 'slot' && $.ns(n) === 0;
// The slot a node of a shadow host is shown in.
const slotOf = n => {
  const p = $.parent(n), sr = p && $.kind(p) === 1 && ($.kind(n) === 1 || $.kind(n) === 3) ? $.shadow(p, false) : null;
  if (!sr) return null;
  if (sr[SROOT] && sr[SROOT].slotAssignment === 'manual') {
    const slot = n[INSLOT];
    return slot && $.root(slot) === sr ? slot : null;
  }
  const name = $.kind(n) === 1 ? $.attr(n, 'slot') || '' : '';
  for (const s of $.query(sr, 'slot', true)) if ($.ns(s) === 0 && ($.attr(s, 'name') || '') === name) return s;
  return null;
};
const slotFor = (n, any) => { const s = slotOf(n); return s && (any || $.hostOf($.root(s))[SMODE] !== 'closed') ? s : null; };
if (K._prejit) K._prejit.push(slotOf, docOf, htmlNames, isSlot, isXML, nextElement,
  setStringAttribute, checkElementReceiver, Element.prototype.setAttribute,
  Object.getOwnPropertyDescriptor(Node.prototype, 'textContent').get,
  Object.getOwnPropertyDescriptor(Node.prototype, 'nodeValue').get);
// A slot's nodes.
const slotted = s => { const r = $.root(s), host = isRoot(r) ? $.hostOf(r) : null; if (!host) return []; if (r[SROOT] && r[SROOT].slotAssignment === 'manual') return (s[MANUAL] || []).filter(n => $.parent(n) === host); return $.kids(host, false).filter(n => slotOf(n) === s); };
const flattened = s => { const r = $.root(s); if (!isRoot(r)) return []; let l = slotted(s); if (!l.length) l = $.kids(s, false).filter(n => $.kind(n) === 1 || $.kind(n) === 3); const out = []; for (const n of l) if (isSlot(n) && isRoot($.root(n))) out.push(...flattened(n)); else out.push(n); return out; };
const signalSlot = s => { slotsSignalled.add(s); queueObservers(); };
// Work out again which nodes each slot of a tree shows.
const assignSlots = (root, changed = null) => {
  const all = $.query(root, 'slot', true);
  if (isSlot(root)) all.unshift(root);
  for (const s of all) {
    const now = slotted(s), was = s[ASSIGNED] || [];
    if (s === changed || now.length !== was.length || now.some((n, i) => n !== was[i])) {
      hide(s, ASSIGNED, now);
      signalSlot(s);
    }
  }
};
const slotsAfterInsert = (parent, list) => {
  const sr = $.kind(parent) === 1 ? $.shadow(parent, false) : null, r = $.root(parent);
  if (sr) assignSlots(sr);
  if (isRoot(r)) {
    if (isSlot(parent) && !slotted(parent).length) signalSlot(parent);
    if (list.some(n => $.kind(n) === 1 && (isSlot(n) || $.query(n, 'slot', false)))) assignSlots(r);
  }
};
const slotsAfterRemove = (parent, node, slot) => {
  const r = $.root(parent);
  if (slot) assignSlots($.root(slot));
  if (isRoot(r) && isSlot(parent) && !slotted(parent).length) signalSlot(parent);
  if ($.kind(node) === 1 && (isSlot(node) || $.query(node, 'slot', false))) { if (isRoot(r)) assignSlots(r); assignSlots(node); }
};

// ------------------------------------------------------- custom elements
const CE_DATA = $.symbol('custom element definitions'), CE_REG = $.symbol('registry');
const reservedNames = new Set(['annotation-xml','color-profile','font-face','font-face-src',
  'font-face-uri','font-face-format','font-face-name','missing-glyph']);
const ceValid = name => /^[a-z]/.test(name) && name.includes('-') &&
  !/[A-Z]/.test(name) && okElementName(name) && !reservedNames.has(name);
const ceInvalid = name => new DOMException(`"${name}" is not a valid custom element name`, 'SyntaxError');
const ceStrings = seq => {
  if (seq === undefined) return [];
  if (seq === null || typeof seq !== 'object' && typeof seq !== 'function') throw new TypeError('Expected a sequence of strings');
  const list = [];
  for (const v of seq) list.push(str(v));
  return list;
};
// The upgrade candidates are a snapshot in shadow-including tree order.
const watchCustom = () => customs.size || treeState.anyCustom > 0;
const customTree = root => {
  if (!K.shadows && !treeState.anyShadows) {
    const kind = $.kind(root);
    if (kind === 1) return $.first(root) ? inclusive(root) : [root];
    return kind === 9 || kind === 11 ? $.query(root, '*', true) : [];
  }
  return $.shadowTree(root);
};
// Each element, and each shadow root, has a custom element registry from the
// start. Three kinds are kept apart:
// - the one of the window that its document is in, or none if there is no
//   window. Nothing is noted for it, so that it changes with the document;
// - one that a page made. The node keeps it wherever it goes (CE_REG);
// - none, in a document that has one. $.noRegistry tells: with 1 an element
//   gets one again when it moves to another document, with 2 it never does.
// The parser hands both on to what it makes, and 3 for one that a page made.
const globalRegistry = d => (d === G.document ? defaultRegistry : d.defaultView?.customElements || null);
const documentRegistry = d => d[CE_REG] || globalRegistry(d);
const checkRegistry = (registry, d) => {
  if (registry !== null && !registry?.[CE_DATA]) throw new TypeError('Expected a custom element registry');
  if (registry && registry[CE_DATA].global && registry !== globalRegistry(d)) fail('NotSupportedError', 'A global registry belongs to its own document');
};
const setRegistry = (node, registry, keep = false) => {
  const own = globalRegistry(docOf(node));
  K.scoped = true;
  if (K.domWatch) K.domWatch[26] = true;
  if (registry && registry !== own) { hide(node, CE_REG, registry); registryUsedIn(registry, docOf(node)); }
  else if (node[CE_REG]) delete node[CE_REG];
  const none = node[CE_REG] ? 3 : registry === null && (keep || own) ? (keep ? 2 : 1) : 0;
  if (none || $.noRegistry(node)) $.noRegistry(node, none);
};
const registryFor = el => {
  if (el[CE_REG]) return el[CE_REG];
  const none = $.noRegistry(el);
  if (none !== 3) return none ? null : globalRegistry(docOf(el));
  // The parser made it, in a place with a registry of the page's.
  let p = $.parent(el);
  while (p && !p[CE_REG]) p = $.parent(p);
  if (p) setRegistry(el, p[CE_REG]);
  return el[CE_REG] || null;
};
// Might any node have another registry than its window's?
const mixedRegistries = () => K.scoped || K.realms || $.noRegistry();
// The documents that a registry of a page has elements in, in the order they
// came: a definition goes through them in this order.
const registryUsedIn = (registry, d) => {
  const docs = registry[CE_DATA].docs;
  if (!docs.some(w => w.deref() === d)) docs.push(new WeakRef(d));
};
// A node with all under it has got to document `d`.
const adoptRegistries = (node, d) => {
  if (!mixedRegistries()) return;
  const roots = [];
  for (const el of customTree(node)) {
    if (el[CE_REG]) registryUsedIn(el[CE_REG], d);
    else if ($.noRegistry(el) === 1) {
      const p = el === node ? null : $.parent(el);
      if (!p || registryFor(p)) $.noRegistry(el, 0);
    }
    const shadow = $.shadow(el, false);
    if (shadow?.[CE_REG]) registryUsedIn(shadow[CE_REG], d);
    else if (shadow && $.noRegistry(shadow)) roots.push(shadow);
  }
  // A shadow root gets one again as well, but what is in it doesn't.
  for (const s of roots) $.noRegistry(s, 0);
};
// What was parsed for a place with this registry has it too, but for what
// the markup itself says has none. The parser knows only of none (`before`).
const registryBefore = (f, registry, d) => { if (!registry && globalRegistry(d)) $.noRegistry(f, 1); };
const registryAfter = (f, registry, d) => {
  if (registry && registry !== globalRegistry(d)) for (const n of $.query(f, '*', true)) if (!$.noRegistry(n) && !n[CE_REG]) setRegistry(n, registry);
};
// A DOM operation enqueues all of its reactions before invoking them.
// Reentering on a different element drains that element's older callbacks
// first. The queue stays on the element even across same-origin documents.
const CE_QUEUE = $.symbol('pending element reactions'), CE_UPGRADING = $.symbol('current upgrade definition');
const ceQueue = (batch, el, method, args = []) => {
  const cb = method && el[UP]?.[method];
  if (method && !cb) return;
  const list = el[CE_QUEUE] || hide(el, CE_QUEUE, []);
  list.push([cb,args]);
  batch.push(el);
};
const ceRunOne = (cb, el, args) => { try { Reflect.apply(cb, el, args); } catch (e) { report(e); } };
const ceFlush = batch => {
  for (let i = 0; i < batch.length; i++) {
    const el = batch[i];
    const list = el[CE_QUEUE];
    if (list) {
      while (list.length) {
        const item = list.shift();
        const cb = item[0];
        if (cb) ceRunOne(cb, el, item[1]);
        else if (el[UP] === undefined) upgrade(el, $.connected(el));
      }
      delete el[CE_QUEUE];
    }
  }
};
const ceCallback = (el,method,...args) => {
  if (!el[UP]?.[method]) return;
  const batch = [];
  ceQueue(batch,el,method,args);
  ceFlush(batch);
};
// Cache only states with a registered reaction. A detached component
// starts with no owner and enabled; its disabled state can still change
// under a detached fieldset. Compare before flushing so reentry sees the
// new state, and append to the same per-element queue as connection events.
const CE_FORM = $.symbol('last custom element form owner');
const CE_DISABLED = $.symbol('last custom element disabled state');
// Index only connected custom elements that observe an explicit form ID.
// Mutating an ID can then recheck its subscribers, not the whole document.
const CE_FORM_REG = $.symbol('custom element explicit form subscription');
const CE_FORM_IDS = $.symbol('custom element explicit form IDs in tree');
const ceTrackFormId = el => {
  const id = $.connected(el) ? $.attr(el, 'form') : null;
  const root = id ? $.root(el) : null, old = el[CE_FORM_REG];
  if (old && old.root === root && old.id === id) return;
  if (old) {
    const ids = old.root[CE_FORM_IDS], set = ids.get(old.id);
    set.delete(el);
    if (!set.size) ids.delete(old.id);
    delete el[CE_FORM_REG];
  }
  if (root) {
    const ids = root[CE_FORM_IDS] || hide(root, CE_FORM_IDS, new Map());
    let set = ids.get(id);
    if (!set) ids.set(id, set = new Set());
    set.add(el);
    hide(el, CE_FORM_REG, {root,id});
  }
};
const ceRetarget = (batch, root, id) => {
  if (!id) return;
  const set = root[CE_FORM_IDS]?.get(id);
  if (set) for (const el of [...set]) ceFormState(batch, el);
};
const ceRetargetSubtree = (batch, root, node) => {
  if (!root[CE_FORM_IDS]?.size || $.kind(node) !== 1) return;
  const ids = new Set(), own = $.attr(node, 'id');
  if (own) ids.add(own);
  if ($.first(node)) for (const child of $.query(node, '[id]', true)) ids.add($.attr(child, 'id'));
  for (const id of ids) ceRetarget(batch, root, id);
};
const ceFormState = (batch, el) => {
  const d = el[UP];
  if (!d?.formAssociated) return;
  if (d.formAssociatedCallback) {
    ceTrackFormId(el);
    const owner = formOf(el) ?? null;
    if (owner !== (el[CE_FORM] ?? null)) {
      hide(el, CE_FORM, owner);
      ceQueue(batch, el, 'formAssociatedCallback', [owner]);
    }
  }
  if (d.formDisabledCallback) {
    const disabled = !!$.disabled(el);
    if (disabled !== !!el[CE_DISABLED]) {
      hide(el, CE_DISABLED, disabled);
      ceQueue(batch, el, 'formDisabledCallback', [disabled]);
    }
  }
};
const isFormLegend = el => $.kind(el) === 1 && $.ns(el) === 0 && $.name(el) === 'legend';
const ceFieldset = (batch, el) => {
  if (!el || $.kind(el) !== 1 || $.ns(el) !== 0 || $.name(el) !== 'fieldset') return;
  // Disabled fieldsets do not cross shadow roots.
  for (const child of $.query(el, '*', true)) ceFormState(batch, child);
};
const disconnectCustom = (node, batch, moving) => {
  const reactions = batch || [];
  for (const el of customTree(node)) {
    if (!moving || !el[UP]?.connectedMoveCallback) ceQueue(reactions, el, 'disconnectedCallback');
    if (!moving && treeState.faceReactions) ceFormState(reactions, el);
  }
  if (!batch) ceFlush(reactions);
};
// The definitions whose constructors run, over all windows. The HTMLElement
// constructor finds the one for its class in it.
K.constructing = [];
const construct = def => {
  const list = K.constructing;
  list.push(def);
  try { return new def.ctor(); } finally { list.pop(); }
};
// For a name with a dash the bit says that the element is set up, for others
// that its `is` waits for a definition. :defined goes by it.
const CE_CUSTOM = 8192; // NS_CUSTOM
const setCustom = el => { const s = $.state(el); $.setState(el, $.name(el).includes('-') ? s | CE_CUSTOM : s & ~CE_CUSTOM); };
const upgrade = (el, connected, registry = registryFor(el)) => {
  if (el[UP] === false || $.ns(el) !== 0) return;
  if (!el[UP]) {
    const def = registry?.[CE_DATA]?.defs.get(customName(el));
    if (!def || def.tag !== $.name(el)) return;
    // Save the reactions before construction. Changes inside the constructor
    // cannot enqueue another upgrade or alter this list.
    const attrs = [];
    if (def.observed.length) for (const n of $.attrNames(el)) {
      if (def.observed.includes(n)) attrs.push([n, null, $.attr(el,n), null]);
    }
    hide(el, UP, false);
    hide(el, CE_UPGRADING, def);
    def.stack.push(el);
    try {
      if (def.noShadow && $.shadow(el, false)) fail('NotSupportedError', 'This element cannot have a shadow root');
      if (construct(def) !== el) throw new TypeError('A custom element upgrade must return the original element');
    } catch (e) {
      def.report(e);
      return;
    } finally { def.stack.pop(); delete el[CE_UPGRADING]; }
    hide(el, UP, def);
    setCustom(el);
    if (def.formAssociated) $.setState(el, $.state(el) | 64);
    const batch = [];
    for (const args of attrs) ceQueue(batch, el, 'attributeChangedCallback', args);
    if (connected) ceQueue(batch, el, 'connectedCallback');
    if (treeState.faceReactions) ceFormState(batch, el);
    ceFlush(batch);
  } else if (connected) {
    const batch = [];
    ceQueue(batch, el, 'connectedCallback');
    if (treeState.faceReactions) ceFormState(batch, el);
    ceFlush(batch);
  }
};
const mayBeCustom = el => el[UP] === undefined && ($.name(el).includes('-') || $.isName(el) !== null);
const upgradeTree = (root, registry = undefined) => {
  for (const el of customTree(root)) if (mayBeCustom(el) && (registry === undefined || registryFor(el) === registry)) upgrade(el, $.connected(el));
};
const checkCERegistry = r => {
  if (!r || !_hasOwn.call(r, CE_DATA)) throw new TypeError('Illegal invocation');
  return r[CE_DATA];
};
class CustomElementRegistry {
  constructor() {
    hide(this, CE_DATA, {defs:new Map(), ctors:new Map(), waiting:new Map(), running:false, global:false, docs:[]});
  }
  define(name, ctor, opts = undefined) {
    const data = checkCERegistry(this);
    need(2, arguments, "'define' on 'CustomElementRegistry'");
    name = str(name);
    if (!$.isConstructor(ctor)) throw new TypeError('The element constructor is not constructible');
    const extend = opts?.extends, is = extend === undefined ? null : name;
    const tag = is ? str(extend) : name;
    if (!ceValid(name)) throw ceInvalid(name);
    if (data.defs.has(name) || data.ctors.has(ctor)) fail('NotSupportedError', 'This name or constructor has already been registered');
    if (is && (ceValid(tag) || !tag || $.create(1, tag) instanceof G.HTMLUnknownElement)) fail('NotSupportedError', 'Expected a built-in HTML element');
    if (data.running) fail('NotSupportedError', 'A custom element definition is already in progress');
    const def = { name, tag, is, ctor, stack: [], registry: this, home: G.document,
      report: K.realms && $.callbackHook(ctor) || report };
    data.running = true;
    try {
      const proto = ctor.prototype;
      if (!proto || typeof proto !== 'object' && typeof proto !== 'function') throw new TypeError('A custom element must have an object prototype');
      def.proto = proto;
      const callback = key => {
        const cb = proto[key];
        if (cb !== undefined && typeof cb !== 'function') throw new TypeError(key+' must be callable');
        def[key] = cb;
      };
      for (const key of ['connectedCallback','disconnectedCallback','connectedMoveCallback','adoptedCallback','attributeChangedCallback']) callback(key);
      def.observed = def.attributeChangedCallback ? ceStrings(ctor.observedAttributes) : [];
      const disabled = ceStrings(ctor.disabledFeatures);
      def.noShadow = disabled.includes('shadow');
      def.noInternals = disabled.includes('internals');
      def.formAssociated = !!ctor.formAssociated;
      if (def.formAssociated) for (const key of ['formAssociatedCallback','formResetCallback','formDisabledCallback','formStateRestoreCallback']) callback(key);
    } finally { data.running = false; }
    data.defs.set(name, def);
    treeState.anyCustom = (treeState.anyCustom || 0) + 1;
    if (def.formAssociatedCallback || def.formDisabledCallback) {
      treeState.faceReactions = true;
      for (const dw of watches.doms) dw[5] = true;
    }
    data.ctors.set(ctor, def);
    if (this === defaultRegistry) {
      // Only a successful constructor installs the custom prototype.
      $.proto(name, HTMLElement.prototype);
    }
    const candidates = [];
    for (const d of data.global ? [G.document] : data.docs.map(w => w.deref())) if (d) {
      const all = K.shadows || treeState.anyShadows ? customTree(d) : $.query(d, '*', true);
      for (const el of all) if (el[UP] === undefined && $.name(el) === tag && customName(el) === name && registryFor(el) === this) candidates.push(el);
    }
    for (const el of candidates) if (el[UP] === undefined) upgrade(el, $.connected(el));
    const w = data.waiting.get(name);
    if (w) { data.waiting.delete(name); w.resolve(ctor); }
  }
  get(name) { const data = checkCERegistry(this); need(1, arguments, "'get' on 'CustomElementRegistry'"); return data.defs.get(str(name))?.ctor; }
  getName(ctor) {
    const data = checkCERegistry(this);
    if (typeof ctor !== 'function') throw new TypeError('Expected a constructor');
    return data.ctors.get(ctor)?.name ?? null;
  }
  whenDefined(name) {
    try {
      const data = checkCERegistry(this);
      need(1, arguments, "'whenDefined' on 'CustomElementRegistry'");
      name = str(name);
      if (!ceValid(name)) return Promise.reject(ceInvalid(name));
      if (data.defs.has(name)) return Promise.resolve(data.defs.get(name).ctor);
      let w = data.waiting.get(name);
      if (!w) { w = {}; w.promise = new Promise(r => w.resolve = r); data.waiting.set(name, w); }
      return w.promise;
    } catch (e) { return Promise.reject(e); }
  }
  initialize(root) {
    const data = checkCERegistry(this);
    isNode(root,'initialize');
    const kind = $.kind(root);
    if (kind !== 1 && kind !== 9 && kind !== 11) fail('NotSupportedError', 'Expected a document, element or shadow root');
    if (data.global) checkRegistry(this, docOf(root));
    if (kind === 9) { if (!documentRegistry(root)) setRegistry(root, this); }
    else if (isRoot(root) && !registryFor(root)) setRegistry(root, this);
    for (const el of kind === 1 ? inclusive(root) : $.query(root, '*', true)) if (!registryFor(el)) setRegistry(el, this);
    upgradeTree(root, this);
  }
  upgrade(root) { checkCERegistry(this); isNode(root,'upgrade'); upgradeTree(root, this); }
}
const defaultRegistry = new CustomElementRegistry(), customs = defaultRegistry[CE_DATA].defs;
defaultRegistry[CE_DATA].global = true;
tag(CustomElementRegistry, 'CustomElementRegistry');

// CSSOM View normalizes NaN and both infinities before scrolling.
const finiteScrollOffset = v => { v = +v; return Number.isFinite(v) ? v : 0; };
// The scroll methods, of an element or (without one) the window.
K.scrolls = (a, by, n) => {
  let o = { left: a[0], top: a[1] }, behavior = 'auto';
  if (a.length < 2) {
    o = a[0] ?? {};
    if (typeof o !== 'object' && typeof o !== 'function') return Promise.reject(new TypeError('The options are not an object'));
    const b = o.behavior;
    if (b !== undefined) behavior = str(b);
    if (!['auto', 'instant', 'smooth'].includes(behavior)) return Promise.reject(new TypeError(`'${behavior}' is not a valid scroll behavior`));
  }
  const leftArg = o.left, x = leftArg === undefined ? undefined : finiteScrollOffset(leftArg);
  const topArg = o.top, y = topArg === undefined ? undefined : finiteScrollOffset(topArg);
  // Reading the viewport forces layout. A no-op at the origin must not
  // commit transient styles between two writes. An active scroll still
  // needs to be interrupted even if it has not moved a pixel yet.
  if (!n && !by && x === 0 && y === 0 &&
      !scrollMotions.has(document) && $.atScrollOrigin()) return Promise.resolve({interrupted:false});
  const left = by || x === undefined ? (n ? n.scrollLeft : G.scrollX) + (x ?? 0) : x;
  const top = by || y === undefined ? (n ? n.scrollTop : G.scrollY) + (y ?? 0) : y;
  const z = n ? $.zoom(n) : 1;
  const axes = by ? (x ? 1 : 0) | (y ? 2 : 0) : (x === undefined ? 0 : 1) | (y === undefined ? 0 : 2);
  const job = K.scroll(n || document, left * z, top * z, null, behavior, by ? SNAP_BY : SNAP_TO, axes);
  return job ? job.promise : Promise.resolve({interrupted:false});
};
// Offsets in a body that isn't positioned are the document's.
K.offsetBase = p => (p && $.name(p) === 'body' && $.style(p, 'position') === 'static' ? null : p);
const innerFragment = v => {
  const f = $.create(11);
  str(v === null ? '' : v).split(/\r\n|\r|\n/).forEach((l, i) => { if (i) rawInsert(f, $.create(1, 'br'), null); if (l) rawInsert(f, textIn(G.document, l), null); });
  return f;
};
const datasetOf = el => cached(el, 'dataset', () => {
  const name = k => (typeof k === 'string' ? $.dataName(k) : null), at = k => (typeof k === 'string' ? $.dataValue(el, k) : null);
  const put = (k, v) => {
    const n = name(k);
    if (n === null) fail('SyntaxError', `Failed to set a named property '${k}' on 'DOMStringMap': '${k}' is not a valid property name.`);
    if (!okAttrName(n)) badChar(`Failed to set a named property '${k}' on 'DOMStringMap': '${n}' is not a valid attribute name.`);
    // One with a namespace can have the same name.
    if (!treeState.namesTwice) { setStringAttribute(el, n, v); return; }
    const x = findAttrNS(el, null, n);
    putAttr(el, x || { name: n, local: n, i: 0, ns: null }, str(v));
  };
  return $.exoticDefine(new Proxy(Object.create(DOMStringMap.prototype), Object.assign(Object.create(null), {
    get: (t, k) => { const v = at(k); return v === null ? Reflect.get(t, k) : v; },
    set: (t, k, v) => { if (typeof k === 'symbol') { t[k] = v; return true; } put(k, v); return true; },
    defineProperty: (t, k, d) => { if (typeof k === 'symbol') return Reflect.defineProperty(t, k, d); if ('get' in d || 'set' in d) return false; put(k, d.value); return true; },
    has: (t, k) => at(k) !== null || k in t,
    deleteProperty: (t, k) => { const n = name(k); if (n !== null) { const x = findAttrNS(el, null, n); if (x) dropAttr(el, x); } else if (typeof k === 'symbol') delete t[k]; return true; },
    ownKeys: t => [...attrsOf(el).filter(a => a.i === 0 && /^data-[^A-Z]*$/.test(a.local)).map(a => a.local.slice(5).replace(/-([a-z])/g, (m, c) => c.toUpperCase())), ...Reflect.ownKeys(t)],
    getOwnPropertyDescriptor: (t, k) => { const v = at(k); return v === null ? Reflect.getOwnPropertyDescriptor(t, k) : { value: v, writable: true, enumerable: true, configurable: true }; },
  })));
});
K.draggable = el => {
  if ($.ns(el) !== 0) return false;
  const state = lc($.attr(el, 'draggable') || '');
  if (state === 'true' || state === 'false') return state === 'true';
  return $.name(el) === 'img' || ($.name(el) === 'a' && $.attr(el, 'href') !== null);
};
const FOCUS_IN = $.symbol('focus in'), BLUR_IN = $.symbol('blur in');
K.FOCUS_IN = FOCUS_IN; K.BLUR_IN = BLUR_IN;
const focusNode = (el, opts) => { if (labelStop(el)) return; const d = docOf(el); (d && d[FOCUS_IN] ? d[FOCUS_IN] : K.focus)(el, opts); };
const blurNode = el => { const d = docOf(el); if (d && d[BLUR_IN]) d[BLUR_IN](el); else if ($.focus() === el) K.focus(null); };
class HTMLElement extends Element {
  constructor() {
    const t = new.target;
    let d = null;
    for (let i = K.constructing.length - 1; i >= 0 && !d; i--) if (K.constructing[i].ctor === t) d = K.constructing[i];
    d ||= defaultRegistry[CE_DATA].ctors.get(t);
    if (!d) throw new TypeError('Illegal constructor');
    const stack = d.stack;
    if (stack.length) {
      const current = stack[stack.length-1];
      if (!current) throw new TypeError('This element has already been constructed');
      stack[stack.length-1] = null;
      return Object.setPrototypeOf(current, d.proto);
    }
    const el = $.create(1, d.tag);
    if (d.is) $.isName(el, d.is);
    hide(el, UP, d);
    setCustom(el);
    if (d.formAssociated) $.setState(el, $.state(el) | 64);
    if (d.registry !== defaultRegistry) setRegistry(el, d.registry);
    return Object.setPrototypeOf(el, d.proto);
  }
  get style() { const c = this[CACHE]; return (c && c.style) || cached(this, 'style', () => inlineStyle(this)); }
  set style(v) { Reflect.set(this.style, 'cssText', v); }
  get attributeStyleMap() { return cached(this, 'stylemap', () => declaredMap(...inlineBlock(this))); }
  set style(v) { Reflect.set(this.style, 'cssText', v); }
  get dataset() { checkHtmlEl(this); const c = this[CACHE]; return (c && c.dataset) || datasetOf(this); }
  get innerText() { checkHtmlEl(this); return $.connected(this) ? $.innerText(this) : $.text(this); }
  set innerText(v) {
    checkHtmlEl(this);
    replaceAll(this, innerFragment(v));
  }
  get writingSuggestions() {
    checkHtmlEl(this);
    for (let e = this; e && $.kind(e) === 1; e = $.parent(e)) {
      if ($.ns(e) !== 0) continue;
      const v = $.attr(e, 'writingsuggestions');
      if (v !== null) {
        if (lc(v) === 'false') return 'false';
        break;
      }
    }
    return 'true';
  }
  set writingSuggestions(v) { checkHtmlEl(this); this.setAttribute('writingsuggestions', str(v)); }
  get autocorrect() {
    checkHtmlEl(this);
    const tag = $.name(this);
    if (tag === 'input' && /^(email|password|url)$/.test(inputType($.attr(this, 'type')))) return false;
    let v = $.attr(this, 'autocorrect');
    if (v === null && /^(button|fieldset|input|output|select|textarea)$/.test(tag)) {
      const form = formOf(this);
      if (form) v = $.attr(form, 'autocorrect');
    }
    return v === null || lc(v) !== 'off';
  }
  set autocorrect(v) { checkHtmlEl(this); this.setAttribute('autocorrect', v ? 'on' : 'off'); }
  get hidden() { const v = $.attr(this, 'hidden'); return v !== null && lc(v) === 'until-found' ? 'until-found' : v !== null; }
  set hidden(v) { if (typeof v === 'string' && lc(v) === 'until-found') this.setAttribute('hidden', 'until-found'); else if (v) this.setAttribute('hidden', ''); else this.removeAttribute('hidden'); }
  get tabIndex() { return countIn($.attr(this, 'tabindex')) ?? K.defaultTabIndex(this); }
  set tabIndex(v) { this.setAttribute('tabindex', toLong(v)); }
  get spellcheck() {
    if ($.name(this) === 'input' && lc($.attr(this, 'type') || '') === 'password') return false;
    for (let e = this; e && $.kind(e) === 1; e = $.parent(e)) {
      const v = lc($.attr(e, 'spellcheck') ?? 'inherit');
      if (v === '' || v === 'true') return true;
      if (v === 'false') return false;
    }
    return true;
  }
  set spellcheck(v) { this.setAttribute('spellcheck', !!v); }
  get contentEditable() { checkHtmlEl(this); const v = lc($.attr(this, 'contenteditable') ?? 'inherit'); return v === '' ? 'true' : v === 'true' || v === 'false' || v === 'plaintext-only' ? v : 'inherit'; }
  set contentEditable(v) { checkHtmlEl(this); v = lc(str(v)); if (v === 'inherit') this.removeAttribute('contenteditable'); else if (v === 'true' || v === 'false' || v === 'plaintext-only') this.setAttribute('contenteditable', v); else throw new DOMException(`The value provided ('${v}') is not one of 'true', 'false', 'plaintext-only', or 'inherit'.`, 'SyntaxError'); }
  get isContentEditable() { let e = this; while (e && $.kind(e) === 1) { const v = $.attr(e, 'contenteditable'); if (v !== null) return v !== 'false'; e = $.parent(e); } return !!G.document && G.document.designMode === 'on'; }
  get draggable() { return K.draggable(this); }
  set draggable(v) { this.setAttribute('draggable', !!v); }
  get offsetWidth() { if (!$.isNode(this) || $.kind(this) !== 1) illegal(); K.motionCheck(); return Math.round($.metrics(this, true, true)); }
  get offsetHeight() { if (!$.isNode(this) || $.kind(this) !== 1) illegal(); K.motionCheck(); return Math.round($.metrics(this, false, true)); }
  get scrollParent() {
    if (!$.isNode(this) || $.kind(this) !== 1) illegal();
    if (!$.connected(this) || !$.rects(this).length) return null;
    for (let p = $.parent(this); p && $.kind(p) === 1; p = $.parent(p)) {
      const ox = $.style(p, 'overflow-x'), oy = $.style(p, 'overflow-y');
      if (ox !== 'visible' && ox !== 'clip' || oy !== 'visible' && oy !== 'clip') return p;
    }
    return document.scrollingElement;
  }
  get offsetParent() {
    if (!$.rects(this).length || $.name(this) === 'body') return null;
    // A top-layer box is positioned independently of its DOM ancestors.
    if (K.overlayState?.get(this) ?? !!($.state(this) & (256 | 512))) return null;
    const selfPos = $.style(this, 'position');
    const isFixedCB = e => {
      if ($.ns(e) === 1 && $.name(e) === 'foreignObject') return true;
      const tf = $.style(e, 'transform'); if (tf && tf !== 'none') return true;
      const fl = $.style(e, 'filter'); if (fl && fl !== 'none') return true;
      const bf = $.style(e, 'backdrop-filter'); if (bf && bf !== 'none') return true;
      const ps = $.style(e, 'perspective'); if (ps && ps !== 'none') return true;
      const ct = $.style(e, 'contain'); if (ct && /\b(?:paint|layout|strict|content)\b/.test(ct)) return true;
      const wc = $.style(e, 'will-change'); if (wc && /\b(?:transform|filter|backdrop-filter|perspective)\b/.test(wc)) return true;
      if ($.drawsContent() !== false && $.style(e, 'display') !== 'contents') { let p = flatUp(e); while (p && $.kind(p) === 1 && $.style(p, 'display') === 'contents') p = flatUp(p); if (p && isDrawing(p)) return true; }
      return getComputedStyle(e).transformStyle === 'preserve-3d';
    };
    const flatUp = n => {
      if (K.shadows) { const s = slotFor(n, true); if (s) return s; }
      const p = $.parent(n);
      if (p) return $.kind(p) === 11 ? $.hostOf(p) : p;
      return $.kind(n) === 11 ? $.hostOf(n) : null;
    };
    const z = $.zoom(this);
    let fixed = $.style(this, 'position') === 'fixed';
    let foundFixedCB = !fixed;
    for (let p = flatUp(this); p && $.kind(p) === 1; p = flatUp(p)) {
      p = $.offsetSkip(p, this);
      const pos = $.style(p, 'position');
      if (fixed) {
        if (!foundFixedCB) {
          if (isFixedCB(p)) {
            foundFixedCB = true;
            if (encloses(p, this)) return p;
          }
          continue;
        }
      } else if (pos === 'fixed') {
        if (encloses(p, this)) return p;
        fixed = true;
        foundFixedCB = false;
        continue;
      }
      if (encloses(p, this) && ($.name(p) === 'body' || $.zoom(p) !== z || pos !== 'static' || isFixedCB(p) || (selfPos === 'static' && ['td', 'th', 'table'].includes($.name(p))))) return p;
    }
    return null;
  }
  get offsetTop() { K.motionCheck(); const p = this.offsetParent; return Math.round($.offset(this, K.offsetBase(p))[1] / $.zoom(this)); }
  get offsetLeft() { K.motionCheck(); const p = this.offsetParent; return Math.round($.offset(this, K.offsetBase(p))[0] / $.zoom(this)); }
  click() { if (!$.disabled(this)) K.click(this, new PointerEvent('click', { bubbles: true, cancelable: true, composed: true, view: G, detail: 0, pointerId: -1 }), false); }
  focus(opts = undefined) { checkHtmlEl(this); focusNode(this, opts); }
  blur() { checkHtmlEl(this); blurNode(this); }
  attachInternals() {
    if (!(this instanceof HTMLElement)) throw new TypeError('Illegal invocation');
    const def = this[UP] || this[CE_UPGRADING];
    if (!def || def.is || def.noInternals || this[ATTACHED_INTERNALS]) {
      fail('NotSupportedError', 'Element internals cannot be attached to this element');
    }
    const internals = Object.create(ElementInternals.prototype);
    hide(internals, INTERNALS_TARGET, { element: this, states: customStates(this), aria: Object.create(null) });
    hide(this, ATTACHED_INTERNALS, internals);
    if (def.formAssociated) hide(this, INTERNALS, { flags: {}, message: '', anchor: this });
    return internals;
  }
}
tag(HTMLElement, 'HTMLElement');
const ATTACHED_INTERNALS = $.symbol('attached internals'), INTERNALS_TARGET = $.symbol('internals target');
const internalsData = i => {
  const d = i?.[INTERNALS_TARGET];
  if (!d) throw new TypeError('Illegal invocation');
  return d;
};
const internalsControl = i => {
  const { element } = internalsData(i);
  if (!formAssociated(element)) fail('NotSupportedError', 'The target is not a form-associated custom element');
  return element;
};
const STATES = $.symbol('states'), setOps = { __proto__: null };
for (const name of ['add', 'delete', 'clear', 'has', 'keys', 'values', 'entries', 'forEach']) setOps[name] = Function.prototype.call.bind(Set.prototype[name]);
setOps.size = Function.prototype.call.bind(Object.getOwnPropertyDescriptor(Set.prototype, 'size').get);
const customStates = element => { const s = Object.create(CustomStateSet.prototype); hide(s, STATES, { element, set: new Set() }); return s; };
const statesOf = s => {
  const d = s?.[STATES];
  if (!d) throw new TypeError('Illegal invocation');
  return d.set;
};
// What :state() goes by.
const tellStates = s => {
  let all = '';
  setOps.forEach(statesOf(s), name => { if (!/\s/.test(name)) all += (all && ' ') + name; });
  $.setStates(s[STATES].element, all);
};
class CustomStateSet {
  constructor() { throw new TypeError('Illegal constructor'); }
  get size() { return setOps.size(statesOf(this)); }
  has(v) { need(1, arguments, "'has' on 'CustomStateSet'"); return setOps.has(statesOf(this), str(v)); }
  add(v) { need(1, arguments, "'add' on 'CustomStateSet'"); setOps.add(statesOf(this), str(v)); tellStates(this); return this; }
  delete(v) { need(1, arguments, "'delete' on 'CustomStateSet'"); const was = setOps.delete(statesOf(this), str(v)); if (was) tellStates(this); return was; }
  clear() { setOps.clear(statesOf(this)); tellStates(this); }
  keys() { return setOps.keys(statesOf(this)); }
  values() { return setOps.values(statesOf(this)); }
  entries() { return setOps.entries(statesOf(this)); }
  forEach(f, self = undefined) {
    if (typeof f !== 'function') throw new TypeError("Failed to execute 'forEach' on 'CustomStateSet': The callback provided is not a function.");
    setOps.forEach(statesOf(this), v => f.call(self, v, v, this));
  }
}
hide(CustomStateSet.prototype, Symbol.iterator, CustomStateSet.prototype.values);
tag(CustomStateSet, 'CustomStateSet');
class ElementInternals {
  constructor() { throw new TypeError('Illegal constructor'); }
  setFormValue(value) {
    need(1, arguments, "'setFormValue' on 'ElementInternals'");
    const element = internalsControl(this);
    if (value instanceof FormData) {
      const snapshot = new FormData();
      snapshot._l = value._l.map(([name, entry]) => [name, entry]);
      hide(element, FORMVALUE, snapshot);
    } else {
      hide(element, FORMVALUE, value == null ? null : isWebFile(value) ? value : str(value).toWellFormed());
    }
  }
  setValidity(flags, message = '', anchor) {
    const element = internalsControl(this);
    const values = dictionary(flags, "'setValidity' on 'ElementInternals'"), next = {};
    for (const flag of FLAWS) next[flag] = Boolean(values[flag]);
    message = str(message).replace(/\r\n?/g, '\n');
    const invalid = Object.values(next).some(Boolean);
    if (invalid && !message) throw new TypeError('An invalid control needs a validation message');
    if (anchor !== undefined && (!(anchor instanceof HTMLElement) || $.ns(anchor) !== 0)) throw new TypeError('The validation anchor must be an HTML element');
    const state = element[INTERNALS];
    state.flags = next;
    state.message = invalid ? message : '';
    syncControl(element);
    if (anchor !== undefined) {
      let current = anchor;
      while (current && current !== element && !$.contains(element, current)) {
        const root = $.root(current);
        current = $.kind(root) === 11 ? $.hostOf(root) : null;
      }
      if (!current) fail('NotFoundError', 'The validation anchor must be within the control');
    }
    state.anchor = anchor ?? element;
  }
  get states() { return internalsData(this).states; }
  get shadowRoot() {
    const s = $.shadow(internalsData(this).element, false);
    return s?.[SROOT] && !s[SROOT].early ? s : null;
  }
  get form() { return formOf(internalsControl(this)); }
  get labels() { return labelsOf(internalsControl(this)); }
  get willValidate() { return validates(internalsControl(this)); }
  get validity() { return validityOf(internalsControl(this)); }
  // Candidacy does not hide a disabled custom control's stored message.
  get validationMessage() { return internalsControl(this)[INTERNALS].message; }
  checkValidity() { return checkValid(internalsControl(this)); }
  reportValidity() { return validateControls([internalsControl(this)], true); }
}
tag(ElementInternals, 'ElementInternals');
class DOMStringMap { constructor() { illegal(); } }
tag(DOMStringMap, 'DOMStringMap');
// Reflected attributes: property -> attribute, by type.
const reflect = (C, props) => {
  for (const spec of props.split(' ')) {
    let [prop, type = 's', attr] = spec.split(':');
    attr = attr || prop.toLowerCase();
    let get, set;
    // S: the attribute is set to nothing for null
    if (type === 'S') { get = function () { return $.attr(this, attr) || ''; }; set = function (v) { this.setAttribute(attr, nullStr(v)); }; }
    else if (type === 'b') { get = function () { return $.attr(this, attr) !== null; }; set = function (v) { this.toggleAttribute(attr, !!v); }; }
    else if (type === 'n') { get = function () { const n = parseInt($.attr(this, attr)); return Number.isNaN(n) ? 0 : n; }; set = function (v) { this.setAttribute(attr, Math.trunc(+v) || 0); }; }
    else if (type === 'u') { get = function () { const v = $.attr(this, attr); if (v === null) return ''; return resolved(v, this) ?? v.toWellFormed(); }; set = function (v) { this.setAttribute(attr, usv(v)); }; }
    else if (type === 'v') { get = function () { return ($.attr(this, attr) || '').toWellFormed(); }; set = function (v) { this.setAttribute(attr, usv(v)); }; }
    else { get = function () { return $.attr(this, attr) || ''; }; set = function (v) { this.setAttribute(attr, v); }; }
    Object.defineProperty(C.prototype, prop, { get, set, configurable: true, enumerable: true });
  }
};
reflect(Element, 'elementTiming');
reflect(HTMLElement, 'title lang dir accessKey inert:b autofocus:b nonce inputMode enterKeyHint autocapitalize');
for (const a of 'atomic autocomplete:AutoComplete braillelabel:BrailleLabel brailleroledescription:BrailleRoleDescription busy checked colcount:ColCount colindex:ColIndex colindextext:ColIndexText colspan:ColSpan current description disabled expanded haspopup:HasPopup hidden invalid keyshortcuts:KeyShortcuts label level live modal multiline:MultiLine multiselectable:MultiSelectable orientation placeholder posinset:PosInSet pressed readonly:ReadOnly relevant required roledescription:RoleDescription rowcount:RowCount rowindex:RowIndex rowindextext:RowIndexText rowspan:RowSpan selected setsize:SetSize sort valuemax:ValueMax valuemin:ValueMin valuenow:ValueNow valuetext:ValueText role'.split(' ')) {
  const [n, p = n[0].toUpperCase() + n.slice(1)] = a.split(':'), attr = n === 'role' ? n : 'aria-' + n;
  // Internals hold defaults, which the element's own attributes come before.
  Object.defineProperty(ElementInternals.prototype, n === 'role' ? n : 'aria' + p, { configurable: true, enumerable: true, get() { return internalsData(this).aria[attr] ?? null; }, set(v) { internalsData(this).aria[attr] = v == null ? null : str(v); } });
  Object.defineProperty(Element.prototype, n === 'role' ? n : 'aria' + p, { configurable: true, enumerable: true, get() { return $.attr(this, attr); }, set(v) { if (v === null || v === undefined) this.removeAttribute(attr); else this.setAttribute(attr, v); } });
}

// ID references follow the current tree. Explicit element references survive
// removal, but only targets in the same or an enclosing tree are visible.
const ARIA_REFS = $.symbol('aria references');
const ariaTargets = (el, attr, single = false) => {
  const value = $.attr(el, attr);
  if (value === null) return null;
  const refs = el[ARIA_REFS] || hide(el, ARIA_REFS, {});
  const entry = refs[attr] || (refs[attr] = {});
  let list;
  if (entry.explicit) {
    list = entry.explicit.filter(target => hostIncludes($.root(target), el));
  } else {
    const root = $.root(el);
    const ids = single ? [value] : value.split(/[\t\n\f\r ]+/);
    list = [];
    for (const id of ids) {
      if (!id) continue;
      const target = $.kind(root) === 1 && $.attr(root, 'id') === id ? root :
        $.byId(root, id);
      if (target) list.push(target);
    }
  }
  if (single) return list[0] || null;
  const last = entry.last;
  if (last && last.length === list.length && list.every((el, i) => el === last[i])) return last;
  return entry.last = Object.freeze(list);
};
for (const name of ['ActiveDescendant', 'Actions', 'Controls', 'DescribedBy', 'Details',
                    'ErrorMessage', 'FlowTo', 'LabelledBy', 'Owns']) {
  const attr = 'aria-' + lc(name), single = name === 'ActiveDescendant';
  const prop = 'aria' + name + (single ? 'Element' : 'Elements');
  const elements = value => {
    if (!single && typeof value !== 'object' && typeof value !== 'function') throw new TypeError('Expected an iterable of Elements');
    const list = single ? [value] : [...value];
    for (const el of list) if (!$.isNode(el) || $.kind(el) !== 1) throw new TypeError('Expected an Element');
    return list;
  };
  if (name !== 'Owns') Object.defineProperty(ElementInternals.prototype, prop, {
    configurable: true, enumerable: true,
    get() { const list = internalsData(this).aria[attr]; return list ? single ? list[0] : list : null; },
    set(value) { internalsData(this).aria[attr] = value == null ? null : Object.freeze(elements(value)); }
  });
  Object.defineProperty(Element.prototype, prop, {
    configurable: true, enumerable: true,
    get() { return ariaTargets(this, attr, single); },
    set(value) {
      if (value == null) { this.removeAttribute(attr); return; }
      const list = elements(value);
      setStringAttribute(this, attr, '');
      const refs = this[ARIA_REFS] || hide(this, ARIA_REFS, {});
      refs[attr] = {explicit:list};
    }
  });
}

const ARIA_NOTIFY_IN = $.symbol('aria notify in');
K.ARIA_NOTIFY_IN = ARIA_NOTIFY_IN;
const runAriaNotify = (self, iface, kind, args) => {
  if (!$.isNode(self) || $.kind(self) !== kind) throw new TypeError('Illegal invocation');
  need(1, args, `'ariaNotify' on '${iface}'`);
  const announcement = str(args[0]);
  const options = args[1];
  let priority = 'normal';
  if (options !== undefined && options !== null) {
    if (typeof options !== 'object' && typeof options !== 'function')
      throw new TypeError(`Failed to execute 'ariaNotify' on '${iface}': The provided value is not of type 'AriaNotificationOptions'.`);
    if (options.priority !== undefined) {
      priority = str(options.priority);
      if (priority !== 'normal' && priority !== 'high')
        throw new TypeError(`Failed to execute 'ariaNotify' on '${iface}': Failed to read the 'priority' property from 'AriaNotificationOptions': The provided value '${priority}' is not a valid enum value of type AriaNotifyPriority.`);
    }
  }
  const d = docOf(self);
  if (d && d[ARIA_NOTIFY_IN]) d[ARIA_NOTIFY_IN](self, announcement, priority);
};
K.runAriaNotify = runAriaNotify;
Object.defineProperty(Element.prototype, 'ariaNotify', {
  configurable: true, enumerable: true, writable: true,
  value: function ariaNotify(announcement, options = {}) {
    runAriaNotify(this, 'Element', 1, arguments);
  },
});

class SVGElement extends Element {
  get dataset() { checkSvgEl(this); const c = this[CACHE]; return (c && c.dataset) || datasetOf(this); }
  get style() { return cached(this, 'style', () => inlineStyle(this)); }
  set style(v) { Reflect.set(this.style, 'cssText', v); }
  get attributeStyleMap() { return cached(this, 'stylemap', () => declaredMap(...inlineBlock(this))); }
  get tabIndex() { return countIn($.attr(this, 'tabindex')) ?? K.defaultTabIndex(this); }
  set tabIndex(v) { this.setAttribute('tabindex', toLong(v)); }
  focus(opts = undefined) { checkSvgEl(this); focusNode(this, opts); }
  blur() { checkSvgEl(this); blurNode(this); }
}
reflect(SVGElement, 'autofocus:b');
tag(SVGElement, 'SVGElement');
class MathMLElement extends Element {
  get dataset() { checkMathEl(this); const c = this[CACHE]; return (c && c.dataset) || datasetOf(this); }
  get style() { return cached(this, 'style', () => inlineStyle(this)); }
  set style(v) { Reflect.set(this.style, 'cssText', v); }
  get attributeStyleMap() { return cached(this, 'stylemap', () => declaredMap(...inlineBlock(this))); }
  get tabIndex() { return countIn($.attr(this, 'tabindex')) ?? K.defaultTabIndex(this); }
  set tabIndex(v) { this.setAttribute('tabindex', toLong(v)); }
  focus(opts = undefined) { checkMathEl(this); focusNode(this, opts); }
  blur() { checkMathEl(this); blurNode(this); }
}
reflect(MathMLElement, 'autofocus:b');
tag(MathMLElement, 'MathMLElement');
for (const c of [HTMLElement, SVGElement, MathMLElement]) onHandlers(c.prototype, ON);

class DOMRectList {
  constructor() { illegal(); }
  get length() { if (!(this instanceof DOMRectList) || this === DOMRectList.prototype) throw new TypeError('Illegal invocation'); return $.count(this); }
  item(i) { if (!(this instanceof DOMRectList) || this === DOMRectList.prototype) throw new TypeError('Illegal invocation'); need(1, arguments, "'item' on 'DOMRectList'"); return this[toULong(i)] || null; }
}
hide(DOMRectList.prototype, Symbol.iterator, Array.prototype[Symbol.iterator]);
const rectList = l => $.list(l.map(r => makeRect(r[0], r[1], r[2], r[3])), DOMRectList.prototype);
tag(DOMRectList, 'DOMRectList');
if (K._prejit) K._prejit.push(
  prevElement, hostIncludes, mayInsert, mayInsertIntoDocument, plainTree, bothHere, childrenWatched,
  simpleAppend, simpleInsert, holdsOptions, anyHoldsOptions, insertNode, insertInto, removeNode,
  inserted, nowIn, attrChanged, attrChangedSpecial, ceQueue, ceFlush, ceRunOne, watchCustom,
  Node.prototype.insertBefore, Node.prototype.appendChild, Node.prototype.removeChild,
  ParentNode.querySelector, ParentNode.querySelectorAll, DocumentOrShadow.elementFromPoint,
  cachedMetrics, cachedRect, cacheGeometry, attrLookupName, tokensOf,
  Element.prototype.getAttribute, Element.prototype.hasAttribute, Element.prototype.removeAttribute,
  Element.prototype.matches, Element.prototype.closest,
  Object.getOwnPropertyDescriptor(Element.prototype, 'shadowRoot').get,
  Object.getOwnPropertyDescriptor(Element.prototype, 'tagName').get,
  Object.getOwnPropertyDescriptor(Node.prototype, 'nodeName').get,
  Object.getOwnPropertyDescriptor(Node.prototype, 'ownerDocument').get,
  Object.getOwnPropertyDescriptor(Node.prototype, 'parentElement').get,
  Object.getOwnPropertyDescriptor(Element.prototype, 'classList').get,
  Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'style').get
);
