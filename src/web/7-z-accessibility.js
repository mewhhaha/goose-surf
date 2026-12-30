// A document-local snapshot for CDP. Use the same backend ids as DOM.resolveNode.
// Rebuild on demand so script changes to text, labels and form state are visible.
const axClean = s => (s || '').replace(/\s+/g, ' ').trim();
const axInternal = (n, k) => (watchCustom() ? (n[ATTACHED_INTERNALS]?.[INTERNALS_TARGET].aria[k] ?? null) : null);
const axAttr = (n, k) => $.attr(n, k) ?? axInternal(n, k);
const axHidden = (n, flags) => {
  if (axAttr(n, 'aria-hidden') === 'true' || axAttr(n, 'inert') !== null) return true;
  if (flags === undefined) flags = $.style(n, 4);
  if (flags >= 0) return (flags & 1) !== 0;
  return $.style(n, 'display') === 'none' || $.style(n, 'visibility') === 'hidden';
};
const axChildren = n => {
  if ($.kind(n) === 1) {
    if (isPermissionTag($.name(n)) && $.ns(n) === 0) return [];
    const shadow = $.shadow(n, false);
    if (shadow) return $.kids(shadow, false);
    if ($.name(n) === 'slot') return n.assignedNodes({flatten:true});
  }
  return $.kids(n, false);
};
const axNoInlineTags = {
  br: 1, wbr: 1, hr: 1, img: 1, input: 1, textarea: 1, select: 1, button: 1,
  iframe: 1, video: 1, audio: 1, canvas: 1, object: 1, embed: 1, meter: 1, progress: 1,
};
const axControlRoles = /^(button|checkbox|combobox|img|image|listbox|menuitem|menuitemcheckbox|menuitemradio|option|radio|scrollbar|searchbox|slider|spinbutton|switch|tab|textbox|treeitem)$/;
const axInDisplayNone = n => {
  for (let cur = n; cur; ) {
    if ($.kind(cur) === 1) {
      const f = $.style(cur, 4);
      if (f >= 0 ? (f & 8) !== 0 : (!$.style(cur, 'display') || $.style(cur, 'display') === 'none')) return true;
    }
    const p = ((K.shadows || treeState.anyShadows) && slotFor(cur, true)) || $.parent(cur);
    cur = p ? ($.kind(p) === 11 ? $.hostOf(p) : p) : ($.kind(cur) === 11 ? $.hostOf(cur) : null);
  }
  return false;
};
const axGenerated = (n, pseudo, inNone = false) => {
  if (inNone) return '';
  const content = $.style(n, 'content', pseudo);
  if (!content || content === 'none' || content === 'normal') return '';
  const disp = $.style(n, 'display', pseudo);
  if (!disp || disp === 'none') return '';
  const literal = /^(["'])(.*)\1$/.exec(content);
  if (!literal) return '';
  const text = literal[2].replace(/\\(["'\\])/g, '$1');
  return disp === 'inline' ? text : text ? ' ' + text + ' ' : ' ';
};
const axSvgTitle = n => axChildren(n).find(e => $.kind(e) === 1 && $.name(e) === 'title');
const axIsInline = (n, nm, flags, inNone) => {
  if (inNone) return false;
  const dispInline = flags >= 0 ? (flags & 16) !== 0 : $.style(n, 'display') === 'inline';
  if (!dispInline) return false;
  if ($.ns(n) === 0 && Object.prototype.hasOwnProperty.call(axNoInlineTags, nm)) return false;
  const explicit = axClean(axAttr(n, 'role')).split(' ')[0];
  if (explicit && axControlRoles.test(explicit)) return false;
  return true;
};
const axText = (n, referenced = false, knownFlags = -2, inNone = false) => {
  const k = $.kind(n);
  if (k === 3) return $.data(n);
  if (k !== 1) return '';
  const nm = $.name(n);
  const html = $.ns(n) === 0;
  let flags = knownFlags;
  let dispNone = false;
  if (!referenced || !inNone) {
    if (flags === -2) flags = $.style(n, 4);
    dispNone = flags >= 0 ? (flags & 8) !== 0 : (!$.style(n, 'display') || $.style(n, 'display') === 'none');
    if (!referenced) {
      if (dispNone) return '';
      if (axAttr(n, 'aria-hidden') === 'true' || axAttr(n, 'inert') !== null ||
          (flags >= 0 ? (flags & 1) !== 0 : $.style(n, 'visibility') === 'hidden')) {
        return axIsInline(n, nm, flags, false) ? '' : ' ';
      }
    }
  }
  const childNone = inNone || dispNone;
  if ($.ns(n) === 1 && !axAttr(n, 'aria-label')) {
    const title = axSvgTitle(n);
    if (title && nm !== 'title') return ' ' + $.text(title) + ' ';
    if (nm === 'a' && axAttr(n, 'xlink:title')) return ' ' + axAttr(n, 'xlink:title') + ' ';
  }
  if (html && nm === 'img' && axAttr(n, 'alt') === '' && !axClean(axAttr(n, 'aria-label'))) return '';
  const direct = axClean(axAttr(n, 'aria-label')) || axAttr(n, 'alt');
  if (direct) return ' ' + direct + ' ';
  const inline = axIsInline(n, nm, flags, childNone);
  const before = childNone ? '' : (flags < 0 || (flags & 2) ? axGenerated(n, 'before', false) : '');
  const after = childNone ? '' : (flags < 0 || (flags & 4) ? axGenerated(n, 'after', false) : '');
  let mid = '';
  if (!K.shadows && !treeState.anyShadows && nm !== 'slot' && !(isPermissionTag(nm) && html)) {
    const first = $.first(n);
    if (first) {
      if (!$.next(first) && $.kind(first) === 3) mid = $.data(first);
      else if (childNone) {
        let i = 0;
        for (let c = first; c; c = $.next(c)) {
          if (i++) mid += ' ';
          mid += axText(c, referenced, -2, true);
        }
      } else {
        for (let c = first; c; c = $.next(c)) mid += axText(c, referenced, -2, false);
      }
    }
  } else {
    const kids = axChildren(n);
    if (html && nm === 'slot' && !kids.length && !before && !after) return '';
    if (childNone) mid = kids.map(c => axText(c, referenced, -2, true)).join(' ');
    else for (const c of kids) mid += axText(c, referenced, -2, false);
  }
  const out = before + mid + after;
  if (inline) return out;
  if (childNone) return out ? ' ' + out + ' ' : '';
  return out ? ' ' + out + ' ' : ' ';
};
const axRefs = (n, key) => {
  const targets = ariaTargets(n, key) || axInternal(n, key);
  if (!targets) return '';
  // Reflection returns the host. Accessible text follows its shadow reference target.
  const labels = [];
  for (const target of targets) {
    const resolved = resolveRefFinal(target);
    if (resolved) labels.push(axText(resolved, true, -2, axInDisplayNone(resolved)));
  }
  return axClean(labels.join(' '));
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
  if (tag === 'select') return n.multiple || n.size > 1 ? 'listbox' : 'combobox';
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
  const explicit = axClean(axAttr(n, 'role')).split(' ')[0];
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
  const label = axRefs(n, 'aria-labelledby') || axClean(axAttr(n, 'aria-label'));
  if (label) return label;
  if (isPermissionTag(tag) && $.ns(n) === 0)
    return tag === 'geolocation' ? 'Use location' : tag === 'usermedia' ? 'Use microphone and camera' : 'Install';
  if ($.ns(n) === 1) {
    const title = axSvgTitle(n);
    if (title) return axClean(axText(title, true));
    if (tag === 'a' && axAttr(n, 'xlink:title')) return axClean(axAttr(n, 'xlink:title'));
  }
  if (labelable(n) && (inLabel || $.attr(n, 'id') !== null || K.shadows || treeState.anyShadows)) {
    const labels = labelsOf(n);
    if (labels?.length) return axClean([...labels].map(e => axText(e)).join(' '));
  }
  if (tag === 'img' || tag === 'input' && n.type === 'image') return axAttr(n, 'alt') || '';
  if (tag === 'input' && role === 'button') return n.value;
  if (/^(button|link|heading|checkbox|radio|option|tab|menuitem|switch|cell|gridcell|columnheader|rowheader)$/.test(role)) {
    const content = axClean(axText(n, false, flags));
    if (content) return content;
  }
  return axAttr(n, 'title') || axAttr(n, 'placeholder') || '';
};
const axValue = (type, value) => ({type, value});
const axDescribe = (n, tag, role, node, focused) => {
  const prop = (name, type, v) => node.properties.push({name, value:axValue(type, v)});
  const description = axRefs(n, 'aria-describedby') || axAttr(n, 'aria-description');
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
      flags = $.style(n, 4);
      if (axHidden(n, flags)) continue;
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
  G.getComputedStyle, axClean, axInternal, axAttr, axHidden, axChildren, axInDisplayNone, axGenerated,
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
