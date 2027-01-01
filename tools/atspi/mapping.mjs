// What AT-SPI says of an element, from its computed role, its properties and
// its attributes, by the tables of three specifications. Each name here is
// theirs, without its ATSPI_ prefix.
//   Core-AAM 1.2    https://w3c.github.io/core-aam/    (16 December 2026)
//   HTML-AAM 1.0    https://w3c.github.io/html-aam/    (16 December 2026)
//   MathML-AAM 1.0  https://w3c.github.io/mathml-aam/  (16 December 2026)
const words = text => text.trim().split(/\s+/);
const numbered = text => Object.fromEntries(words(text).map((name, i) => [name, i]));
const pairs = text => Object.fromEntries(words(text).map(entry => entry.split(':')));

// The order of atspi-constants.h, which is the protocol.
export const ROLES = numbered(`INVALID ACCELERATOR_LABEL ALERT ANIMATION ARROW CALENDAR CANVAS CHECK_BOX CHECK_MENU_ITEM COLOR_CHOOSER
  COLUMN_HEADER COMBO_BOX DATE_EDITOR DESKTOP_ICON DESKTOP_FRAME DIAL DIALOG DIRECTORY_PANE DRAWING_AREA FILE_CHOOSER FILLER
  FOCUS_TRAVERSABLE FONT_CHOOSER FRAME GLASS_PANE HTML_CONTAINER ICON IMAGE INTERNAL_FRAME LABEL LAYERED_PANE LIST LIST_ITEM MENU
  MENU_BAR MENU_ITEM OPTION_PANE PAGE_TAB PAGE_TAB_LIST PANEL PASSWORD_TEXT POPUP_MENU PROGRESS_BAR PUSH_BUTTON RADIO_BUTTON
  RADIO_MENU_ITEM ROOT_PANE ROW_HEADER SCROLL_BAR SCROLL_PANE SEPARATOR SLIDER SPIN_BUTTON SPLIT_PANE STATUS_BAR TABLE TABLE_CELL
  TABLE_COLUMN_HEADER TABLE_ROW_HEADER TEAROFF_MENU_ITEM TERMINAL TEXT TOGGLE_BUTTON TOOL_BAR TOOL_TIP TREE TREE_TABLE UNKNOWN
  VIEWPORT WINDOW EXTENDED HEADER FOOTER PARAGRAPH RULER APPLICATION AUTOCOMPLETE EDITBAR EMBEDDED ENTRY CHART CAPTION
  DOCUMENT_FRAME HEADING PAGE SECTION REDUNDANT_OBJECT FORM LINK INPUT_METHOD_WINDOW TABLE_ROW TREE_ITEM DOCUMENT_SPREADSHEET
  DOCUMENT_PRESENTATION DOCUMENT_TEXT DOCUMENT_WEB DOCUMENT_EMAIL COMMENT LIST_BOX GROUPING IMAGE_MAP NOTIFICATION INFO_BAR
  LEVEL_BAR TITLE_BAR BLOCK_QUOTE AUDIO VIDEO DEFINITION ARTICLE LANDMARK LOG MARQUEE MATH RATING TIMER STATIC MATH_FRACTION
  MATH_ROOT SUBSCRIPT SUPERSCRIPT DESCRIPTION_LIST DESCRIPTION_TERM DESCRIPTION_VALUE FOOTNOTE CONTENT_DELETION CONTENT_INSERTION
  MARK SUGGESTION PUSH_BUTTON_MENU SWITCH`);
export const STATES = numbered(`INVALID ACTIVE ARMED BUSY CHECKED COLLAPSED DEFUNCT EDITABLE ENABLED EXPANDABLE EXPANDED FOCUSABLE
  FOCUSED HAS_TOOLTIP HORIZONTAL ICONIFIED MODAL MULTI_LINE MULTISELECTABLE OPAQUE PRESSED RESIZABLE SELECTABLE SELECTED SENSITIVE
  SHOWING SINGLE_LINE STALE TRANSIENT VERTICAL VISIBLE MANAGES_DESCENDANTS INDETERMINATE REQUIRED TRUNCATED ANIMATED INVALID_ENTRY
  SUPPORTS_AUTOCOMPLETION SELECTABLE_TEXT IS_DEFAULT VISITED CHECKABLE HAS_POPUP READ_ONLY`);
export const RELATIONS = numbered(`NULL LABEL_FOR LABELLED_BY CONTROLLER_FOR CONTROLLED_BY MEMBER_OF TOOLTIP_FOR NODE_CHILD_OF
  NODE_PARENT_OF EXTENDED FLOWS_TO FLOWS_FROM SUBWINDOW_OF EMBEDS EMBEDDED_BY POPUP_FOR PARENT_WINDOW_OF DESCRIPTION_FOR
  DESCRIBED_BY DETAILS DETAILS_FOR ERROR_MESSAGE ERROR_FOR`);

// Core-AAM 3.4.3: the platform role of each computed role.
const ARIA = pairs(`alert:NOTIFICATION alertdialog:ALERT application:EMBEDDED article:ARTICLE banner:LANDMARK blockquote:BLOCK_QUOTE
  button:PUSH_BUTTON caption:CAPTION cell:TABLE_CELL checkbox:CHECK_BOX code:STATIC columnheader:COLUMN_HEADER combobox:COMBO_BOX
  comment:COMMENT complementary:LANDMARK contentinfo:LANDMARK definition:DESCRIPTION_VALUE deletion:CONTENT_DELETION dialog:DIALOG
  document:DOCUMENT_FRAME emphasis:STATIC feed:PANEL figure:PANEL form:LANDMARK generic:SECTION grid:TABLE gridcell:TABLE_CELL
  group:PANEL heading:HEADING image:IMAGE insertion:CONTENT_INSERTION link:LINK list:LIST listbox:LIST_BOX listitem:LIST_ITEM log:LOG
  main:LANDMARK mark:MARK marquee:MARQUEE math:MATH menu:MENU menubar:MENU_BAR menuitem:MENU_ITEM menuitemcheckbox:CHECK_MENU_ITEM
  menuitemradio:RADIO_MENU_ITEM meter:LEVEL_BAR navigation:LANDMARK note:COMMENT option:LIST_ITEM paragraph:PARAGRAPH
  progressbar:PROGRESS_BAR radio:RADIO_BUTTON radiogroup:PANEL region:LANDMARK row:TABLE_ROW rowgroup:PANEL rowheader:ROW_HEADER
  scrollbar:SCROLL_BAR search:LANDMARK searchbox:ENTRY sectionfooter:FOOTER sectionheader:HEADER separator:SEPARATOR slider:SLIDER
  spinbutton:SPIN_BUTTON status:STATUS_BAR strong:STATIC subscript:SUBSCRIPT suggestion:SUGGESTION superscript:SUPERSCRIPT
  switch:TOGGLE_BUTTON tab:PAGE_TAB table:TABLE tablist:PAGE_TAB_LIST tabpanel:SCROLL_PANE term:DESCRIPTION_TERM textbox:ENTRY
  time:STATIC timer:TIMER toolbar:TOOL_BAR tooltip:TOOL_TIP tree:TREE treegrid:TREE_TABLE treeitem:TREE_ITEM`);
// HTML-AAM 3.5 and MathML-AAM 3.4: elements that have no ARIA role, by the engine's own names.
const HOST = pairs(`RootWebArea:DOCUMENT_WEB Abbr:STATIC Audio:AUDIO Canvas:CANVAS ColorWell:PUSH_BUTTON Date:DATE_EDITOR
  DateTime:DATE_EDITOR DescriptionList:DESCRIPTION_LIST EmbeddedObject:EMBEDDED Figcaption:CAPTION Iframe:INTERNAL_FRAME
  InputTime:SPIN_BUTTON LabelText:LABEL Legend:LABEL Ruby:STATIC Video:VIDEO MathMLMath:MATH MathMLFraction:MATH_FRACTION
  MathMLIdentifier:STATIC MathMLNumber:STATIC MathMLOperator:STATIC MathMLRoot:MATH_ROOT MathMLSquareRoot:MATH_ROOT
  MathMLStringLiteral:STATIC MathMLText:STATIC MathMLTable:TABLE MathMLTableRow:TABLE_ROW MathMLTableCell:TABLE_CELL`);
// Elements with no object of their own: what is in them belongs to the element around them.
const LOOSE = new Set(words('cite col colgroup kbd picture rp rt slot source track var wbr'));
const SELECTING = new Set(words('grid listbox menu menubar tablist tree treegrid'));

const CELLS = new Set(words('TABLE_CELL COLUMN_HEADER ROW_HEADER')), CHECKABLE = new Set(words('checkbox menuitemcheckbox menuitemradio option radio switch treeitem'));
const TYPING = new Set(words('textbox searchbox')), RANGES = new Set(words('meter progressbar scrollbar slider spinbutton'));
const COUNTED = new Set(words('comment listitem menuitem menuitemcheckbox menuitemradio option radio tab treeitem'));
const PRESSABLE = new Set(words(`button checkbox combobox gridcell link menuitem menuitemcheckbox menuitemradio option radio slider spinbutton
  switch tab treeitem`));
const TYPED = new Set(words('date datetime-local email month number search tel time url week'));
const CURRENT = new Set(words('page step location date time true'));
// Attributes that go as they are when the author gives them a value: the object's name for each, and the roles it is for.
const PLAIN = { braillelabel: 0, brailleroledescription: 0, colcount: /^(table|grid|treegrid)$/, rowcount: /^(table|grid|treegrid)$/,
  colindex: /^(cell|gridcell|columnheader|rowheader|row)$/, colindextext: /^(cell|gridcell|columnheader|rowheader)$/, colspan: /^(cell|gridcell|columnheader|rowheader)$/,
  rowindex: /^(cell|gridcell|columnheader|rowheader|row)$/, rowindextext: /^(cell|gridcell|columnheader|rowheader|row)$/, rowspan: /^(cell|gridcell|columnheader|rowheader)$/,
  keyshortcuts: 0, roledescription: 0, valuetext: /^(meter|progressbar|scrollbar|separator|slider|spinbutton)$/ };
const LIVE = new Set(words('log status'));
// The property of the engine's tree for each relation, and the relation that its targets have back.
const REFERENCES = { labelledby: ['LABELLED_BY', 'LABEL_FOR'], describedby: ['DESCRIBED_BY', 'DESCRIPTION_FOR'], controls: ['CONTROLLER_FOR', 'CONTROLLED_BY'],
  details: ['DETAILS', 'DETAILS_FOR'], errormessage: ['ERROR_MESSAGE', 'ERROR_FOR'], flowto: ['FLOWS_TO', 'FLOWS_FROM'], owns: ['NODE_PARENT_OF', 'NODE_CHILD_OF'] };

const said = (node, name) => node.attributes[`aria-${name}`]?.trim() ?? '';
const REGIONAL = {
  live: n => n.properties.live, atomic: n => (n.properties.atomic ? 'true' : said(n, 'atomic').replace(/^(?!true$|false$).*/, '')),
  relevant: n => n.properties.relevant ?? said(n, 'relevant').toLowerCase(), busy: n => n.properties.busy,
};
const above = function* (node) { for (let n = node.parent; n; n = n.parent) yield n; };
const inside = (node, test) => { for (const n of above(node)) if (test(n)) return n; return null; };
export const isCell = node => CELLS.has(node.platform.role);

// Whether an element has an object at all. The engine leaves `html` and `body` out, which HTML-AAM makes generic.
export const exposed = ({ role, ignored, tag, attributes }) => {
  if (ignored) return (tag === 'html' || tag === 'body') && !attributes.role;
  return !(role === 'generic' && LOOSE.has(tag) && !('role' in attributes) && !('tabindex' in attributes) && !Object.keys(attributes).some(name => name.startsWith('aria-')));
};

const platformRole = node => {
  const { role, tag, attributes, properties } = node, own = !attributes.role;
  if (role === 'button') return properties.pressed !== undefined || own && tag === 'summary' ? 'TOGGLE_BUTTON' : 'PUSH_BUTTON';
  if (role === 'form' && own && !node.name) return 'FORM';
  if (role === 'textbox' && own && tag === 'input' && node.attributes.type?.toLowerCase() === 'password') return 'PASSWORD_TEXT';
  if (role === 'listbox' || role === 'option') {
    const box = inside(node, n => n.role === 'combobox');
    if (box) return role === 'listbox' ? 'MENU' : 'MENU_ITEM';
  }
  if (role === 'generic' && own && tag === 'map') return node.children.some(c => c.tag === 'area') ? 'IMAGE_MAP' : 'STATIC';
  return ARIA[role] ?? HOST[role] ?? 'SECTION';
};

const states = node => {
  const { role, tag, properties: p, attributes } = node, list = new Set(['VISIBLE']);
  const on = (name, when) => { if (when) list.add(name); };
  // The author's word that something is disabled also holds for what takes focus inside it.
  const disabled = p.disabled || p.focusable && !!inside(node, n => n.properties.disabled && said(n, 'disabled') === 'true');
  on('ENABLED', !disabled);
  on('SENSITIVE', !disabled);
  on('FOCUSABLE', p.focusable);
  on('FOCUSED', p.focused);
  on('BUSY', p.busy || node.loading);
  on('ACTIVE', !['', 'false'].includes(said(node, 'current')));
  const typing = TYPING.has(role) || role === 'combobox' && p.editable === 'plaintext', rich = !!node.rich;
  if (CHECKABLE.has(role) && p.checked !== undefined) {
    on('CHECKABLE', !p.readonly);
    on('CHECKED', p.checked === 'true');
  }
  on('PRESSED', p.pressed === 'true');
  on('INDETERMINATE', p.checked === 'mixed' || p.pressed === 'mixed' || Number(said(node, 'setsize')) < 0 || role === 'progressbar' && typeof node.value !== 'number');
  on('EXPANDABLE', p.expanded !== undefined || role === 'combobox');
  on('EXPANDED', p.expanded);
  on('COLLAPSED', p.expanded === false);
  on('HAS_POPUP', p.hasPopup !== undefined);
  on('READ_ONLY', p.readonly);
  on('EDITABLE', (typing || rich) && !p.readonly && !disabled);
  if (typing || rich) on(p.multiline || tag === 'textarea' || rich && !TYPING.has(role) ? 'MULTI_LINE' : 'SINGLE_LINE', true);
  on('REQUIRED', p.required);
  on('INVALID_ENTRY', !!p.invalid && p.invalid !== 'false');
  on('SUPPORTS_AUTOCOMPLETION', p.autocomplete !== undefined);
  on('MODAL', p.modal);
  on('MULTISELECTABLE', p.multiselectable);
  on('HORIZONTAL', p.orientation === 'horizontal');
  on('VERTICAL', p.orientation === 'vertical');
  // An option of HTML always can be selected. Any other element can when its author says whether it is.
  if (p.selected !== undefined && (tag === 'option' && !attributes.role || /^(true|false)$/i.test(said(node, 'selected')))) {
    on('SELECTABLE', true);
    on('SELECTED', p.selected);
  }
  return list;
};

// Core-AAM 3.6.3: each of these counts from 1, and an author's 0 or less is 1.
const number = (node, name) => { const n = parseInt(said(node, name), 10); return Number.isNaN(n) ? undefined : n; };
const ownLevel = node => { const own = node.properties.level ?? number(node, 'level'); return own === undefined ? undefined : Math.max(own, 1); };
// The item that the children of an element are under: the one around them, or the one before the group that they are in.
const holder = (parent, role) => {
  for (let n = parent; n && n.role !== 'tree'; n = n.parent) {
    if (n.role === role) return n;
    const beside = n.role === 'group' && n.parent ? n.parent.children : [], item = beside.slice(0, beside.indexOf(n)).findLast(c => c.role === role);
    if (item) return item;
  }
  return null;
};
// The level of an item, the set that it counts in, its place there and the item that it is under.
const family = node => {
  const { parent, role } = node, known = (parent.families ??= new Map()).get(role);
  if (known) return known.get(node);
  const found = new Map(), around = holder(parent, role), inner = role === 'treeitem' || role === 'comment' ? around ? family(around).level + 1 : 1 : undefined, open = [];
  parent.families.set(role, found);
  for (const item of parent.children) if (item.role === role) {
    const own = ownLevel(item), level = own ?? inner;
    // A set ends where an item of a level further out is.
    while (open.length && open.at(-1).level > (level ?? 1)) open.pop();
    if (open.at(-1)?.level !== (level ?? 1)) open.push({ level: level ?? 1, items: [] });
    const { items } = open.at(-1);
    found.set(item, { level, items, at: items.push(item), over: (own && open.at(-2)?.items.at(-1)) ?? around });
  }
  return found.get(node);
};
// Where an item is in its set, and how many that has. One that the author
// leaves out is not known when the other is given, and a size of -1 asks for
// the size that there is.
const position = node => {
  const own = number(node, 'posinset'), size = number(node, 'setsize'), { at, items } = family(node);
  return [own === undefined ? size === undefined || size < 0 ? at : undefined : Math.max(own, 1),
    size === undefined ? own === undefined ? items.length : undefined : size < 0 ? items.length : Math.max(size, 1)];
};

const attributes = node => {
  const { role, tag, properties: p, attributes: a } = node, out = {};
  const put = (name, value) => { if (value !== undefined && value !== null && value !== '') out[name] = String(value); };
  put('id', a.id);
  put('class', a.class);
  put('tag', tag);
  // The entire string when the author gave one, and otherwise the role that the element has by itself.
  put('xml-roles', a.role?.trim() || (/^[a-z]/.test(role) && role !== 'generic' && role !== 'none' ? role : ''));
  for (const [name, roles] of Object.entries(PLAIN)) if (!roles || roles.test(role)) put(name, said(node, name));
  put('placeholder-text', a.placeholder ?? a['aria-placeholder']);
  put('autocomplete', p.autocomplete);
  put('haspopup', p.hasPopup);
  const current = said(node, 'current').toLowerCase();
  if (current && current !== 'false') put('current', CURRENT.has(current) ? current : 'true');
  if (/^(true|false)$/i.test(said(node, 'grabbed'))) put('grabbed', said(node, 'grabbed').toLowerCase());
  put('dropeffect', said(node, 'dropeffect'));
  if (role === 'columnheader' || role === 'rowheader') put('sort', said(node, 'sort'));
  put('level', COUNTED.has(role) ? family(node).level : ownLevel(node));
  // The set of an HTML radio button is its group's, which the tree doesn't tell.
  if (COUNTED.has(role) && tag !== 'input' || said(node, 'posinset') || said(node, 'setsize')) {
    const [at, size] = position(node);
    put('posinset', at);
    put('setsize', size);
  }
  const type = a.type?.toLowerCase();
  put('text-input-type', role === 'searchbox' ? 'search' : tag === 'input' && TYPED.has(type) ? type : undefined);
  if (tag === 'time' || tag === 'ins' || tag === 'del') put('datetime', a.datetime);
  if (a.draggable === 'true') put('draggable', 'true');
  if (tag === 'img') put('src', a.src);
  if (tag === 'th' || tag === 'td') put('abbr', a.abbr);
  // What holds for a region holds for everything in it, by the nearest element that says so.
  for (const [name, of] of Object.entries(REGIONAL)) {
    const region = of(node) ? node : inside(node, of);
    if (!region) continue;
    if (region === node && name !== 'busy') put(name, of(node));
    put(`container-${name}`, of(region));
    if (name === 'live' && LIVE.has(region.role)) put('container-live-role', region.role);
  }
  return out;
};

const interfaces = node => {
  const { role, tag, platform, properties: p } = node, list = ['Accessible', 'Component'], editor = TYPING.has(role) || role === 'combobox' && p.editable === 'plaintext';
  if (p.focusable || PRESSABLE.has(role) || tag === 'summary' || tag === 'label') list.push('Action');
  if (role === 'RootWebArea') list.push('Document');
  // Core-AAM has this for every text field that the author doesn't make read-only.
  if ((editor || platform.states.has('EDITABLE')) && !p.readonly) list.push('EditableText');
  if (editor || node.text || platform.role === 'PARAGRAPH') list.push('Text', 'Hypertext');
  if (RANGES.has(role) || role === 'separator' && p.focusable) list.push('Value');
  if (platform.role === 'TABLE' || platform.role === 'TREE_TABLE') list.push('Table');
  if (isCell(node) && node.grid) list.push('TableCell');
  if (SELECTING.has(role)) list.push('Selection');
  if (role === 'image') list.push('Image');
  if (role === 'link') list.push('Hyperlink');
  return list;
};

// The rows and columns of a table as its cells make them, with the spans of HTML and not those the author only claims.
const grid = table => {
  const rows = [], list = (node, test, out = []) => { for (const c of node.children) if (test(c)) out.push(c); else if (!['TABLE', 'TREE_TABLE'].includes(c.platform.role)) list(c, test, out); return out; };
  const lines = list(table, n => n.platform.role === 'TABLE_ROW'), cells = new Map();
  lines.forEach((line, y) => {
    let x = 0;
    for (const cell of list(line, isCell)) {
      while (rows[y]?.[x]) x++;
      const span = (name, most) => (/^t[dh]$|^mtd$/.test(cell.tag) ? Math.min(Math.max(parseInt(cell.attributes[name] ?? cell.attributes[name.replace('col', 'column')], 10) || 1, 1), most) : 1);
      const wide = span('colspan', 1000), high = Math.min(span('rowspan', 65534), lines.length - y);
      for (let j = y; j < y + high; j++) for (let i = x; i < x + wide; i++) (rows[j] ??= [])[i] = cell;
      cells.set(cell, { row: y, column: x, high, wide });
      x += wide;
    }
  });
  return { rows: lines.map((line, y) => rows[y] ?? []), lines, cells, columns: Math.max(0, ...rows.map(row => row?.length ?? 0)) };
};

// Gives every node of a tree its `platform` side: role, states, attributes, relations and interfaces.
export const map = (nodes, find) => {
  for (const node of nodes) node.platform = { role: platformRole(node), relations: new Map() };
  const relate = (from, name, to) => { const list = from.platform.relations.get(name) ?? []; if (!list.includes(to)) from.platform.relations.set(name, [...list, to]); };
  for (const node of nodes) {
    const { platform } = node;
    for (const [name, [there, back]] of Object.entries(REFERENCES)) for (const id of node.references[name] ?? []) {
      const target = find(node, id);
      if (!target) continue;
      relate(node, there, target);
      relate(target, back, node);
    }
    const atomic = REGIONAL.atomic(node) ? node : inside(node, REGIONAL.atomic);
    if (atomic && REGIONAL.atomic(atomic) === 'true') relate(node, 'MEMBER_OF', atomic);
    if (node.tag === 'summary' && node.role === 'button' && node.parent?.tag === 'details') { relate(node, 'DETAILS', node.parent); relate(node.parent, 'DETAILS_FOR', node); }
    if (node.role === 'treeitem' && !platform.relations.has('NODE_CHILD_OF')) {
      const item = family(node).over ?? inside(node, n => n.role === 'tree');
      if (item) relate(node, 'NODE_CHILD_OF', item);
    }
    if (platform.role === 'TABLE' || platform.role === 'TREE_TABLE') { node.table = grid(node); for (const cell of node.table.cells.keys()) cell.grid = node; }
  }
  for (const node of nodes) {
    const { platform } = node;
    node.rich = node.properties.editable === 'richtext' || !!node.parent?.rich && node.attributes.contenteditable?.toLowerCase() !== 'false';
    platform.states = states(node);
    platform.attributes = attributes(node);
    platform.interfaces = interfaces(node);
    const wrong = said(node, 'invalid').toLowerCase();
    platform.text = platform.states.has('INVALID_ENTRY') ? { invalid: /^(grammar|spelling)$/.test(wrong) ? wrong : 'true' } : {};
  }
  for (const node of nodes) if (node.platform.states.has('SELECTED')) {
    const box = inside(node, n => n.platform.interfaces.includes('Selection'));
    if (box) (box.chosen ??= []).push(node.id);
  }
};
