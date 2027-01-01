// The interfaces of AT-SPI, by what the browser can answer for its objects.
// What it can't tell is an error on the bus, or the protocol's own way to say
// so, and never a guess.
// https://gitlab.gnome.org/GNOME/at-spi2-core/-/tree/main/xml
import { BusError } from './dbus.mjs';
import { RELATIONS, ROLES, STATES } from './mapping.mjs';

const unknown = why => new BusError('org.freedesktop.DBus.Error.NotSupported', why);
const invalid = why => new BusError('org.freedesktop.DBus.Error.InvalidArgs', why);
const roleName = role => (role === 'PUSH_BUTTON' ? 'button' : role.toLowerCase().replaceAll('_', ' '));
const bits = (states, out = [0, 0]) => { for (const name of states) out[STATES[name] >> 5] |= 1 << (STATES[name] & 31); return out.map(n => n >>> 0); };
// The nodes under one that pass a test, without what is in those that `stop` names.
const under = (node, test, stop = () => false) => node.children.flatMap(c => [...test(c) ? [c] : [], ...stop(c) ? [] : under(c, test, stop)]);

// Runs a function of the page's with the element as `this`.
const page = async (node, functionDeclaration, ...args) => {
  const { tab } = node.view, { object: { objectId } } = await tab.send('DOM.resolveNode', { backendNodeId: node.backend });
  try {
    const { result, exceptionDetails } = await tab.send('Runtime.callFunctionOn', { objectId, functionDeclaration, arguments: args.map(value => ({ value })), returnByValue: true, userGesture: true });
    if (exceptionDetails) throw unknown(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  } finally { tab.send('Runtime.releaseObject', { objectId }).catch(() => {}); }
};

// The box of an object in its window. Null when it has none.
const box = async node => {
  const { tab } = node.view, { width, height } = tab.viewport ?? tab.rect;
  if (!node.backend || node.parent === node.view.frame) return { x: 0, y: 0, width, height };
  // A frame's document is where the element that holds it has its content.
  const inner = node.role === 'RootWebArea', { model } = await tab.send('DOM.getBoxModel', { backendNodeId: inner ? node.parent.backend : node.backend }).catch(() => ({}));
  if (!model) return null;
  const quad = inner ? model.content : model.border, xs = quad.filter((_, i) => i % 2 === 0), ys = quad.filter((_, i) => i % 2), x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
};
const SCREEN = 0, WINDOW = 1, PARENT = 2;
const origin = async (node, type) => {
  if (type === SCREEN) { const { x, y } = node.view.tab.rect; return { x: -x, y: -y }; }
  if (type === WINDOW) return { x: 0, y: 0 };
  if (type !== PARENT) throw invalid(`no such coordinates: ${type}`);
  return node.parent.view && await box(node.parent) || { x: 0, y: 0 };
};
const extents = async (node, type) => {
  if (!node.view) throw unknown('an application has no place on the screen');
  const [rect, from] = await Promise.all([box(node), origin(node, type)]);
  if (!rect) return [0, 0, 0, 0];
  const x = Math.floor(rect.x), y = Math.floor(rect.y);
  return [x - Math.floor(from.x), y - Math.floor(from.y), Math.ceil(rect.x + rect.width) - x, Math.ceil(rect.y + rect.height) - y];
};
// An object shows when its box, which may be empty, is in the window.
const states = async node => {
  if (!node.view) return node.platform.states;
  const rect = await box(node), { width, height } = node.view.tab.viewport ?? node.view.tab.rect;
  const shows = rect && rect.x < width && rect.y < height && rect.x + rect.width >= 0 && rect.y + rect.height >= 0;
  return shows ? new Set([...node.platform.states, 'SHOWING']) : node.platform.states;
};
const locale = node => { for (let n = node; n; n = n.parent) if (n.attributes?.lang !== undefined) return n.attributes.lang; return ''; };

// Offsets count characters and not the units of JavaScript's strings.
const characters = node => [...node.text];
const slice = (node, from, to) => { const all = characters(node); return all.slice(Math.max(from, 0), to < 0 ? all.length : to).join(''); };
const segments = { 1: 'word', 2: 'sentence' };
const pieces = (node, granularity) => {
  if (granularity === 0) return characters(node);
  if (granularity === 4) return node.text.split(/(?<=\n)/);
  if (!segments[granularity]) throw unknown('the browser does not tell where lines break');
  const parts = [...new Intl.Segmenter(locale(node) || undefined, { granularity: segments[granularity] }).segment(node.text)], out = [];
  // A word goes with the spaces and the marks after it.
  for (const { segment, isWordLike } of parts) if (granularity === 1 && !isWordLike && out.length) out[out.length - 1] += segment; else out.push(segment);
  return out;
};
const piece = (node, offset, granularity) => {
  let at = 0;
  for (const text of pieces(node, granularity)) {
    const end = at + [...text].length;
    if (offset >= at && offset < end) return [text, at, end];
    at = end;
  }
  return ['', at, at];
};
const field = node => /^(input|textarea)$/.test(node.tag);
// Where the selection of a text field is, in characters. Null when the browser doesn't tell.
const selection = async node => {
  if (!field(node)) return null;
  const units = await page(node, 'function() { return [this.selectionStart, this.selectionEnd, this.selectionDirection] }');
  if (units?.[0] === null || units === undefined) return null;
  const [from, to] = units.map(n => [...node.text.slice(0, n)].length);
  return { from, to, caret: units[2] === 'backward' ? from : to };
};
const select = (node, from, to) => {
  if (!field(node)) return false;
  // A number has no offsets to select from, but all of it can be.
  if (from === 0 && to < 0) return page(node, 'function() { this.select(); return true }');
  const all = characters(node), units = n => all.slice(0, n < 0 ? all.length : n).join('').length;
  return page(node, 'function(from, to) { try { this.setSelectionRange(from, to); return true } catch { return false } }', units(from), units(to));
};
// Types over a part of a field's text, as its user would.
const edit = async (node, from, to, text) => {
  if (!node.platform.states.has('EDITABLE')) return false;
  const { tab } = node.view;
  await tab.send('DOM.focus', { backendNodeId: node.backend });
  if (field(node)) { if (!await select(node, from, to)) return false; } else {
    // Offsets in rich text are only the DOM's own where no element and no space that isn't shown comes between.
    const ready = await page(node, `function(from, to, text) {
      const only = this.firstChild, range = document.createRange(), all = from === 0 && to < 0;
      if (!this.isContentEditable || !all && (this.childNodes.length > 1 || (only?.data ?? '') !== text)) return false;
      const units = n => [...text].slice(0, n < 0 ? undefined : n).join('').length;
      range.selectNodeContents(this);
      if (!all && only) { range.setStart(only, units(from)); range.setEnd(only, units(to)); }
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      return true;
    }`, from, to, node.text);
    if (!ready) return false;
  }
  if (text) await tab.send('Input.insertText', { text });
  else if (from !== to) for (const type of ['keyDown', 'keyUp']) await tab.send('Input.dispatchKeyEvent', { type, key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 });
  return true;
};

const chosen = node => under(node, n => n.platform.states.has('SELECTED'), n => n.platform.interfaces.includes('Selection'));
const cellAt = (node, row, column) => node.table.rows[row]?.[column];
const needCell = (node, row, column) => { const cell = cellAt(node, row, column); if (!cell) throw invalid(`no cell at ${row}, ${column}`); return cell; };
const needRow = (node, row) => { const line = node.table.lines[row]; if (!line) throw invalid(`no row ${row}`); return line; };
const byIndex = (node, index) => { const { columns, rows } = node.table; if (index < 0 || index >= columns * rows.length) throw invalid(`no cell ${index}`); return [Math.floor(index / columns), index % columns]; };
const chosenRows = node => node.table.lines.flatMap((line, i) => (line.platform.states.has('SELECTED') ? [i] : []));
const chosenColumns = node => Array.from({ length: node.table.columns }, (_, x) => x).filter(x => { const cells = node.table.rows.map(row => row[x]).filter(Boolean); return cells.length && cells.every(cell => cell.platform.states.has('SELECTED')); });
const heads = (node, role, line) => { const { row, column } = node.grid.table.cells.get(node); return [...new Set(line(node.grid.table.rows, row, column))].filter(cell => cell && cell !== node && cell.platform.role === role); };
const columnHeads = node => heads(node, 'COLUMN_HEADER', (rows, row, column) => rows.slice(0, row).map(cells => cells[column]));
const rowHeads = node => heads(node, 'ROW_HEADER', (rows, row, column) => rows[row].slice(0, column));
const finite = value => { const number = typeof value === 'string' && !value.trim() ? NaN : Number(value); if (value === undefined || value === null || !Number.isFinite(number)) throw unknown('the element does not say'); return number; };
const links = node => node.children.filter(c => c.platform.interfaces.includes('Hyperlink'));
// Where in its parent's text an object is.
const place = node => { let at = -1; for (let n = node.parent.children.indexOf(node); n >= 0; n--) at = node.parent.text.indexOf('\ufffc', at + 1); return at < 0 ? -1 : [...node.parent.text.slice(0, at)].length; };
const no = () => [false];
// The end of the path of an element as a link of its parent's text. libatspi has one kind of object for each path.
export const LINK = '/link';

// For every interface its properties and its methods, each with the type of
// what it gives and a function of the object, the provider and the arguments.
export const INTERFACES = {
  Accessible: {
    properties: {
      version: ['u', () => 1], Name: ['s', node => node.name], Description: ['s', node => node.description], Parent: ['(so)', (node, from) => from.ref(node.parent ?? from.desktop)],
      ChildCount: ['i', node => node.children.length], Locale: ['s', locale], AccessibleId: ['s', node => node.attributes?.id ?? ''], HelpText: ['s', () => ''],
    },
    methods: {
      GetChildAtIndex: ['(so)', (node, from, index) => [from.ref(node.children[index])]],
      GetChildren: ['a(so)', (node, from) => [node.children.map(from.ref)]],
      GetIndexInParent: ['i', node => [node.parent ? node.parent.children.indexOf(node) : -1]],
      GetRelationSet: ['a(ua(so))', (node, from) => [[...node.platform.relations].map(([name, nodes]) => [RELATIONS[name], nodes.map(from.ref)])]],
      GetRole: ['u', node => [ROLES[node.platform.role]]],
      GetRoleName: ['s', node => [roleName(node.platform.role)]],
      GetLocalizedRoleName: ['s', node => [roleName(node.platform.role)]],
      GetState: ['au', async node => [bits(await states(node))]],
      GetAttributes: ['a{ss}', node => [node.platform.attributes]],
      GetApplication: ['(so)', (node, from) => [from.ref(from.root)]],
      GetInterfaces: ['as', node => [node.platform.interfaces.map(name => `org.a11y.atspi.${name}`)]],
    },
  },
  Application: {
    properties: {
      ToolkitName: ['s', () => 'Goose Surf'], Version: ['s', (node, from) => from.version], ToolkitVersion: ['s', (node, from) => from.version], AtspiVersion: ['s', () => '2.1'],
      InterfaceVersion: ['u', () => 1], Id: ['i', (node, from) => from.id, (node, from, id) => { from.id = id; }],
    },
    methods: { GetLocale: ['s', () => ['']] },
  },
  Component: {
    properties: { version: ['u', () => 1] },
    methods: {
      Contains: ['b', async (node, from, x, y, type) => { const [left, top, width, height] = await extents(node, type); return [x >= left && y >= top && x < left + width && y < top + height]; }],
      GetAccessibleAtPoint: ['(so)', async (node, from, x, y, type) => {
        if (!node.view) throw unknown('an application has no place on the screen');
        const offset = await origin(node, type), hit = await node.view.tab.send('DOM.getNodeForLocation', { x: Math.round(x + offset.x), y: Math.round(y + offset.y) }).catch(() => null);
        let at = node.view.tree.near.get(hit?.backendNodeId);
        for (let n = at; n !== node; n = n.parent) if (!n) { at = undefined; break; }
        return [from.ref(at)];
      }],
      GetExtents: ['(iiii)', async (node, from, type) => [await extents(node, type)]],
      GetPosition: ['ii', async (node, from, type) => (await extents(node, type)).slice(0, 2)],
      GetSize: ['ii', async node => (await extents(node, WINDOW)).slice(2)],
      GetLayer: ['u', node => [node.platform.role === 'FRAME' ? 7 : 3]],
      GetMDIZOrder: ['n', () => [-1]],
      GrabFocus: ['b', async node => {
        if (!node.platform.states.has('FOCUSABLE')) return [false];
        await node.view.tab.send('DOM.focus', { backendNodeId: node.backend });
        return [true];
      }],
      SetExtents: ['b', no], SetPosition: ['b', no], SetSize: ['b', no], ScrollToPoint: ['b', no],
      ScrollTo: ['b', async (node, from, type) => {
        if (!node.backend) return [false];
        const [block = 'nearest', inline = 'nearest'] = [['start', 'start'], ['end', 'end'], ['start'], ['end'], [undefined, 'start'], [undefined, 'end'], []][type] ?? [];
        await page(node, 'function(block, inline) { this.scrollIntoView?.({ block, inline, behavior: "instant" }) }', block, inline);
        return [true];
      }],
    },
  },
  Action: {
    properties: { version: ['u', () => 1], NActions: ['i', () => 1] },
    methods: {
      GetName: ['s', (node, from, index) => [index ? '' : 'click']], GetLocalizedName: ['s', (node, from, index) => [index ? '' : 'click']],
      GetDescription: ['s', () => ['']], GetKeyBinding: ['s', node => [node.platform.attributes.keyshortcuts ?? '']],
      GetActions: ['a(sss)', node => [[['click', '', node.platform.attributes.keyshortcuts ?? '']]]],
      DoAction: ['b', async (node, from, index) => {
        if (index || !node.platform.states.has('ENABLED')) return [false];
        // What the element does may take as long as a prompt is open.
        await node.view.tab.race(page(node, 'function() { this.click() }'));
        return [true];
      }],
    },
  },
  Document: {
    properties: { version: ['u', () => 1], CurrentPageNumber: ['i', () => -1], PageCount: ['i', () => -1] },
    methods: {
      GetLocale: ['s', node => [locale(node) || locale(node.children[0] ?? node)]],
      GetAttributes: ['a{ss}', node => [node.document]],
      GetAttributeValue: ['s', (node, from, name) => [node.document[name] ?? '']],
      GetTextSelections: ['a((so)i(so)ib)', () => { throw unknown('the browser tells only the selections of text fields'); }],
      SetTextSelections: ['b', no],
    },
  },
  Text: {
    properties: { version: ['u', () => 1], CharacterCount: ['i', node => characters(node).length], CaretOffset: ['i', async node => (await selection(node))?.caret ?? -1] },
    methods: {
      GetText: ['s', (node, from, start, end) => [slice(node, start, end)]],
      GetCharacterAtOffset: ['i', (node, from, offset) => [characters(node)[offset]?.codePointAt(0) ?? 0]],
      GetStringAtOffset: ['sii', (node, from, offset, granularity) => piece(node, offset, granularity)],
      SetCaretOffset: ['b', async (node, from, offset) => [await select(node, offset, offset)]],
      GetAttributeValue: ['s', (node, from, offset, name) => [(offset >= 0 && offset < characters(node).length && node.platform.text[name]) || '']],
      GetAttributes: ['a{ss}ii', node => [node.platform.text, 0, characters(node).length]],
      GetAttributeRun: ['a{ss}ii', node => [node.platform.text, 0, characters(node).length]],
      GetDefaultAttributes: ['a{ss}', () => [{}]], GetDefaultAttributeSet: ['a{ss}', () => [{}]],
      GetNSelections: ['i', async node => { const at = await selection(node); return [at && at.from !== at.to ? 1 : 0]; }],
      GetSelection: ['ii', async (node, from, index) => { const at = await selection(node); return at && !index ? [at.from, at.to] : [-1, -1]; }],
      AddSelection: ['b', async (node, from, start, end) => { const at = await selection(node); return [!!at && at.from === at.to && await select(node, start, end)]; }],
      SetSelection: ['b', async (node, from, index, start, end) => [!index && await select(node, start, end)]],
      RemoveSelection: ['b', async (node, from, index) => { const at = index ? null : await selection(node); return [!!at && at.from !== at.to && await select(node, at.caret, at.caret)]; }],
    },
  },
  EditableText: {
    properties: { version: ['u', () => 1] },
    methods: {
      SetTextContents: ['b', async (node, from, text) => [await edit(node, 0, -1, text)]],
      InsertText: ['b', async (node, from, at, text, length) => [await edit(node, at, at, length < 0 ? text : [...text].slice(0, length).join(''))]],
      DeleteText: ['b', async (node, from, start, end) => [await edit(node, start, end, '')]],
      CutText: ['b', no], PasteText: ['b', no],
    },
  },
  Hypertext: {
    properties: { version: ['u', () => 1] },
    methods: {
      GetNLinks: ['i', node => [links(node).length]],
      GetLink: ['(so)', (node, from, index) => [from.ref(links(node)[index], LINK)]],
      GetLinkIndex: ['i', (node, from, offset) => [links(node).findIndex(link => place(link) === offset)]],
    },
  },
  Hyperlink: {
    properties: { version: ['u', () => 1], NAnchors: ['i', () => 1], StartIndex: ['i', place], EndIndex: ['i', node => place(node) + 1] },
    methods: {
      GetObject: ['(so)', (node, from, index) => [from.ref(index ? undefined : node)]],
      GetURI: ['s', (node, from, index) => [index ? '' : node.properties.url ?? '']],
      IsValid: ['b', () => [true]],
    },
  },
  Value: {
    properties: {
      version: ['u', () => 1], MinimumValue: ['d', node => finite(node.properties.valuemin)], MaximumValue: ['d', node => finite(node.properties.valuemax)],
      // AT-SPI's 0 is for an increment that isn't known.
      MinimumIncrement: ['d', () => 0], Text: ['s', node => node.properties.valuetext ?? ''],
      CurrentValue: ['d', node => finite(node.value), async (node, from, value) => {
        if (node.tag !== 'input' || !node.platform.states.has('ENABLED') || node.platform.states.has('READ_ONLY')) throw new BusError('org.freedesktop.DBus.Error.PropertyReadOnly', 'the element does not take a value from others');
        await page(node, `function(value) {
          if (this.valueAsNumber === value) return;
          this.valueAsNumber = value;
          for (const type of ['input', 'change']) this.dispatchEvent(new Event(type, { bubbles: true, composed: type === 'input' }));
        }`, value);
      }],
    },
    methods: {},
  },
  Table: {
    properties: {
      version: ['u', () => 1], NRows: ['i', node => node.table.rows.length], NColumns: ['i', node => node.table.columns],
      Caption: ['(so)', (node, from) => from.ref(node.children.find(c => c.platform.role === 'CAPTION'))], Summary: ['(so)', (node, from) => from.ref()],
      NSelectedRows: ['i', node => chosenRows(node).length], NSelectedColumns: ['i', node => chosenColumns(node).length],
    },
    methods: {
      GetAccessibleAt: ['(so)', (node, from, row, column) => [from.ref(cellAt(node, row, column))]],
      GetIndexAt: ['i', (node, from, row, column) => [cellAt(node, row, column) ? row * node.table.columns + column : -1]],
      GetRowAtIndex: ['i', (node, from, index) => [byIndex(node, index)[0]]],
      GetColumnAtIndex: ['i', (node, from, index) => [byIndex(node, index)[1]]],
      GetRowDescription: ['s', (node, from, row) => [node.table.rows[row]?.find(cell => cell?.platform.role === 'ROW_HEADER')?.name ?? '']],
      GetColumnDescription: ['s', (node, from, column) => [node.table.rows.map(row => row[column]).find(cell => cell?.platform.role === 'COLUMN_HEADER')?.name ?? '']],
      GetRowExtentAt: ['i', (node, from, row, column) => [node.table.cells.get(needCell(node, row, column)).high]],
      GetColumnExtentAt: ['i', (node, from, row, column) => [node.table.cells.get(needCell(node, row, column)).wide]],
      GetRowHeader: ['(so)', (node, from, row) => [from.ref(node.table.rows[row]?.find(cell => cell?.platform.role === 'ROW_HEADER'))]],
      GetColumnHeader: ['(so)', (node, from, column) => [from.ref(node.table.rows.map(row => row[column]).find(cell => cell?.platform.role === 'COLUMN_HEADER'))]],
      GetSelectedRows: ['ai', node => [chosenRows(node)]], GetSelectedColumns: ['ai', node => [chosenColumns(node)]],
      IsRowSelected: ['b', (node, from, row) => [needRow(node, row).platform.states.has('SELECTED')]], IsColumnSelected: ['b', (node, from, column) => [chosenColumns(node).includes(column)]],
      IsSelected: ['b', (node, from, row, column) => [needCell(node, row, column).platform.states.has('SELECTED')]],
      AddRowSelection: ['b', no], AddColumnSelection: ['b', no], RemoveRowSelection: ['b', no], RemoveColumnSelection: ['b', no],
      GetRowColumnExtentsAtIndex: ['biiiib', (node, from, index) => {
        const cell = cellAt(node, ...byIndex(node, index));
        if (!cell) return [false, 0, 0, 0, 0, false];
        const { row, column, high, wide } = node.table.cells.get(cell);
        return [true, row, column, high, wide, cell.platform.states.has('SELECTED')];
      }],
    },
  },
  TableCell: {
    properties: {
      version: ['u', () => 1], Table: ['(so)', (node, from) => from.ref(node.grid)], Position: ['(ii)', node => { const { row, column } = node.grid.table.cells.get(node); return [row, column]; }],
      RowSpan: ['i', node => node.grid.table.cells.get(node).high], ColumnSpan: ['i', node => node.grid.table.cells.get(node).wide],
    },
    methods: {
      // libatspi takes these four. The protocol's XML has a boolean before them, and NAnchors above as `n`.
      GetRowColumnSpan: ['iiii', node => { const { row, column, high, wide } = node.grid.table.cells.get(node); return [row, column, high, wide]; }],
      GetColumnHeaderCells: ['a(so)', (node, from) => [columnHeads(node).map(from.ref)]], GetRowHeaderCells: ['a(so)', (node, from) => [rowHeads(node).map(from.ref)]],
    },
  },
  // ARIA has no way for others to change a selection, and Core-AAM has every method that would return false.
  Selection: {
    properties: { version: ['u', () => 1], NSelectedChildren: ['i', node => chosen(node).length] },
    methods: {
      GetSelectedChild: ['(so)', (node, from, index) => [from.ref(chosen(node)[index])]],
      IsChildSelected: ['b', (node, from, index) => [!!node.children[index]?.platform.states.has('SELECTED')]],
      SelectChild: ['b', no], DeselectSelectedChild: ['b', no], SelectAll: ['b', no], ClearSelection: ['b', no], DeselectChild: ['b', no],
    },
  },
  Image: {
    properties: { version: ['u', () => 1], ImageDescription: ['s', node => node.description], ImageLocale: ['s', locale] },
    methods: {
      GetImageExtents: ['(iiii)', async (node, from, type) => [await extents(node, type)]],
      GetImagePosition: ['ii', async (node, from, type) => (await extents(node, type)).slice(0, 2)],
      GetImageSize: ['ii', async node => (await extents(node, WINDOW)).slice(2)],
    },
  },
};
