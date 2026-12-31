// Invoke a page's DevTools formatters only for requested previews.
// JSONML object tags carry actual remote handles, including their own
// optional preview. The body stays lazy until the client expands it.
function customPreviews(ids) {
  const formatters = G.devtoolsFormatters;
  if (!Array.isArray(formatters) || !formatters.length) return null;
  const active = new Set();
  const format = (id, value, config, depth) => {
    if (depth >= 20 || active.has(value) || value === null || typeof value !== 'object' && typeof value !== 'function') return null;
    for (const formatter of formatters) {
      try {
        active.add(value);
        const header = formatter.header(value, config);
        if (!Array.isArray(header) || !header.length) continue;
        const body = typeof formatter.hasBody === 'function' && formatter.hasBody(value, config);
        const render = (owner, node, level = 0) => {
          if (!Array.isArray(node)) return node;
          if (level >= 100) throw new TypeError('Formatter output is too deeply nested');
          if (node[0] === 'object' && node[1] && 'object' in node[1]) {
            const child = node[1].object;
            const remote = $.previewRemote(owner, child);
            const nested = format(owner, child, node[1].config, depth + 1);
            if (nested) remote.customPreview = nested;
            return ['object', remote];
          }
          return node.map(item => render(owner, item, level + 1));
        };
        // Each embedded header has another level of JSON escaping.
        const preview = {header:JSON.stringify(render(id,header))};
        if (preview.header.length > 1048576) return null;
        if (body) {
          const getter = () => {
            try { return render(preview.bodyGetterId,formatter.body(value, config)); } catch { return null; }
          };
          preview.bodyGetterId = $.previewRemote(id, getter).objectId;
        }
        return preview;
      } catch {
        // A broken formatter must not prevent inspection of the object.
      } finally { active.delete(value); }
    }
    return null;
  };
  return ids.map(id => format(id, $.inspectedValue(id), undefined, 0));
}

// Search snapshots and inverse edits keep JS wrappers alive only while
// the inspector session still needs them. Materialize numeric node IDs on
// retrieval, so discarding an unread search doesn't pin every result.
const domSearches = new Map(), domEdits = new Map();
function inspectSearch(query) {
  const hits = new Set();
  const tryQsa = root => { try { for (const n of root.querySelectorAll(query)) hits.add(n); } catch {} };
  tryQsa(document);
  if (query.startsWith('/') || query.startsWith('.//') || query.startsWith('(')) {
    try {
      const result = document.evaluate(query,document,null,7,null);
      for (let i=0;i<result.snapshotLength;i++) {
        const n = result.snapshotItem(i);
        if (n.nodeType === 2) hits.add(n.ownerElement);
        else hits.add(n);
      }
    } catch {}
  }
  const q = query.toLowerCase();
  const exact = q.length > 1 && q.startsWith('"') && q.endsWith('"');
  const start = q.startsWith('<'), end = q.endsWith('>');
  const needle = q.slice(start || exact ? 1 : 0,end || exact ? -1 : undefined);
  const stack = [document];
  while (stack.length) {
    const n = stack.pop(), k = $.kind(n);
    if (k === 1) {
      const tag = n.localName.toLowerCase();
      if (start || end) {
        if (start && end ? tag === needle : start ? tag.startsWith(needle) : tag.endsWith(needle)) hits.add(n);
      } else if (!exact && tag.includes(q)) hits.add(n);
      else {
        const attrs = $.attrs(n);
        for (let i=0;i<attrs.length;i+=4) {
          const value = attrs[i+3].toLowerCase();
          if (exact ? value === needle : attrs[i].toLowerCase().includes(q) || value.includes(q)) {
            hits.add(n);
            break;
          }
        }
      }
      const sh = $.shadow(n, false);
      if (sh) { tryQsa(sh); stack.push(sh); }
      if ($.name(n) === 'template' && $.ns(n) === 0) {
        const tc = $.content(n);
        if (tc) { tryQsa(tc); stack.push(tc); }
      }
    } else if ((k === 3 || k === 8) && n.data.toLowerCase().includes(q)) hits.add(n);
    if (k === 1 || k === 9 || k === 11) {
      const children = $.kids(n,false);
      for (let i=children.length-1;i>=0;i--) stack.push(children[i]);
    }
  }
  return [...hits];
}
function inspectorEdit({method,nodeId,name,value,targetNodeId,insertBeforeNodeId}) {
  const n = $.inspectedNode(nodeId,true);
  if (!n) throw Error('Could not find node with given id');
  if (method === 'setAttributeValue' || method === 'removeAttribute') {
    if ($.kind(n) !== 1 || typeof name !== 'string') throw Error('Expected element and attribute name');
    const before = n.getAttribute(name);
    const set = val => val === null ? n.removeAttribute(name) : n.setAttribute(name,val);
    const after = method === 'removeAttribute' ? null : value;
    return { undo:()=>set(before), redo:()=>set(after) };
  }
  if (method === 'setNodeValue') {
    if ($.kind(n) !== 3 && $.kind(n) !== 8) throw Error('Expected character data');
    const before = n.data;
    return { undo:()=>{ n.data = before; }, redo:()=>{ n.data = value; } };
  }
  const parent = $.parent(n), next = $.next(n);
  if (!parent || $.kind(parent) === 9) throw Error('Node is not editable');
  const undo = () => parent.insertBefore(n,next);
  if (method === 'removeNode') return { undo, redo:()=>parent.removeChild(n) };
  if (method === 'moveTo') {
    const target = $.inspectedNode(targetNodeId);
    const anchor = insertBeforeNodeId ? $.inspectedNode(insertBeforeNodeId,true) : null;
    if (!target || (insertBeforeNodeId && !anchor)) throw Error('Expected node to insert into');
    return { undo, redo:()=>target.insertBefore(n,anchor) };
  }
  throw Error('Unknown DOM edit');
}
function inspectDom(p) {
  const {action,id} = p;
  try {
    if (action === 'search') {
      const results = inspectSearch(p.query);
      if (results.length) domSearches.set(id,results);
      return {count:results.length};
    }
    if (action === 'results') {
      const matches = domSearches.get(id);
      if (!matches) throw Error('No search session with given id found');
      return {ids:matches.slice(p.from,p.to).map(n=>$.backendId(n))};
    }
    if (action === 'release') {
      for (const token of p.ids) { domSearches.delete(token); domEdits.delete(token); }
      return {};
    }
    if (action === 'edit') {
      const edit = inspectorEdit(p);
      edit.redo();
      domEdits.set(id,edit);
    } else {
      const edit = domEdits.get(id);
      if (!edit) throw Error('Edit is no longer available');
      if (action === 'undo') edit.undo();
      else edit.redo();
    }
    return {};
  } catch (e) { return {error:String(e.message || e)}; }
}

// A value as a client without handles reads it (DeepSerializedValue of CDP):
// its type and, down to a depth, what is in it. The text is put together here,
// from what the page found before its scripts ran, so that no toJSON or
// replaced method takes part. A value found twice is written once; both places
// have the same weakLocalObjectReference. Which frame a node or window belongs
// to is for the host to fill in. Undefined if a getter threw on the way or
// there is too much of it.
const DEEP_LIMIT = 1 << 26;
const deepForEach = [Map.prototype.forEach, Set.prototype.forEach];
const deepSeen = Function.prototype.call.bind(Map.prototype.get), deepSee = Function.prototype.call.bind(Map.prototype.set);
const deepGetter = (of, name) => Object.getOwnPropertyDescriptor(of.prototype, name).get;
const deepAttr = deepGetter(Attr, 'value'), deepSource = deepGetter(RegExp, 'source'), deepFlags = deepGetter(RegExp, 'flags');
const deepTime = Date.prototype.getTime, deepDate = Date.prototype.toISOString;
const deepNames = { 5: 'error', 14: 'promise', 16: 'generator', 18: 'typedarray', 19: 'weakmap', 20: 'weakset', 22: 'arraybuffer' };
// Another window, as far as this document knows its frame.
const deepWindow = v => {
  if (isGlobal(v)) return { self: true };
  for (const [id, w] of windows) if (w === v) return { window: id };
  if ($.brandOf(v) === 1) return null;
  const k = keeperOf(v);
  return k && k.frameId ? { frame: k.frameId } : null;
};
K.deepSerialize = (value, options) => {
  const [maxDepth, nodeDepth, shadows] = options, seen = new Map(), parts = [];
  let size = 0, references = 0;
  const put = text => {
    if ((size += text.length) > DEEP_LIMIT) throw RangeError('Too much to serialize');
    return parts.push(text) - 1;
  };
  const list = (n, write) => {
    put(',"value":[');
    for (let i = 0; i < n; i++) { if (i) put(','); write(i); }
    put(']');
  };
  // Starts an object and tells whether it was there before.
  const open = (v, type) => {
    put(`{"type":"${type}"`);
    const first = deepSeen(seen, v);
    if (first === undefined) { deepSee(seen, v, { at: put(''), reference: 0 }); return false; }
    if (!first.reference) parts[first.at] = `,"weakLocalObjectReference":${first.reference = ++references}`;
    put(`,"weakLocalObjectReference":${first.reference}`);
    return true;
  };
  const node = (n, depth) => {
    const known = open(n, 'node'), home = K.keeperOf(n.nodeType === 9 ? n : docOf(n));
    put(`,"value":{"backendNodeId":${$.backendId(n)}`);
    if (home && home !== K && home.frameId) put(`,"frame":${JSON.stringify(home.frameId)}`);
    if (!known) {
      const kind = $.kind(n), root = kind === 11 && $.hostOf(n), mode = root ? root[SMODE] || 'open' : '';
      let count = 0;
      if (kind !== 2) for (let c = $.first(n); c; c = $.next(c)) count++;
      put(`,"nodeType":${kind},"childNodeCount":${count}`);
      if (kind === 1 || kind === 2) {
        const [name, space] = kind === 1 ? [$.name(n), nsOf($.ns(n))] : [n[AINFO].local, attrNsURI(n[AINFO].i)];
        put(`,"localName":${JSON.stringify(name)},"namespaceURI":${JSON.stringify(space)}`);
      }
      if (kind === 2) put(`,"nodeValue":${JSON.stringify(applyMember(deepAttr, n, []))}`);
      else if (kind !== 1 && kind < 9) put(`,"nodeValue":${JSON.stringify($.data(n))}`);
      if (mode) put(`,"mode":"${mode}"`);
      if (kind === 1) {
        const attrs = $.attrs(n), shadow = $.shadow(n, false);
        put(',"attributes":{');
        for (let i = 0; i < attrs.length; i += 4) put(`${i ? ',' : ''}${JSON.stringify(attrs[i])}:${JSON.stringify(attrs[i + 3])}`);
        put('},"shadowRoot":');
        if (shadow) node(shadow, depth); else put('null');
      }
      if (depth !== 0 && (!mode || shadows === 'all' || shadows === mode)) {
        put(',"children":[');
        for (let c = $.first(n), comma = false; c; c = $.next(c), comma = true) { if (comma) put(','); node(c, depth - 1); }
        put(']');
      }
    }
    put('}}');
  };
  const each = (v, how, depth, pairs) => {
    let comma = false;
    put(',"value":[');
    applyMember(deepForEach[how], v, [(item, key) => {
      if (comma) put(',');
      comma = true;
      if (pairs) {
        put('[');
        if (typeof key === 'string') put(JSON.stringify(key)); else write(key, depth - 1);
        put(',');
      }
      write(item, depth - 1);
      if (pairs) put(']');
    }]);
    put(']');
  };
  const write = (v, depth) => {
    if (v === undefined) return put('{"type":"undefined"}');
    if (v === null) return put('{"type":"null"}');
    const cls = $.classOf(v);
    if (cls < 0) {
      const type = typeof v;
      if (type === 'number') v = v !== v || v === 1 / 0 || v === -1 / 0 || Object.is(v, -0) ? `"${Object.is(v, -0) ? '-0' : v}"` : v;
      else if (type === 'string') v = JSON.stringify(v);
      else if (type === 'bigint') v = `"${v}"`;
      return put(type === 'symbol' ? '{"type":"symbol"}' : `{"type":"${type}","value":${v}}`);
    }
    const isNode = $.isNode(v), win = !isNode && deepWindow(v);
    if (win) { open(v, 'window'); return put(`,"value":${JSON.stringify(win)}}`); }
    if (isNode) return node(v, nodeDepth);
    const live = weakGet(treeState.liveBrands, v), brand = $.brandOf(v), close = () => put('}');
    let fixed = -1;
    if (live !== undefined) {
      if (live !== 'NodeList' && live !== 'HTMLCollection') { open(v, 'object'); return close(); }
    } else if (brand === 0 || brand === 4) try { fixed = $.count(v, true); } catch {}
    if (fixed >= 0 || live !== undefined) {
      if (!open(v, live === 'HTMLCollection' ? 'htmlcollection' : 'nodelist') && depth !== 0) {
        const items = live !== undefined ? itemsOf(v) : v;
        list(live !== undefined ? items.length : fixed, i => write(items[i], depth - 1));
      }
      return close();
    }
    if (brand !== 1 && Array.isArray(v)) {
      if (!open(v, 'array') && depth !== 0) list(v.length, i => write(v[i], depth - 1));
      return close();
    }
    if (cls === CLS.regexp) { open(v, 'regexp'); return put(`,"value":{"pattern":${JSON.stringify(applyMember(deepSource, v, []))},"flags":${JSON.stringify(applyMember(deepFlags, v, []))}}}`); }
    if (cls === CLS.date) { open(v, 'date'); return put(`,"value":"${applyMember(deepTime, v, []) >= -8.64e15 ? applyMember(deepDate, v, []) : 'Invalid Date'}"}`); }
    if (cls === CLS.map || cls === CLS.set) {
      const pairs = cls === CLS.map;
      if (!open(v, pairs ? 'map' : 'set') && depth !== 0) each(v, pairs ? 0 : 1, depth, pairs);
      return close();
    }
    if (brand === 1) { open(v, 'proxy'); return close(); }
    if (deepNames[cls]) { open(v, deepNames[cls]); return close(); }
    if (typeof v === 'function') { open(v, 'function'); return close(); }
    // What an interface of the platform made shows nothing of itself. A script
    // can give an object such a prototype, but nothing else makes it a node.
    const known = open(v, 'object');
    if (known || depth === 0 || brand === 2 || isPlatform(v) && !(brand === 0 && v instanceof Node)) return close();
    const keys = Object.keys(v);
    list(keys.length, i => { put(`[${JSON.stringify(keys[i])},`); write(v[keys[i]], depth - 1); put(']'); });
    close();
  };
  try { write(value, maxDepth); return parts.join(''); } catch { return undefined; }
};
