// A document-local snapshot for CDP. Use the same backend ids as DOM.resolveNode.
// Rebuild on demand so script changes to text, labels and form state are visible.
const axSpace = s => (s || '').replace(/[\t\n\f\r ]+/g, ' ');
const axClean = s => axSpace(s).replace(/^ | $/g, '');
const axInternal = (n, k) => (watchCustom() ? (n[ATTACHED_INTERNALS]?.[INTERNALS_TARGET].aria[k] ?? null) : null);
const axAttr = (n, k) => $.attr(n, k) ?? axInternal(n, k);
const axExcluded = n => axAttr(n, 'aria-hidden') === 'true' || axAttr(n, 'inert') !== null;
// Normalize the slow CSSOM path to the same flags as native_layout.
// An absent computed display means the node is outside the flat tree.
const axFlags = n => {
  let flags = $.style(n, 4);
  if (flags >= 0) return flags;
  const display = $.style(n, 'display');
  if (!display) return -1;
  if (display === 'none') return 9;
  flags = 6;
  if (display === 'inline') flags |= 16;
  if ($.style(n, 'visibility') === 'hidden') flags |= 1;
  return flags;
};
const axChildren = n => {
  if ($.kind(n) === 1) {
    if (isPermissionTag($.name(n)) && $.ns(n) === 0) return [];
    const shadow = $.shadow(n, false);
    if (shadow) return $.kids(shadow, false);
    if (isSlot(n) && isRoot($.root(n))) return flattened(n);
  }
  return $.kids(n, false);
};
const axSvgTitle = n => axChildren(n).find(e => $.kind(e) === 1 && $.name(e) === 'title');
const axExplicit = n => lc(axClean(axAttr(n, 'role')).split(' ')[0]);
const axControlRoles = /^(button|checkbox|listbox|menuitem|menuitemcheckbox|menuitemradio|radio|searchbox|switch|tab|textbox)$/;
const axAtomic = /^(inline-block|inline-flex|inline-grid)$/;
const axIsInline = (nm, role) =>
  !/^(br|wbr|hr|img|input|textarea|select|button|iframe|video|audio|canvas|object|embed|meter|progress|svg|text)$/.test(nm) &&
  !axControlRoles.test(role);

// Keep a pending separator, so box edges never add leading or trailing
// whitespace. Explicit labels and generated spaces can supply their own.
const axAppend = (out, text, separate = false, literal = false) => {
  if (separate) out.gap = true;
  let tail = separate;
  if (!literal && text) {
    if (/^[\t\n\f\r ]/.test(text)) out.gap = true;
    if (/[\t\n\f\r ]$/.test(text)) tail = true;
    text = axClean(text);
  }
  if (!text) return;
  if (out.gap && out.text) out.text += ' ';
  out.text += text;
  out.gap = tail;
};
const axGenerated = (n, pseudo, out) => {
  const part = $.style(n, 5, pseudo);
  if (!part) return false;
  const display = $.style(n, 'display', pseudo);
  if (!display || display === 'none') return false;
  const [text, alt] = part;
  const block = display !== 'inline' && !axAtomic.test(display);
  if (text) {
    const separate = alt || display !== 'inline';
    if (separate && pseudo === 'after') out.gap = true;
    axAppend(out, text, false, !block && !axClean(text));
    if (separate && pseudo === 'before') out.gap = true;
  }
  return block;
};

// A hidden reference includes hidden descendants. Only display:none
// removes their inline boxes. Follow slots and closed hosts in both cases.
const axReference = n => {
  let hidden = false;
  for (let cur = n; cur; cur = flatUp(cur)) {
    if ($.kind(cur) !== 1) continue;
    const flags = axFlags(cur);
    if (flags < 0) return null;
    if (flags & 8) return {hidden:true, none:true};
    if (axExcluded(cur) || (cur === n && (flags & 1))) hidden = true;
  }
  return {hidden, none:false};
};
const axRefs = (n, key, out) => {
  const targets = ariaTargets(n, key) || axInternal(n, key);
  if (!targets) return '';
  const labels = [];
  for (const target of targets) {
    const resolved = resolveRefFinal(target);
    if (!resolved) continue;
    const ref = axReference(resolved);
    if (!ref) continue;
    if (out && !out.visited) out.visited = new Set();
    const text = axText(resolved, ref, undefined, null, out?.visited);
    if (text) labels.push(text);
  }
  return axSpace(labels.join(' '));
};
const axEmbedded = (n, nm, role) => {
  if (nm === 'input' || nm === 'textarea') {
    if (n.type === 'password') return '•'.repeat(n.value.length);
    if (!/^(button|reset|submit|image|checkbox|radio|file)$/.test(n.type)) return n.value;
  }
  if (nm === 'select') return [...n.selectedOptions].map(o => o.label).join(' ');
  if (/^(slider|scrollbar|spinbutton|meter)$/.test(role)) {
    const value = axAttr(n, 'aria-valuetext') || axAttr(n, 'aria-valuenow');
    if (value) return value;
    if (role === 'spinbutton' || role === 'meter') return '0';
    const min = Number(axAttr(n, 'aria-valuemin') ?? 0);
    const max = Number(axAttr(n, 'aria-valuemax') ?? 100);
    return String((min + max) / 2);
  }
  return '';
};
const axCollect = (n, out, flags, none, root = false) => {
  if (out.visited?.has(n)) return;
  if (out.ref && out.visited) out.visited.add(n);
  const k = $.kind(n);
  if (k === 3) return axAppend(out, $.data(n), none);
  if (k !== 1) return;
  if (n === out.exclude) { out.gap = true; return; }
  if (flags === undefined) flags = axFlags(n);
  if (flags < 0) return;
  const nm = $.name(n), html = $.ns(n) === 0;
  let invisible = false;
  if (!out.ref?.hidden) {
    if (flags & 8) return;
    if (axExcluded(n)) {
      if (!(flags & 16) && !axAtomic.test($.style(n, 'display'))) out.gap = true;
      return;
    }
    invisible = !!(flags & 1);
  }
  none = none || !!(flags & 8);
  let role = '';
  if (!invisible) {
    role = axExplicit(n);
    const value = axEmbedded(n, nm, role);
    if (value) return axAppend(out, value, true);
    // Never start another labelledby traversal from a reference.
    if (!root && !out.ref) {
      const label = axRefs(n, 'aria-labelledby', out);
      if (label) return axAppend(out, label, true, true);
    }
    const label = axAttr(n, 'aria-label');
    if (axClean(label)) return axAppend(out, label, true, true);
    if ($.ns(n) === 1) {
      if (nm === 'desc' && !out.ref) return;
      const title = axSvgTitle(n);
      if (title && nm !== 'title') return axAppend(out, $.text(title), true);
      if (nm === 'a' && axAttr(n, 'xlink:title')) return axAppend(out, axAttr(n, 'xlink:title'), true);
      if (nm === 'svg' && !$.first(n) && (flags & 16)) return;
    }
    if (html && (nm === 'img' || nm === 'input' && n.type === 'image')) {
      const alt = axAttr(n, 'alt');
      if (role === 'none' || role === 'presentation' || alt === '') {
        if (!(flags & 16)) out.gap = true;
        return;
      }
      if (alt) return axAppend(out, alt, true);
    }
    if (html && nm === 'input' && /^(button|submit|reset|image)$/.test(n.type) && n.value)
      return axAppend(out, n.value, true);
    if (!out.ref && /^(img|image|group|combobox|separator|progressbar|listbox)$/.test(role)) {
      const title = axAttr(n, 'title');
      if (title) return axAppend(out, title, true);
      if (role === 'listbox' || !(flags & 16)) out.gap = true;
      return;
    }
  }
  const inline = !none && (flags & 16) && (invisible || axIsInline(nm, role));
  const start = out.text.length, gap = out.gap, boxes = out.boxes;
  if (!inline) out.gap = true;
  const generated = !none && !invisible;
  const before = generated && (flags & 2) && axGenerated(n, 'before', out);
  if (!K.shadows && !treeState.anyShadows && !(html && isPermissionTag(nm))) {
    for (let c = $.first(n); c; c = $.next(c)) {
      if (!invisible || $.kind(c) === 1) axCollect(c, out, undefined, none);
    }
  } else {
    const kids = axChildren(n);
    if (!kids.length && isSlot(n) && isRoot($.root(n)) && !(flags & 6) &&
        $.style(n, 'display') === 'contents') { out.gap = gap; return; }
    for (const c of kids) if (!invisible || $.kind(c) === 1) axCollect(c, out, undefined, none);
  }
  const after = generated && (flags & 4) && axGenerated(n, 'after', out);
  if (start === out.text.length && !invisible && (nm === 'button' || nm === 'img' || role === 'button')) {
    const title = axAttr(n, 'title');
    if (title) return axAppend(out, title, true);
  }
  // An empty atomic inline vanishes, unless it contains a boundary
  // of its own (for example a line break or an embedded control).
  if (start === out.text.length && boxes === out.boxes && !inline && !none && !role && !/^(input|button|select|textarea)$/.test(nm) &&
      axAtomic.test($.style(n, 'display'))) { out.gap = gap; return; }
  if (!inline || before || after) { out.gap = true; out.boxes++; }
};
const axText = (n, ref = null, flags, exclude = null, visited = null) => {
  const out = {text:'', gap:false, boxes:0, ref, exclude, visited};
  axCollect(n, out, flags, !!ref?.none, true);
  return axSpace(out.text);
};
const axTags = {html:'none', body:'none', main:'main', nav:'navigation', aside:'complementary',
  header:'banner', footer:'contentinfo', article:'article', button:'button', textarea:'textbox',
  ul:'list', ol:'list', li:'listitem', img:'image', label:'LabelText', p:'paragraph', iframe:'Iframe',
  table:'table', tr:'row', td:'cell', th:'columnheader', option:'option', progress:'progressbar',
  dialog:'dialog', summary:'button', fieldset:'group', hr:'separator', br:'LineBreak', search:'search'};
const axFocusTags = {a:1, area:1, button:1, input:1, select:1, textarea:1, iframe:1, summary:1,
  option:1, details:1, dialog:1, audio:1, video:1, svg:1, geolocation:1, usermedia:1, install:1};
const axMaybeFocusable = (n, tag) => Object.prototype.hasOwnProperty.call(axFocusTags, tag) ||
  $.attr(n, 'tabindex') !== null || $.attr(n, 'contenteditable') !== null;
const axOwnRole = (n, tag) => {
  if (isPermissionTag(tag) && $.ns(n) === 0) return 'button';
  if (tag === 'td') {
    for (let p = n.parentElement; p; p = p.parentElement) {
      const role = axAttr(p, 'role');
      if (role === 'grid' || role === 'treegrid') return 'gridcell';
      if ($.name(p) === 'table' || role === 'table') break;
    }
  }
  if ((tag === 'section' || tag === 'form') &&
      (axClean(axAttr(n, 'aria-label')) || axRefs(n, 'aria-labelledby') || axClean(axAttr(n, 'title'))))
    return tag === 'section' ? 'region' : 'form';
  if (tag === 'g' && (axSvgTitle(n) || $.ns(n) === 1 && axAttr(n, 'aria-label') !== null)) return 'group';
  if (tag === 'image' && $.ns(n) === 1) return 'image';
  if (/^h[1-6]$/.test(tag)) return 'heading';
  if (tag === 'a' && (axAttr(n, 'href') !== null || $.ns(n) === 1 && axAttr(n, 'xlink:href') !== null)) return 'link';
  if (tag === 'select') {
    if (isList(n)) return 'listbox';
    return 'combobox';
  }
  if (tag === 'img' && axAttr(n, 'alt') === '' && !axAttr(n, 'aria-label')) return 'none';
  if (tag === 'input') {
    const type = n.type;
    if (['button', 'submit', 'reset', 'image'].includes(type)) return 'button';
    if (type === 'checkbox' || type === 'radio') return type;
    if (type === 'range') return 'slider';
    if (type === 'number') return 'spinbutton';
    if (type === 'search') return 'searchbox';
    return 'textbox';
  }
  return Object.prototype.hasOwnProperty.call(axTags, tag) ? axTags[tag] : 'generic';
};
const axRoleOf = (n, tag, inGroup) => {
  const explicit = axExplicit(n);
  if (explicit) return {__proto__:null, presentation:'none', img:'image', directory:'list'}[explicit] || explicit;
  const own = axOwnRole(n, tag);
  // A focus group gives its element and its items a role if they have none.
  if (own === 'generic') { const made = groupMade(n); if (made && made !== NO_GROUP) return made.role; }
  if (own === 'generic' && $.attr(n, 'popover') !== null && popMode(n)) return 'group';
  if (inGroup && (own === 'generic' || tag === 'button')) {
    const g = groupOf(n);
    if (g && axMaybeFocusable(n, tag) && focusable(n)) return groupMade(g).itemRole || own;
  }
  return own;
};
const axNameOf = (n, tag, role, inLabel, flags) => {
  const label = axRefs(n, 'aria-labelledby') || axSpace(axAttr(n, 'aria-label'));
  if (axClean(label)) return label;
  if (isPermissionTag(tag) && $.ns(n) === 0)
    return tag === 'geolocation' ? 'Use location' : tag === 'usermedia' ? 'Use microphone and camera' : 'Install';
  if ($.ns(n) === 1) {
    const title = axSvgTitle(n);
    if (title) return axClean(axText(title, axReference(title)));
    if (tag === 'a' && axAttr(n, 'xlink:title')) return axClean(axAttr(n, 'xlink:title'));
  }
  if (labelable(n) && (inLabel || $.attr(n, 'id') !== null || K.shadows || treeState.anyShadows)) {
    const labels = labelsOf(n);
    if (labels?.length) return axClean([...labels].map(e => axText(e, null, undefined, n)).join(' '));
  }
  if (tag === 'img' || tag === 'input' && n.type === 'image') {
    const alt = axAttr(n, 'alt');
    if (alt !== null) return alt;
  }
  if (tag === 'input' && role === 'button') return n.value;
  if (/^(button|link|heading|checkbox|radio|option|tab|menuitem|switch|cell|gridcell|columnheader|rowheader)$/.test(role)) {
    const content = axText(n, null, flags);
    if (content) return content;
  }
  return axAttr(n, 'title') || axAttr(n, 'placeholder') || '';
};
const axValue = (type, value) => ({type, value});
const axDescribe = (n, tag, role, node, focused) => {
  const prop = (name, type, v) => node.properties.push({name, value:axValue(type, v)});
  let description = axRefs(n, 'aria-describedby') || axAttr(n, 'aria-description');
  // A label can name a button input, leaving its value for the description.
  if (!description && tag === 'input' && /^(button|submit|reset)$/.test(n.type) &&
      (axClean(axAttr(n, 'aria-label')) || axRefs(n, 'aria-labelledby') || labelsOf(n)?.length))
    description = n.value;
  if (!description && node.name.value !== axAttr(n, 'title')) description = axAttr(n, 'title');
  if (description) node.description = axValue('computedString', description);
  if (n.disabled || axAttr(n, 'aria-disabled') === 'true') prop('disabled', 'boolean', true);
  else if (axMaybeFocusable(n, tag) && focusable(n)) prop('focusable', 'boolean', true);
  if (n === focused) prop('focused', 'boolean', true);
  if (role === 'heading') prop('level', 'integer', +axAttr(n, 'aria-level') || +tag[1] || 2);
  if (/^(checkbox|radio|switch|menuitemcheckbox|menuitemradio)$/.test(role))
    prop('checked', 'tristate', n.indeterminate ? 'mixed' : axAttr(n, 'aria-checked') || String(!!n.checked));
  if (role === 'option') prop('selected', 'boolean', !!n.selected || axAttr(n, 'aria-selected') === 'true');
  if (axAttr(n, 'aria-expanded') !== null) prop('expanded', 'booleanOrUndefined', axAttr(n, 'aria-expanded') === 'true');
  if (/^(textbox|searchbox|combobox|slider|spinbutton)$/.test(role)) {
    const v = axAttr(n, 'aria-valuetext') ?? axAttr(n, 'aria-valuenow') ?? n.value ?? '';
    node.value = axValue('string', n.type === 'password' ? '•'.repeat(v.length) : String(v));
    prop('readonly', 'boolean', !!n.readOnly || axAttr(n, 'aria-readonly') === 'true');
    prop('required', 'boolean', !!n.required || axAttr(n, 'aria-required') === 'true');
    if (role === 'textbox') prop('multiline', 'boolean', tag === 'textarea' || axAttr(n, 'aria-multiline') === 'true');
  }
};
const readAccessibility = ({method, frameId, base, offset, target, depth, role, accessibleName, fetchRelatives, rootOnly}) => {
  const index = new Map(), queue = [document, null, 0];
  const focused = $.focus();
  const hasShadows = !!(K.shadows || treeState.anyShadows);
  for (let i = 0; i < queue.length; i += 3) {
    const n = queue[i], parent = queue[i + 1], anc = queue[i + 2];
    const kind = $.kind(n);
    if (kind !== 9 && kind !== 3 && kind !== 1) continue;
    if (kind === 3 && !axClean($.data(n))) continue;
    const tag = kind === 1 ? $.name(n) : '';
    let flags = -2;
    if (kind === 1) {
      if (tag === 'head' || tag === 'script' || tag === 'style' || tag === 'template') continue;
      flags = axFlags(n);
      if ((flags & 1) || axExcluded(n)) continue;
    }
    if (parent && rootOnly) {
      parent.childIds.push(base + '.' + ($.backendId(n) + offset));
      continue;
    }
    const r = kind === 9 ? 'RootWebArea' : kind === 3 ? 'StaticText' : axRoleOf(n, tag, (anc & 1) !== 0);
    const id = $.backendId(n) + offset;
    const node = {nodeId: base + '.' + id, backendDOMNodeId:id, ignored:r === 'none',
      role:axValue(kind === 1 ? 'role' : 'internalRole', r), childIds:[], properties:[]};
    if (parent) { node.parentId = parent.nodeId; parent.childIds.push(node.nodeId); }
    else node.frameId = frameId;
    if (!node.ignored) {
      const name = kind === 9 ? document.title : kind === 3 ? $.data(n) : axNameOf(n, tag, r, (anc & 2) !== 0, flags);
      node.name = axValue('computedString', name);
      if (kind === 1) axDescribe(n, tag, r, node, focused);
    }
    index.set(node.nodeId, node);
    if (kind !== 3) {
      let nextAnc = anc;
      if (kind === 1) {
        if ((anc & 1) === 0 && $.attr(n, 'focusgroup') !== null) nextAnc |= 1;
        if ((anc & 2) === 0 && tag === 'label' && $.ns(n) === 0) nextAnc |= 2;
      }
      if (!hasShadows && !(kind === 1 && (tag === 'slot' || (isPermissionTag(tag) && $.ns(n) === 0)))) {
        for (let c = $.first(n); c; c = $.next(c)) queue.push(c, node, nextAnc);
      } else {
        for (const child of axChildren(n)) queue.push(child, node, nextAnc);
      }
    }
  }
  const root = index.get(base + '.' + ($.backendId(document) + offset));
  if (method === 'updates') return index;
  if (method === 'getRootAXNode') return {node:root};
  const first = target ? index.get(target) : root;
  // A DOM handle can still resolve after its node leaves the accessible tree.
  if (!first && method === 'getPartialAXTree' && target) {
    return {nodes:[{nodeId:target, backendDOMNodeId:Number(target.split('.')[1]),
      ignored:true, role:axValue('role','none'), childIds:[], properties:[]}]};
  }
  if (!first) return {nodes:[]};
  const nodes = [];
  if (method === 'getAXNodeAndAncestors' || method === 'getPartialAXTree') {
    nodes.push(first);
    if (method === 'getPartialAXTree') {
      if (!fetchRelatives) return {nodes};
      for (const id of first.childIds) nodes.push(index.get(id));
    }
    for (let p = index.get(first.parentId); p; p = index.get(p.parentId)) nodes.push(p);
  } else {
    const todo = [[first, 0]];
    for (let i = 0; i < todo.length; ++i) {
      const [node, level] = todo[i];
      if (method === 'queryAXTree') {
        if ((role === undefined || node.role.value === role) &&
            (accessibleName === undefined || node.name?.value === accessibleName)) nodes.push(node);
      } else if (method !== 'getChildAXNodes' || i) nodes.push(node);
      if (level >= depth && !node.ignored) continue;
      for (const id of node.childIds) todo.push([index.get(id), level + (node.ignored ? 0 : 1)]);
    }
  }
  return {nodes};
};
if (K._prejit) K._prejit.push(
  G.getComputedStyle, axSpace, axClean, axInternal, axAttr, axExcluded, axFlags, axChildren, axGenerated,
  axExplicit, axAppend, axReference, axEmbedded, axCollect,
  axSvgTitle, axIsInline, axText, axRefs, axMaybeFocusable, axOwnRole, axRoleOf, axNameOf, axValue, axDescribe, readAccessibility
);

// Keep serialized values for inspected nodes only. Snapshot queries do
// not subscribe the entire tree. One rebuild serves all clients that have
// expanded nodes in this document, and only while the document changes.
let axClients, axFrame, axVersion;
const updateAX = version => {
  if (version === axVersion) return;
  axVersion = version;
  let rootOnly = true;
  for (const seen of axClients.values()) {
    if (seen.size > 1 || !seen.has(axFrame.root)) { rootOnly = false; break; }
  }
  const current = readAccessibility({...axFrame, method:'updates', rootOnly});
  for (const [session, seen] of axClients) {
    const nodes = [];
    for (const [id, snapshot] of seen) {
      const node = current.get(id);
      if (!node) { seen.delete(id); continue; }
      const next = JSON.stringify(node);
      if (next !== snapshot) { seen.set(id, next); nodes.push(node); }
    }
    if (nodes.length) $.post('axNodes', JSON.stringify({session, base:axFrame.base, nodes}));
  }
};
forHost.accessibility = args => {
  const {method, frameId, base, offset, watch} = args;
  const result = readAccessibility({...args, rootOnly:method === 'getRootAXNode'});
  if (watch?.length) {
    if (!axClients) {
      axClients = new Map();
      axFrame = {frameId,base,offset,root:base + '.' + ($.backendId(document) + offset)};
      axVersion = $.renderVersion();
      K.updateAX = updateAX;
    }
    for (const session of watch) {
      let seen = axClients.get(session);
      if (!seen) axClients.set(session, seen = new Map());
      for (const node of result.nodes || [result.node]) seen.set(node.nodeId, JSON.stringify(node));
    }
  }
  return result;
};
forHost.releaseAX = session => {
  if (axClients?.delete(session) && axClients.size === 0)
    axClients = axFrame = K.updateAX = null;
};
hide(Document.prototype, K.ARIA_NOTIFY_IN, (target, announcement, priority) => {
  if (K.left) return;
  if ($.kind(target) === 1 && !$.connected(target)) return;
  if ($.kind(target) === 9 && (target !== document || docInfo(target))) return;
  $.post('ariaNotify', JSON.stringify({ backendId: $.backendId(target), announcement, priority }));
});
