// The accessible objects of one page, from the engine's own accessibility tree
// and, for the attributes of its elements, its DOM. Nothing here computes a
// role, a name or a state.
import { exposed, map } from './mapping.mjs';

const CHILD = '\ufffc', SPACE = /[\t\n\f\r ]+/g;
const REFERENCES = ['labelledby', 'describedby', 'controls', 'details', 'errormessage', 'flowto', 'owns'];

// Reads the page that `send` goes to. `loading` tells whether a frame is.
export const read = async (send, loading) => {
  // The page may change between the two questions, and then they don't fit.
  for (let i = 2; ; i--) {
    const { frames, elements, main, whole } = await ask(send);
    if (whole || !i) return build(frames, elements, main, loading);
  }
};
const ask = async send => {
  const { nodes } = await send('Accessibility.getFullAXTree'), main = nodes[0].backendDOMNodeId;
  const { node: dom } = await send('DOM.describeNode', { backendNodeId: main, depth: -1, pierce: true });
  const frames = new Map([[main, { nodes, dom, frame: nodes[0].frameId }]]), elements = new Map(), holders = [];
  const index = node => {
    elements.set(node.backendNodeId, node);
    for (const list of [node.children, node.shadowRoots, node.pseudoElements]) list?.forEach(index);
    if (node.contentDocument && node.frameId) { holders.push(node); index(node.contentDocument); }
  };
  index(dom);
  for (const { backendNodeId, frameId, contentDocument } of holders) {
    const inner = await send('Accessibility.getFullAXTree', { frameId }).catch(() => null);
    if (inner?.nodes[0]?.backendDOMNodeId === contentDocument.backendNodeId) frames.set(backendNodeId, { nodes: inner.nodes, dom: contentDocument, frame: frameId });
  }
  const whole = frames.size === holders.length + 1 && [...frames.values()].every(f => f.nodes.every(node => elements.has(node.backendDOMNodeId)));
  return { frames, elements, main, whole };
};

const build = (frames, elements, main, loading) => {
  // `near` has the object that each node of the DOM is, or is in.
  const all = [], objects = new Map(), near = new Map();
  const document = (id, parent) => {
    const { nodes, dom, frame } = frames.get(id), known = new Map(nodes.map(node => [node.nodeId, node]));
    const say = (object, text) => {
      if (object.tag !== 'pre') text = text.replace(SPACE, ' ');
      object.text += object.tag !== 'pre' && /(^|\s)$/.test(object.text) ? text.replace(/^ /, '') : text;
    };
    const walk = (ax, parent) => {
      const role = ax.role.value, element = elements.get(ax.backendDOMNodeId) ?? {};
      near.set(ax.backendDOMNodeId, parent);
      if (role === 'StaticText') { say(parent, element.nodeValue ?? ax.name?.value ?? ''); return; }
      if (role === 'LineBreak') { parent.text = `${parent.text.trimEnd()}\n`; return; }
      const attributes = {}, flat = element.attributes ?? [];
      for (let i = 0; i < flat.length; i += 2) attributes[flat[i]] = flat[i + 1];
      const properties = Object.fromEntries((ax.properties ?? []).map(({ name, value }) => [name, value.value]));
      const object = {
        id: ax.nodeId.replaceAll('.', '_'), backend: ax.backendDOMNodeId, role, ignored: ax.ignored, tag: element.localName ?? '', attributes, properties,
        references: Object.fromEntries((ax.properties ?? []).filter(p => REFERENCES.includes(p.name)).map(p => [p.name, (p.value.relatedNodes ?? []).map(n => n.backendDOMNodeId)])),
        name: ax.name?.value?.replace(SPACE, ' ').trim() ?? '', description: ax.description?.value?.replace(SPACE, ' ').trim() ?? '', value: ax.value?.value,
        parent, children: [], text: '',
      };
      const into = exposed(object) ? object : parent;
      if (into === object) {
        all.push(object);
        objects.set(object.backend, object);
        if (parent) { parent.children.push(object); parent.text += CHILD; }
        near.set(object.backend, object);
        if (role === 'RootWebArea') {
          object.document = { DocURL: dom.documentURL ?? '', Title: object.name };
          object.loading = loading(frame);
        }
      }
      for (const child of ax.childIds) { const next = known.get(child); if (next) walk(next, into); }
      if (into !== object) return;
      object.text = object.tag === 'pre' ? object.text : object.text.trim();
      if (/^(textbox|searchbox|combobox|spinbutton)$/.test(role) && /^(input|textarea)$/.test(object.tag)) object.text = String(object.value ?? '');
      if (role === 'Iframe' && frames.has(ax.backendDOMNodeId)) document(ax.backendDOMNodeId, object);
    };
    walk(nodes[0], parent);
  };
  document(main, null);
  map(all, (from, id) => objects.get(id));
  return { all, root: all[0], ids: new Map(all.map(node => [node.id, node])), near };
};
