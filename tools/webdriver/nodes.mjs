// What a client calls the nodes and windows of a page. The name is the same in
// both protocols, so that a client of both can use either's in the other.
export const ELEMENT = 'element-6066-11e4-a52e-4f735466cecf', SHADOW = 'shadow-6066-11e4-a52e-4f735466cecf';
export const WINDOW = 'window-fcc6-11e5-b4f8-330a88ab9d7f', FRAME = 'frame-075b-4da1-b6ba-e579c2d3230a';

// A node is known by the document that it was found in. A later document of
// the same frame has none of its nodes.
export const sharedId = ({ frameId, loaderId, backendNodeId }) => `f.${frameId}.d.${loaderId}.e.${backendNodeId}`;
export const readSharedId = id => {
  const m = /^f\.([^.]+)\.d\.([^.]+)\.e\.(\d+)$/.exec(id);
  return m && { frame: m[1], loader: m[2], backendNodeId: Number(m[3]) };
};

// The JSON that Classic has for what the browser serialized. The page's library
// has seen to it that there is nothing else in it than these types. `isTop`
// tells whether a context is a window or a frame in one.
export const plain = (deep, isTop) => {
  const kinds = new Map();
  const read = ({ type, value, weakLocalObjectReference: reference }) => {
    switch (type) {
      case 'undefined': return undefined;
      case 'null': return null;
      case 'number': return Number(value);
      case 'array': return value.map(read);
      case 'object': return Object.fromEntries(value.map(([key, it]) => [key, read(it)]));
      case 'window': return { [isTop(value.context) ? WINDOW : FRAME]: value.context };
      case 'node':
        // A node that is there more than once says only the first time what it is.
        if (value.nodeType) kinds.set(reference, value.nodeType === 1 ? ELEMENT : SHADOW);
        return { [kinds.get(reference)]: sharedId(value) };
      default: return value;
    }
  };
  return read(deep);
};
