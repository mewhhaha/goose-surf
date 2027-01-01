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
// The roles that an author can give. An abstract or unknown token is skipped.
const axRoles = new Set(('alert alertdialog application article banner blockquote button caption cell checkbox code columnheader ' +
  'combobox comment complementary contentinfo definition deletion dialog directory document emphasis feed figure form generic grid ' +
  'gridcell group heading image img insertion link list listbox listitem log main mark marquee math menu menubar menuitem ' +
  'menuitemcheckbox menuitemradio meter navigation none note option paragraph presentation progressbar radio radiogroup region row ' +
  'rowgroup rowheader scrollbar search searchbox sectionfooter sectionheader separator slider spinbutton status strong subscript ' +
  'suggestion superscript switch tab table tablist tabpanel term textbox time timer toolbar tooltip tree treegrid treeitem ' +
  'graphics-document graphics-object graphics-symbol doc-abstract doc-acknowledgments doc-afterword doc-appendix doc-backlink ' +
  'doc-biblioentry doc-bibliography doc-biblioref doc-chapter doc-colophon doc-conclusion doc-cover doc-credit doc-credits ' +
  'doc-dedication doc-endnote doc-endnotes doc-epigraph doc-epilogue doc-errata doc-example doc-footnote doc-foreword ' +
  'doc-glossary doc-glossref doc-index doc-introduction doc-noteref doc-notice doc-pagebreak doc-pagefooter doc-pageheader ' +
  'doc-pagelist doc-part doc-preface doc-prologue doc-pullquote doc-qna doc-subtitle doc-tip doc-toc').split(' '));
const axExplicit = (n, usable) => {
  const value = axAttr(n, 'role');
  if (!value) return '';
  for (const token of lc(axClean(value)).split(' ')) if (axRoles.has(token) && (!usable || usable(token))) return token;
  return '';
};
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
// HTML-AAM's role of each element. Where ARIA has none, it is Chromium's own word.
const axTags = {html:'none', body:'none', main:'main', nav:'navigation',
  article:'article', button:'button', textarea:'textbox',
  ul:'list', ol:'list', menu:'list', dir:'list', label:'LabelText', p:'paragraph', iframe:'Iframe',
  table:'table', thead:'rowgroup', tbody:'rowgroup', tfoot:'rowgroup', tr:'row', caption:'caption',
  option:'option', optgroup:'group', progress:'progressbar', meter:'meter', output:'status',
  dialog:'dialog', details:'group', fieldset:'group', legend:'Legend', hr:'separator', br:'LineBreak', search:'search', form:'form',
  abbr:'Abbr', address:'group', audio:'Audio', blockquote:'blockquote', canvas:'Canvas', code:'code', dd:'definition',
  del:'deletion', dfn:'term', dl:'DescriptionList', dt:'term', em:'emphasis', embed:'EmbeddedObject', figcaption:'Figcaption',
  figure:'figure', hgroup:'group', ins:'insertion', mark:'mark', ruby:'Ruby', s:'deletion', strong:'strong', sub:'subscript',
  sup:'superscript', time:'time', video:'Video'};
const axMath = {annotation:'Text', 'annotation-xml':'Row', maction:'Row', math:'Math', merror:'Row', mfrac:'Fraction',
  mi:'Identifier', mmultiscripts:'Multiscripts', mn:'Number', mo:'Operator', mover:'Over', mpadded:'Row', mphantom:'Row',
  mprescripts:'PrescriptDelimiter', mroot:'Root', mrow:'Row', ms:'StringLiteral', msqrt:'SquareRoot', mstyle:'Row', msub:'Sub',
  msubsup:'SubSup', msup:'Sup', mtable:'Table', mtd:'TableCell', mtext:'Text', mtr:'TableRow', munder:'Under',
  munderover:'UnderOver', none:'NoneScript', semantics:'Row'};
const axInputs = {button:'button', submit:'button', reset:'button', image:'button', checkbox:'checkbox', radio:'radio',
  range:'slider', number:'spinbutton', search:'searchbox', color:'ColorWell', date:'Date', 'datetime-local':'DateTime',
  month:'DateTime', week:'DateTime', time:'InputTime'};
const axFocusTags = {a:1, area:1, button:1, input:1, select:1, textarea:1, iframe:1, summary:1,
  option:1, details:1, dialog:1, audio:1, video:1, svg:1, geolocation:1, usermedia:1, install:1};
const axMaybeFocusable = (n, tag) => Object.prototype.hasOwnProperty.call(axFocusTags, tag) ||
  $.attr(n, 'tabindex') !== null || $.attr(n, 'contenteditable') !== null;
const axNamed = n => !!(axClean(axAttr(n, 'aria-label')) || axRefs(n, 'aria-labelledby') || axClean(axAttr(n, 'title')));
// The nearest ancestor in the flat tree that is one of these elements or has one of these roles.
const axWithin = (n, test) => {
  for (let p = flatUp(n); p; p = flatUp(p)) if ($.kind(p) === 1 && test.test(axExplicit(p) || ($.ns(p) === 0 ? $.name(p) : ''))) return true;
  return false;
};
const axSections = /^(article|aside|complementary|nav|navigation|section|region)$/;
const axSectionsOrMain = /^(article|aside|complementary|main|nav|navigation|section|region)$/;
// The first child of this name that shows: a fieldset's legend or a table's caption.
const axPart = (n, name) => {
  for (const c of axChildren(n)) if ($.kind(c) === 1 && $.ns(c) === 0 && $.name(c) === name && !axReference(c)?.hidden) return c;
  return null;
};
// The elements whose role depends on more than their name.
const axDepends = new Set('a area aside footer g h1 h2 h3 h4 h5 h6 header image img input li section select summary td th'.split(' '));
const axOwnRole = (n, tag) => {
  const ns = $.ns(n);
  if (ns === 2) {
    if (tag === 'a' && axAttr(n, 'href') !== null) return 'link';
    return Object.prototype.hasOwnProperty.call(axMath, tag) ? 'MathML' + axMath[tag] : 'generic';
  }
  if (isPermissionTag(tag) && ns === 0) return 'button';
  if (!axDepends.has(tag)) return Object.prototype.hasOwnProperty.call(axTags, tag) ? axTags[tag] : 'generic';
  if (tag === 'td' || tag === 'th') {
    let cell = 'cell';
    for (let p = n.parentElement; p; p = p.parentElement) {
      const role = axExplicit(p);
      if (role === 'grid' || role === 'treegrid') { cell = 'gridcell'; break; }
      if ($.name(p) === 'table' && (role === 'none' || role === 'presentation') && !axNeeded(p, 'table')) return 'generic';
      if ($.name(p) === 'table' || role === 'table') break;
    }
    if (tag === 'td') return cell;
    const scope = lc(axAttr(n, 'scope'));
    if (scope === 'row' || scope === 'rowgroup') return 'rowheader';
    // With no scope, a header among data cells is that row's.
    return scope !== 'col' && scope !== 'colgroup' && $.kids($.parent(n), false).some(c => $.name(c) === 'td') ? 'rowheader' : 'columnheader';
  }
  if (tag === 'li') {
    const list = flatUp(n), role = list && $.kind(list) === 1 ? axExplicit(list) : '';
    return role === 'none' || role === 'presentation' ? axNeeded(list, $.name(list)) ? 'listitem' : 'generic' : 'listitem';
  }
  if (tag === 'section') return axNamed(n) ? 'region' : 'generic';
  if (tag === 'aside') return axWithin(n, axSections) && !axNamed(n) ? 'generic' : 'complementary';
  if (tag === 'header') return axWithin(n, axSectionsOrMain) ? 'sectionheader' : 'banner';
  if (tag === 'footer') return axWithin(n, axSectionsOrMain) ? 'sectionfooter' : 'contentinfo';
  if (tag === 'summary') {
    const details = $.parent(n);
    return details && $.kind(details) === 1 && $.name(details) === 'details' &&
      $.kids(details, false).find(c => $.kind(c) === 1 && $.name(c) === 'summary') === n ? 'button' : 'generic';
  }
  if (tag === 'g' && (axSvgTitle(n) || ns === 1 && axAttr(n, 'aria-label') !== null)) return 'group';
  if (tag === 'image' && ns === 1) return 'image';
  if (/^h[1-6]$/.test(tag)) return 'heading';
  if ((tag === 'a' || tag === 'area') && (axAttr(n, 'href') !== null || ns === 1 && axAttr(n, 'xlink:href') !== null)) return 'link';
  if (tag === 'select') {
    if (isList(n)) return 'listbox';
    return 'combobox';
  }
  if (tag === 'img' && axAttr(n, 'alt') === '' && !axClean(axAttr(n, 'aria-label')) && !axRefs(n, 'aria-labelledby')) return 'none';
  if (tag === 'input') {
    const type = n.type;
    if (/^(text|search|tel|url|email)$/.test(type) && n.list) return 'combobox';
    return Object.prototype.hasOwnProperty.call(axInputs, type) ? axInputs[type] : 'textbox';
  }
  return tag === 'img' ? 'image' : 'generic';
};
// An element that takes focus or has a global ARIA attribute can't be presentational.
const axGlobal = new Set(('aria-atomic aria-braillelabel aria-brailleroledescription aria-busy aria-controls aria-current aria-describedby ' +
  'aria-description aria-details aria-dropeffect aria-flowto aria-grabbed aria-keyshortcuts aria-label aria-labelledby aria-live ' +
  'aria-owns aria-relevant aria-roledescription').split(' '));
const axNeeded = (n, tag) => $.attrNames(n).some(name => axGlobal.has(name)) || axMaybeFocusable(n, tag) && focusable(n);
const axRoleOf = (n, tag, inGroup) => {
  const explicit = axAttr(n, 'role') && axExplicit(n, role => role === 'region' || role === 'form' ? axNamed(n) :
    role === 'none' || role === 'presentation' ? !axNeeded(n, tag) : true);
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
// What labels an element by the rules of HTML.
const axLabels = (n, tag, inLabel) => {
  if (labelable(n) && (inLabel || $.attr(n, 'id') !== null || K.shadows || treeState.anyShadows)) {
    const labels = labelsOf(n);
    if (labels?.length) return [...labels];
  }
  const part = tag === 'fieldset' ? 'legend' : tag === 'table' ? 'caption' : '', named = part && $.ns(n) === 0 ? axPart(n, part) : null;
  return named && [named];
};
// Without another name, these are called what they contain.
const axContents = new Set(('button link heading checkbox radio option tab menuitem menuitemcheckbox menuitemradio switch cell gridcell ' +
  'columnheader rowheader tooltip treeitem').split(' '));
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
  const labels = axLabels(n, tag, inLabel);
  if (labels) {
    const text = axClean(labels.map(e => axText(e, null, undefined, n)).join(' '));
    if (text || labelable(n)) return text;
  }
  if (tag === 'img' || tag === 'area' || tag === 'input' && n.type === 'image') {
    const alt = axAttr(n, 'alt');
    if (alt !== null) return alt;
  }
  if (tag === 'optgroup' && axAttr(n, 'label')) return axAttr(n, 'label');
  if (tag === 'input' && /^(button|submit|reset)$/.test(n.type)) {
    const text = axAttr(n, 'value') ?? {__proto__:null, submit:'Submit', reset:'Reset'}[n.type];
    if (text) return text;
  }
  if (axContents.has(role) || role === 'row' && tag !== 'tr') {
    const content = axText(n, null, flags);
    if (content) return content;
  }
  return axAttr(n, 'title') || axAttr(n, 'placeholder') || axAttr(n, 'aria-placeholder') || '';
};
// An area has no box. It shows as part of the image that uses its map.
const axMapped = n => {
  const map = $.closest(n, 'map'), name = map && $.attr(map, 'name');
  const img = name && $.query($.root(n), 'img', true).find(i => $.attr(i, 'usemap') === '#' + name);
  return !!img && !axReference(img)?.hidden;
};
const axValue = (type, value) => ({type, value});
// What the author says in aria-* attributes, or by the element's internals. Most elements say nothing.
const axSaid = n => {
  let said = null;
  for (const name of $.attrNames(n)) if (name.startsWith('aria-')) (said ??= {__proto__:null})[name] = $.attr(n, name);
  const own = watchCustom() && n[ATTACHED_INTERNALS]?.[INTERNALS_TARGET].aria;
  if (own) for (const name of Object.keys(own)) if (own[name] !== null && name !== 'role') (said ??= {__proto__:null})[name] ??= own[name];
  return said;
};
const axNone = {__proto__:null};
const axNumber = text => (axClean(text) === '' || Number.isNaN(+text) ? null : +text);
// The bounds and value of a range. HTML's own come before the author's.
const axRange = (n, tag, role, said) => {
  if ($.ns(n) === 0) {
    if (tag === 'meter') return {min:n.min, max:n.max, now:n.value};
    if (tag === 'progress') return {min:0, max:n.max, now:$.attr(n, 'value') === null ? null : n.value};
    if (tag === 'input' && (n.type === 'range' || n.type === 'number')) {
      const range = n.type === 'range';
      return {min:axNumber(n.min) ?? (range ? 0 : null), max:axNumber(n.max) ?? (range ? 100 : null), now:axNumber(n.value)};
    }
  }
  const open = role === 'spinbutton';
  const min = axNumber(said['aria-valuemin']) ?? (open ? null : 0), max = axNumber(said['aria-valuemax']) ?? (open ? null : 100);
  const now = axNumber(said['aria-valuenow']) ?? (open ? 0 : role === 'progressbar' ? null : role === 'meter' ? min : (min + max) / 2);
  return {min, max, now};
};
const axLists = new Set(['inline', 'list', 'both']), axPopups = new Set(['menu', 'listbox', 'tree', 'grid', 'dialog']);
const axLying = {__proto__:null, scrollbar:'vertical', slider:'horizontal', separator:'horizontal', listbox:'vertical', menu:'vertical',
  menubar:'horizontal', tablist:'horizontal', toolbar:'horizontal', tree:'vertical', treegrid:'', radiogroup:'', combobox:''};
const axLive = {__proto__:null, alert:'assertive', log:'polite', status:'polite'};
const axReferences = [['aria-activedescendant', 'activedescendant', 'idref'], ['aria-controls', 'controls', 'idrefList'],
  ['aria-describedby', 'describedby', 'idrefList'], ['aria-details', 'details', 'idrefList'], ['aria-errormessage', 'errormessage', 'idrefList'],
  ['aria-flowto', 'flowto', 'idrefList'], ['aria-labelledby', 'labelledby', 'nodeList'], ['aria-owns', 'owns', 'idrefList']];
// HTML's own labels are a relation too.
const axLabelled = axReferences.filter(r => r[1] === 'labelledby');
// The elements that are valid or not.
const axChecked = new Set(['input', 'select', 'textarea', 'button', 'output', 'fieldset']);
// The roles that come with properties, and the elements that do whatever their role is. The others
// have some only if their author says so.
const axTelling = new Set(('alert alertdialog button checkbox columnheader combobox dialog grid gridcell heading link listbox log menu ' +
  'menubar menuitemcheckbox menuitemradio meter option progressbar radio radiogroup rowheader scrollbar searchbox separator slider ' +
  'spinbutton status switch tablist textbox toolbar tree treegrid treeitem ' +
  'fieldset input output progress select summary table textarea').split(' '));
// The properties that only the author's words or the element's role give, in the protocol's terms.
const axProperties = (n, tag, role, said, prop, offset, inLabel) => {
  const word = name => { const text = said['aria-' + name]; return text === undefined ? '' : lc(axClean(text)); };
  const says = (name, text) => word(name) === text;
  // Whether the author says anything, and whether the role has properties of its own.
  const any = said !== axNone, telling = axTelling.has(role);
  if (any && says('busy', 'true')) prop('busy', 'boolean', true);
  const live = any && word('live') || axLive[role];
  if (live === 'polite' || live === 'assertive') {
    prop('live', 'token', live);
    prop('atomic', 'boolean', said['aria-atomic'] === undefined ? role === 'alert' || role === 'status' : says('atomic', 'true'));
    prop('relevant', 'tokenList', word('relevant') || 'additions text');
  }
  const native = axChecked.has(tag) && $.ns(n) === 0;
  let invalid = any ? word('invalid') : '';
  if (invalid) invalid = invalid === 'false' || invalid === 'undefined' ? 'false' : 'true';
  else if (native) invalid = validates(n) && !isValid(n) ? 'true' : 'false';
  if (invalid) prop('invalid', 'token', invalid);
  if (said['aria-keyshortcuts'] && axClean(said['aria-keyshortcuts'])) prop('keyshortcuts', 'string', said['aria-keyshortcuts']);
  if (said['aria-roledescription'] && axClean(said['aria-roledescription'])) prop('roledescription', 'string', said['aria-roledescription']);
  if (isEditable(n) && !/^(Date|DateTime|InputTime)$/.test(role)) prop('editable', 'token', 'plaintext');
  else if ($.attr(n, 'contenteditable') !== null && n.isContentEditable) prop('editable', 'token', 'richtext');
  if (telling && /^(combobox|textbox|searchbox)$/.test(role)) {
    if (axLists.has(word('autocomplete'))) prop('autocomplete', 'token', word('autocomplete'));
    else if (tag === 'input' && n.list) prop('autocomplete', 'token', 'list');
  }
  const popup = any ? word('haspopup') : '';
  if (popup === 'true' || axPopups.has(popup)) prop('hasPopup', 'token', popup === 'true' ? 'menu' : popup);
  else if (role === 'combobox') prop('hasPopup', 'token', tag === 'select' ? 'menu' : 'listbox');
  if (any && /^(comment|listitem|row|treeitem)$/.test(role) && axNumber(said['aria-level']) > 0) prop('level', 'integer', +said['aria-level']);
  if (telling && /^(grid|listbox|tablist|tree|treegrid)$/.test(role))
    prop('multiselectable', 'boolean', tag === 'select' ? !!n.multiple : says('multiselectable', 'true'));
  if (axLying[role] !== undefined) {
    const lying = word('orientation');
    if (lying === 'horizontal' || lying === 'vertical') prop('orientation', 'token', lying);
    else if (axLying[role] && lying !== 'undefined') prop('orientation', 'token', axLying[role]);
  }
  if (telling && /^(meter|progressbar|scrollbar|slider|spinbutton)$/.test(role) || role === 'separator' && $.attr(n, 'tabindex') !== null && focusable(n)) {
    const {min, max, now} = axRange(n, tag, role, said);
    if (min !== null) prop('valuemin', 'number', min);
    if (max !== null) prop('valuemax', 'number', max);
    if (axClean(said['aria-valuetext'])) prop('valuetext', 'string', said['aria-valuetext']);
    prop('value', 'number', now);
  }
  if (any && role === 'button' && /^(true|false|mixed)$/.test(word('pressed'))) prop('pressed', 'tristate', word('pressed'));
  if (any && /^(columnheader|gridcell|row|rowheader|tab|treeitem)$/.test(role) && /^(true|false)$/.test(word('selected')))
    prop('selected', 'boolean', says('selected', 'true'));
  if (role === 'dialog' || role === 'alertdialog') prop('modal', 'boolean', says('modal', 'true') || isDialog(n) && isModal(n));
  for (const [key, name, type] of any ? axReferences : axLabelled) {
    let targets = said[key] === undefined ? null : typeof said[key] === 'string' ? ariaTargets(n, key) : said[key];
    // A message about an error is there only while there is one.
    if (name === 'errormessage' && invalid !== 'true') targets = null;
    if (name === 'labelledby' && !targets?.length) targets = axLabels(n, tag, inLabel);
    if (!targets?.length) continue;
    const nodes = targets.map(resolveRefFinal).filter(Boolean);
    if (nodes.length) prop(name, type, type === 'nodeList' ? undefined : typeof said[key] === 'string' ? said[key] : '',
      nodes.map(t => ({backendDOMNodeId:$.backendId(t) + offset, idref:$.attr(t, 'id') ?? undefined})));
  }
  if (role === 'link') {
    const href = n.href;
    if (href) prop('url', 'string', $.ns(n) === 1 ? resolved(axAttr(n, 'href') ?? axAttr(n, 'xlink:href'), n) ?? '' : String(href));
  }
};
const axDescribe = (n, tag, role, node, focused, offset, inLabel, readonlyGrid) => {
  const prop = (name, type, v, relatedNodes) => {
    if (name === 'value') { if (v !== null) node.value = axValue(type, v); }
    else node.properties.push({name, value:relatedNodes ? {type, value:v, relatedNodes} : axValue(type, v)});
  };
  const words = axSaid(n), said = words ?? axNone;
  let description = words && (axRefs(n, 'aria-describedby') || axAttr(n, 'aria-description'));
  // A label can name a button input, leaving its value for the description.
  if (!description && tag === 'input' && /^(button|submit|reset)$/.test(n.type) &&
      (axClean(axAttr(n, 'aria-label')) || axRefs(n, 'aria-labelledby') || labelsOf(n)?.length))
    description = n.value;
  if (!description && node.name.value !== axAttr(n, 'title')) description = axAttr(n, 'title');
  if (description) node.description = axValue('computedString', description);
  if (n.disabled || said['aria-disabled'] === 'true') prop('disabled', 'boolean', true);
  else if (axMaybeFocusable(n, tag) && focusable(n)) prop('focusable', 'boolean', true);
  if (n === focused) prop('focused', 'boolean', true);
  if (!words && !axTelling.has(role) && !axTelling.has(tag) && $.attr(n, 'contenteditable') === null && !(watchCustom() && labelable(n))) return;
  if (role === 'heading') prop('level', 'integer', +axAttr(n, 'aria-level') || +tag[1] || 2);
  if (/^(checkbox|radio|switch|menuitemcheckbox|menuitemradio)$/.test(role) || /^(option|treeitem)$/.test(role) && axAttr(n, 'aria-checked')) {
    const own = tag === 'input' && /^(checkbox|radio)$/.test(n.type);
    const state = own ? n.indeterminate ? 'mixed' : String(!!n.checked) : lc(axClean(axAttr(n, 'aria-checked')));
    prop('checked', 'tristate', state === 'mixed' && !/^(radio|switch|menuitemradio)$/.test(role) ? state : String(state === 'true'));
  }
  if (role === 'option') prop('selected', 'boolean', !!n.selected || axAttr(n, 'aria-selected') === 'true');
  const expanded = said['aria-expanded'] === undefined ? '' : lc(axClean(said['aria-expanded']));
  if (expanded === 'true' || expanded === 'false') prop('expanded', 'booleanOrUndefined', expanded === 'true');
  else if (tag === 'select' && role === 'combobox') prop('expanded', 'booleanOrUndefined', selectOpen(n));
  else if (tag === 'summary' && role === 'button') prop('expanded', 'booleanOrUndefined', opened($.parent(n)));
  if (/^(textbox|searchbox|combobox)$/.test(role)) {
    const v = axAttr(n, 'aria-valuetext') ?? axAttr(n, 'aria-valuenow') ?? n.value ?? (role === 'combobox' ? '' : $.text(n));
    node.value = axValue('string', n.type === 'password' ? '•'.repeat(v.length) : String(v));
  }
  if (/^(textbox|searchbox|combobox|slider|spinbutton)$/.test(role)) {
    prop('readonly', 'boolean', !!n.readOnly || axAttr(n, 'aria-readonly') === 'true');
    prop('required', 'boolean', !!n.required || axAttr(n, 'aria-required') === 'true');
    if (role === 'textbox') prop('multiline', 'boolean', tag === 'textarea' || axAttr(n, 'aria-multiline') === 'true');
  } else {
    const readonly = said['aria-readonly'];
    // A cell with no word of its own follows its grid.
    if (readonly === 'true' || readonlyGrid && !readonly && /^(gridcell|columnheader|rowheader)$/.test(role)) prop('readonly', 'boolean', true);
    if (n.required || said['aria-required'] === 'true') prop('required', 'boolean', true);
  }
  axProperties(n, tag, role, said, prop, offset, inLabel);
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
      if ((flags & 1) && !(tag === 'area' && axMapped(n)) || axExcluded(n)) continue;
    }
    if (parent && rootOnly) {
      parent.childIds.push(base + '.' + ($.backendId(n) + offset));
      continue;
    }
    const r = kind === 9 ? 'RootWebArea' : kind === 3 ? 'StaticText' : axRoleOf(n, tag, (anc & 1) !== 0);
    const id = $.backendId(n) + offset;
    const node = {nodeId: base + '.' + id, backendDOMNodeId:id, ignored:r === 'none',
      role:axValue(r > 'a' ? 'role' : 'internalRole', r), childIds:[], properties:[]};
    if (parent) { node.parentId = parent.nodeId; parent.childIds.push(node.nodeId); }
    else node.frameId = frameId;
    if (!node.ignored) {
      const name = kind === 9 ? document.title : kind === 3 ? $.data(n) : axNameOf(n, tag, r, (anc & 2) !== 0, flags);
      node.name = axValue('computedString', name);
      if (kind === 1) axDescribe(n, tag, r, node, focused, offset, (anc & 2) !== 0, (anc & 4) !== 0);
    }
    index.set(node.nodeId, node);
    if (kind !== 3) {
      let nextAnc = anc;
      if (kind === 1) {
        if ((anc & 1) === 0 && $.attr(n, 'focusgroup') !== null) nextAnc |= 1;
        if ((anc & 2) === 0 && tag === 'label' && $.ns(n) === 0) nextAnc |= 2;
        if (r === 'grid' || r === 'treegrid') nextAnc = axAttr(n, 'aria-readonly') === 'true' ? nextAnc | 4 : nextAnc & ~4;
      }
      if (tag === 'details' && $.attr(n, 'open') === null && $.ns(n) === 0) {
        // Closed, it shows only its summary.
        const summary = $.kids(n, false).find(c => $.kind(c) === 1 && $.name(c) === 'summary');
        if (summary) queue.push(summary, node, nextAnc);
      } else if (!hasShadows && !(kind === 1 && (tag === 'slot' || (isPermissionTag(tag) && $.ns(n) === 0)))) {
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
  axSvgTitle, axIsInline, axText, axRefs, axMaybeFocusable, axNamed, axOwnRole, axNeeded, axRoleOf, axLabels, axNameOf, axValue, axSaid, axProperties,
  axDescribe, readAccessibility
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
