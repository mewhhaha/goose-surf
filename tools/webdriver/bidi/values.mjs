// Values on their way between a client and a page: the local values of a
// client's arguments, and the remote values that stand for a page's.
// https://w3c.github.io/webdriver-bidi/#type-script-LocalValue
import { randomUUID } from 'node:crypto';
import { boolean, invalid, isObject, list, maybe, nullable, object, one, string, unsigned } from './protocol.mjs';

export const ownership = one('root', 'none');
export const serialization = object({ maxDomDepth: maybe(nullable(unsigned), 0), maxObjectDepth: maybe(nullable(unsigned), null), includeShadowTree: maybe(one('none', 'open', 'all'), 'none') });
export const plainly = serialization({}, 'serializationOptions');
export const channel = object({ channel: string, serializationOptions: maybe(serialization, plainly), ownership: maybe(ownership, 'none') });
const reference = object({ sharedId: maybe(string), handle: maybe(string) });

// How the browser is asked for a value: null is any depth, which it writes
// as the absence of one, or as -1 where that means zero.
export const depths = ({ maxDomDepth, maxObjectDepth, includeShadowTree }) => ({
  serialization: 'deep', ...maxObjectDepth !== null && { maxDepth: maxObjectDepth },
  additionalParameters: { maxNodeDepth: maxDomDepth ?? -1, includeShadowTree },
});

const NUMBERS = ['NaN', '-0', 'Infinity', '-Infinity'];
const readers = {
  undefined: () => ({}),
  null: () => ({}),
  string: (it, name) => ({ value: string(it.value, `${name}.value`) }),
  boolean: (it, name) => ({ value: boolean(it.value, `${name}.value`) }),
  number(it, name) {
    if (typeof it.value !== 'number' && !NUMBERS.includes(it.value)) throw invalid(`${name}.value is not a number`);
    return { value: Object.is(it.value, -0) ? '-0' : it.value };
  },
  bigint(it, name) {
    if (typeof it.value !== 'string' || !/^\s*(-?\d*|0x[\da-f]+|0o[0-7]+|0b[01]+)\s*$/i.test(it.value)) throw invalid(`${name}.value is not a bigint`);
    return { value: it.value };
  },
  date(it, name) {
    if (typeof it.value !== 'string' || !/^([+-]\d\d)?\d{4}(-\d\d(-\d\d)?)?(T\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)?)?$/.test(it.value) || Number.isNaN(Date.parse(it.value))) throw invalid(`${name}.value is not a date`);
    return { value: it.value };
  },
  regexp(it, name) {
    const { pattern, flags = '' } = object({ pattern: string, flags: maybe(string) })(it.value, `${name}.value`);
    try { new RegExp(pattern, flags); } catch (error) { throw invalid(`${name}.value: ${error.message}`); }
    return { value: { pattern, flags } };
  },
  array: (it, name, read) => ({ value: list(read)(it.value, `${name}.value`) }),
  set: (it, name, read) => ({ value: list(read)(it.value, `${name}.value`) }),
  map: (it, name, read) => ({ value: list(pair(read))(it.value, `${name}.value`) }),
  object: (it, name, read) => ({ value: list(pair(read))(it.value, `${name}.value`) }),
};
const pair = read => (value, name) => {
  if (!Array.isArray(value) || value.length !== 2) throw invalid(`${name} is not a key and a value`);
  return [typeof value[0] === 'string' ? value[0] : read(value[0], `${name}[0]`), read(value[1], `${name}[1]`)];
};
// Reads local values into a form for BUILD, and puts what they refer to into
// `references`.
export const local = references => {
  const refer = it => { references.push(it); return { type: 'reference', at: references.length - 1 }; };
  const read = (value, name) => {
    if (!isObject(value)) throw invalid(`${name} is not an object`);
    if (value.sharedId !== undefined || value.handle !== undefined) return refer(reference(value, name));
    if (value.type === 'channel') return refer({ channel: channel(value.value, `${name}.value`) });
    if (typeof value.type !== 'string' || !Object.hasOwn(readers, value.type)) throw invalid(`${name} is not a local value`);
    return { type: value.type, ...readers[value.type](value, name, read) };
  };
  return read;
};
// What makes the values in the page.
export const BUILD = `(told, references) => {
  const pair = ([key, value]) => [typeof key === 'string' ? key : make(key), make(value)];
  const make = it => {
    switch (it.type) {
      case 'undefined': return undefined;
      case 'null': return null;
      case 'string': case 'boolean': return it.value;
      case 'number': return Number(it.value);
      case 'bigint': return BigInt(it.value);
      case 'date': return new Date(it.value);
      case 'regexp': return new RegExp(it.value.pattern, it.value.flags);
      case 'array': return it.value.map(make);
      case 'set': return new Set(it.value.map(make));
      case 'map': return new Map(it.value.map(pair));
      case 'object': return Object.fromEntries(it.value.map(pair));
      case 'reference': return references[it.at];
    }
  };
  return told.map(make);
}`;

// A node is known by the document that it was found in. A later document of
// the same frame has none of its nodes.
export const sharedId = ({ frameId, loaderId, backendNodeId }) => `f.${frameId}.d.${loaderId}.e.${backendNodeId}`;
export const readSharedId = id => {
  const m = /^f\.([^.]+)\.d\.([^.]+)\.e\.(\d+)$/.exec(id);
  return m && { frame: m[1], loader: m[2], backendNodeId: Number(m[3]) };
};

// The remote value for what the browser serialized. An object that is there
// more than once has the same internal id each time.
export const remote = (deep, ids = new Map()) => {
  const { type, value, weakLocalObjectReference: reference } = deep, result = { type };
  const sub = it => typeof it === 'string' ? it : remote(it, ids);
  if (reference !== undefined) {
    if (!ids.has(reference)) ids.set(reference, randomUUID());
    result.internalId = ids.get(reference);
  }
  if (type === 'node') {
    const { backendNodeId, frameId, loaderId, children, shadowRoot, ...rest } = value;
    result.sharedId = sharedId(value);
    if (rest.nodeType !== undefined) result.value = { ...rest, ...children && { children: children.map(sub) }, ...shadowRoot !== undefined && { shadowRoot: shadowRoot && sub(shadowRoot) } };
  } else if (type === 'map' || type === 'object') { if (value) result.value = value.map(entry => entry.map(sub)); }
  else if (type === 'array' || type === 'set' || type === 'nodelist' || type === 'htmlcollection') { if (value) result.value = value.map(sub); }
  else if (value !== undefined) result.value = value;
  return result;
};
