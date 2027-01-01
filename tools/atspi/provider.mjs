// Shows the pages of the WebDriver tool's browser to assistive technology: an
// application on an AT-SPI bus whose objects are the engine's own
// accessibility tree. It is for tests and only there when asked for. The
// browser's hosts have no part in it: it reads and acts through the same
// connection to the browser that the driver has.
import { Bus, BusError, Variant } from './dbus.mjs';
import { INTERFACES, LINK } from './interfaces.mjs';
import { ROLES } from './mapping.mjs';
import { read } from './tree.mjs';

const REGISTRY = 'org.a11y.atspi.Registry', ROOT = '/org/a11y/atspi/accessible/root', CACHE = '/org/a11y/atspi/cache', NULL = '/org/a11y/atspi/null', EVENTS = '/org/a11y/atspi/registry';
const SPI = 'org.a11y.atspi.', PROPERTIES = 'org.freedesktop.DBus.Properties';
// How old in milliseconds an answer may be when nobody has used the browser since.
const LIFE = 50;
const error = (name, message) => new BusError(`org.freedesktop.DBus.Error.${name}`, message);

// One page: its window, and the objects in it as they last were.
class View {
  tree = null;
  // When the page was last read, and how long that took.
  begun = -Infinity;
  cost = 0;
  reading = null;
  loaded = new Set();
  constructor(tab) { this.tab = tab; this.path = `/org/a11y/atspi/accessible/${tab.id.replace(/\W/g, '_')}`; }
  get showing() { const { session } = this.tab; try { return session.tab === this.tab; } catch { return false; } }
  // The window around a document, which has the page's title.
  window(tree) {
    const frame = { id: '', path: this.path, view: this, name: tree?.root.name ?? '', description: '', text: '', attributes: {}, properties: {}, parent: null, children: tree ? [tree.root] : [] };
    frame.platform = { role: 'FRAME', states: new Set(['ENABLED', 'SENSITIVE', 'VISIBLE', 'SHOWING', 'RESIZABLE', ...this.showing ? ['ACTIVE'] : []]), attributes: {}, relations: new Map(), text: {}, interfaces: ['Accessible', 'Component'] };
    if (tree) tree.root.parent = frame;
    return frame;
  }
}

export class Provider {
  id = 0;
  #views = new Map(); #changed = 0; #listening = false; #watch = 0; #timer = null; #closed = false;
  constructor(bus, { name, version, tabs }) {
    this.bus = bus;
    this.version = version;
    this.tabs = tabs;
    this.ref = (node, as) => (!node ? ['', NULL] : Array.isArray(node) ? node : [bus.name, node.path + (as === LINK ? LINK : '')]);
    this.root = { path: ROOT, name, description: '', text: '', attributes: {}, parent: null, children: [], platform: { role: 'APPLICATION', states: new Set(['ENABLED', 'SENSITIVE', 'SHOWING', 'VISIBLE']), attributes: {}, relations: new Map(), interfaces: ['Accessible', 'Application'] } };
    bus.answer = message => this.#answer(message);
    bus.heard = signal => this.#heard(signal);
  }
  // Puts the application on a bus. `tabs` gives the pages that are open.
  static async start(address, options) {
    const provider = new Provider(await Bus.connect(address), options), { bus } = provider;
    try {
      await bus.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'AddMatch', 's', [`type='signal',sender='${REGISTRY}',path='${EVENTS}',interface='${REGISTRY}'`]);
      [provider.desktop] = await bus.call(REGISTRY, ROOT, `${SPI}Socket`, 'Embed', '(so)', [[bus.name, ROOT]]);
      await provider.#listeners();
    } catch (cause) { provider.close(); throw cause; }
    return provider;
  }
  close() { this.#closed = true; clearTimeout(this.#timer); this.bus.close(); }
  // The browser did something: what was read of it before is old.
  changed() { this.#changed = performance.now(); }

  #heard({ member }) {
    if (member === 'EventListenerRegistered') this.#listen(true);
    if (member === 'EventListenerDeregistered') this.#listeners().catch(() => {});
  }
  async #listeners() { const [events] = await this.bus.call(REGISTRY, EVENTS, REGISTRY, 'GetRegisteredEvents'); this.#listen(events.length > 0); }
  // While somebody waits for events the pages are read again and again.
  #listen(on) {
    if (on === this.#listening || this.#closed) return;
    this.#listening = on;
    clearTimeout(this.#timer);
    const watch = ++this.#watch, look = async () => {
      const begun = performance.now();
      await this.#pages(ROOT).catch(() => {});
      if (watch === this.#watch && !this.#closed && !this.bus.closed) this.#timer = setTimeout(look, Math.max(LIFE, 2 * (performance.now() - begun))).unref();
    };
    if (on) look();
  }

  // Follows which pages are open, and reads those that a path is for.
  async #pages(path) {
    const open = this.tabs().filter(tab => tab.started && !tab.closed);
    for (const [tab, view] of this.#views) if (!open.includes(tab)) {
      const at = this.root.children.indexOf(view.frame);
      this.#views.delete(tab);
      if (at < 0) continue;
      this.root.children = this.root.children.toSpliced(at, 1);
      this.#emit(view, 'Window', 'Destroy', view.frame.name);
      this.#emit(this.root, 'Object', 'ChildrenChanged', 'remove', at, 0, new Variant('(so)', this.ref(view.frame)));
    }
    for (const tab of open) if (!this.#views.has(tab)) {
      const view = new View(tab);
      view.frame = view.window();
      this.#views.set(tab, view);
      this.root.children = [...this.root.children, view.frame];
      this.#emit(this.root, 'Object', 'ChildrenChanged', 'add', this.root.children.length - 1, 0, new Variant('(so)', this.ref(view.frame)));
      this.#emit(view, 'Window', 'Create');
    }
    await Promise.all([...this.#views.values()].filter(view => path === ROOT || path.startsWith(view.path)).map(view => this.#fresh(view)));
  }
  // Reads a page unless what is known of it is from after the last thing that
  // the driver did and not older than LIFE. What can't be read stays as it was:
  // a page with a prompt open answers nothing.
  async #fresh(view) {
    const { tab } = view, after = this.#changed;
    const old = () => view.begun <= after || performance.now() - view.begun > Math.max(LIFE, 2 * view.cost);
    for (let i = 0; i < 2 && old() && !tab.closed; i++) {
      view.reading ??= this.#read(view).finally(() => { view.reading = null; });
      await tab.race(view.reading).catch(() => {});
    }
  }
  async #read(view) {
    const { tab, tree: before, frame: was } = view, begun = performance.now();
    const tree = await read((method, params) => tab.send(method, params), id => !!tab.frames.get(id)?.loading);
    for (const node of tree.all) { node.view = view; node.path = `${view.path}/${node.id}`; }
    Object.assign(view, { tree, begun, cost: performance.now() - begun, frame: view.window(tree) });
    this.root.children = this.root.children.map(frame => (frame === was ? view.frame : frame));
    view.frame.parent = this.root;
    if (this.#listening) this.#compare([was, ...before?.all ?? []], [view.frame, ...tree.all]);
    for (const node of tree.all) if (node.document && !node.platform.states.has('BUSY') && !view.loaded.has(node.id)) { view.loaded.add(node.id); this.#emit(node, 'Document', 'LoadComplete'); }
    for (const id of view.loaded) if (!tree.ids.has(id)) view.loaded.delete(id);
  }

  #emit({ path }, kind, member, detail = '', one = 0, two = 0, any = new Variant('i', 0)) {
    if (this.#listening) this.bus.signal(path, `${SPI}Event.${kind}`, member, 'siiva{sv}', [detail, one, two, any, {}]);
  }
  // Says what is different from one reading to the next.
  #compare(before, after) {
    const old = new Map(before.map(node => [node.id, node])), tell = (node, ...rest) => this.#emit(node, 'Object', ...rest), here = node => new Variant('(so)', this.ref(node));
    for (const node of after) {
      const was = old.get(node.id);
      if (!was) continue;
      const ids = new Set(node.children.map(n => n.id)), had = new Set(was.children.map(n => n.id));
      for (const [i, child] of [...was.children.entries()].reverse()) if (!ids.has(child.id)) tell(node, 'ChildrenChanged', 'remove', i, 0, here(child));
      for (const [i, child] of node.children.entries()) if (!had.has(child.id)) tell(node, 'ChildrenChanged', 'add', i, 0, here(child));
      if (node.name !== was.name) tell(node, 'PropertyChange', 'accessible-name', 0, 0, new Variant('s', node.name));
      if (node.description !== was.description) tell(node, 'PropertyChange', 'accessible-description', 0, 0, new Variant('s', node.description));
      if (node.platform.role !== was.platform.role) tell(node, 'PropertyChange', 'accessible-role', 0, 0, new Variant('u', ROLES[node.platform.role]));
      if (node.platform.interfaces.includes('Value') && node.value !== was.value && Number.isFinite(Number(node.value))) tell(node, 'PropertyChange', 'accessible-value', 0, 0, new Variant('d', Number(node.value)));
      for (const name of new Set([...node.platform.states, ...was.platform.states])) {
        const on = node.platform.states.has(name);
        if (on === was.platform.states.has(name)) continue;
        tell(node, 'StateChanged', name.toLowerCase().replaceAll('_', '-'), on ? 1 : 0);
        if (name === 'ACTIVE' && node.platform.role === 'FRAME') this.#emit(node, 'Window', on ? 'Activate' : 'Deactivate', node.name);
      }
      if (!was.platform.states.has('FOCUSED') && node.platform.states.has('FOCUSED')) this.#emit(node, 'Focus', 'Focus');
      for (const name of new Set([...Object.keys(node.platform.attributes), ...Object.keys(was.platform.attributes)]))
        if (node.platform.attributes[name] !== was.platform.attributes[name]) tell(node, 'AttributesChanged', name);
      if (node.text !== was.text && node.platform.interfaces.includes('Text')) this.#text(node, [...was.text], [...node.text]);
    }
    for (const node of after) {
      const was = old.get(node.id), chosen = n => JSON.stringify(n.chosen);
      if (was && node.platform.interfaces.includes('Selection') && chosen(node) !== chosen(was)) tell(node, 'SelectionChanged');
    }
  }
  #text(node, before, after) {
    let start = 0, same = 0;
    while (start < Math.min(before.length, after.length) && before[start] === after[start]) start++;
    while (same < Math.min(before.length, after.length) - start && before.at(-1 - same) === after.at(-1 - same)) same++;
    for (const [what, all] of [['delete', before], ['insert', after]]) {
      const part = all.slice(start, all.length - same);
      if (part.length) this.#emit(node, 'Object', 'TextChanged', what, start, part.length, new Variant('s', part.join('')));
    }
  }

  async #find(path) {
    await this.#pages(path);
    if (path === ROOT) return this.root;
    for (const view of this.#views.values()) {
      if (path === view.path) return view.frame;
      const node = path.startsWith(`${view.path}/`) && view.tree?.ids.get(path.slice(view.path.length + 1));
      if (node) return node;
    }
    throw error('UnknownObject', `nothing is at ${path}`);
  }
  async #answer({ path, interface: name, member, body }) {
    if (name === 'org.freedesktop.DBus.Peer' && member === 'Ping') return [];
    // Clients may keep what an application lists here. This one has nothing to list: they ask when they need something.
    if (path === CACHE && name === `${SPI}Cache` && member === 'GetItems') return ['a((so)(so)(so)iiassusau)', [[]]];
    const link = path.endsWith(LINK), node = await this.#find(link ? path.slice(0, -LINK.length) : path);
    const of = full => {
      const short = full?.startsWith(SPI) ? full.slice(SPI.length) : '';
      if (!node.platform.interfaces.includes(short) || link && short !== 'Hyperlink') throw error('UnknownInterface', `${path} has no ${full}`);
      return INTERFACES[short];
    };
    if (name === PROPERTIES) {
      const { properties } = of(body[0]), need = () => { if (!Object.hasOwn(properties, body[1])) throw error('UnknownProperty', `there is no ${body[1]}`); return properties[body[1]]; };
      if (member === 'Get') { const [type, get] = need(); return ['v', [new Variant(type, await get(node, this))]]; }
      if (member === 'GetAll') {
        const all = {};
        // Those that nobody can tell are left out.
        for (const [key, [type, get]] of Object.entries(properties)) try { all[key] = new Variant(type, await get(node, this)); } catch (cause) { if (!(cause instanceof BusError)) throw cause; }
        return ['a{sv}', [all]];
      }
      if (member === 'Set') {
        const [type, , set] = need(), { signature, value } = body[2];
        if (!set) throw error('PropertyReadOnly', `${body[1]} can't be set`);
        if (signature !== type) throw error('InvalidArgs', `${body[1]} is ${type}`);
        await set(node, this, value);
        this.changed();
        return [];
      }
      throw error('UnknownMethod', `there is no ${member}`);
    }
    const { methods } = of(name);
    if (!Object.hasOwn(methods, member)) throw error('UnknownMethod', `there is no ${name}.${member}`);
    const [type, run] = methods[member], values = await run(node, this, ...body);
    // A method that gives back only whether it did something may have done it.
    if (type === 'b') this.changed();
    return [type, values];
  }
}
