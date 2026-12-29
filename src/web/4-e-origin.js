// HTML Origin values are snapshots for comparison only. Never use them for
// loading, access checks or document.domain. Same-origin realms share brands.
const originValues = () => treeState.originValues ??= new WeakMap();
const originSources = () => treeState.originSources ??= new WeakMap();
const originValue = object => {
  const value = originValues().get(object);
  if (!value) throw new TypeError('Expected an Origin');
  return value;
};
// Tuple fields are copied because URL objects can change. Opaque values
// compare by identity, even when the parser returns a cached URL record.
const urlOriginValue = url => {
  if (!url) return null;
  if (url.scheme === 'filesystem') {
    url = parseURL(pathOf(url));
    if (!url || !special(url) || !/^\/[^/]/.test(pathOf(url))) return null;
  } else if (url.scheme === 'blob') url = parseURL(pathOf(url));
  if (!url || !special(url)) return Symbol();
  const { scheme, host, port } = url;
  return { scheme, host, port };
};
// A local opaque origin can travel with postMessage. Give that document
// one identifier for its lifetime, separate from the public string "null".
const setGlobalOrigin = (inherited, workerOrigin) => {
  let value;
  if (inherited) value = embedder.globalOrigin;
  else {
    let url;
    if (workerOrigin) url = parseURL(workerOrigin);
    else if (K.may('same-origin')) url = parseURL(K.url);
    value = urlOriginValue(url);
    if (!value || typeof value !== 'object') value = newId();
  }
  K.globalOrigin = value;
  originSources().set(G, value);
};
// Only messages delivered by the platform can have a source origin.
// Do not derive it from a script-created event's public origin property.
const receivedMessage = (type, init) => {
  const event = new MessageEvent(type, init);
  if (!Object.hasOwn(init, 'origin')) return event;
  if (init.origin === 'null') {
    let identity = init.opaqueId;
    if (!identity && typeof K.globalOrigin === 'string') identity = K.globalOrigin;
    originSources().set(event, identity || Symbol());
  } else if (init.origin) {
    const value = urlOriginValue(parseURL(init.origin));
    if (value) originSources().set(event, value);
  }
  return event;
};
const extractOrigin = value => {
  if (typeof value === 'string') return urlOriginValue(parseAbsRaw(value));
  if (value && typeof value === 'object') {
    const known = originValues().get(value) || originSources().get(value);
    if (known) return known;
    if ($.classOf(value) !== 21 && Object.hasOwn(value, UD)) return urlOriginValue(value[UD]);
    if ($.isNode(value) && $.kind(value) === 1) {
      const ns = $.ns(value), name = $.name(value);
      if ((ns === 0 && (name === 'a' || name === 'area')) || (ns === 1 && name === 'a')) {
        let href = $.attr(value, 'href');
        if (ns === 1 && href === null) href = findAttrNS(value, NS[4], 'href')?.value;
        if (href != null) return urlOriginValue(resolveURL(href, value));
      }
    }
  }
  return null;
};

let originSuffixes;
const siteHost = host => {
  if (!host || host.startsWith('[') || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return host;
  const dotted = host.endsWith('.');
  let domain = host;
  if (dotted) domain = host.slice(0, -1);
  const labels = domain.split('.');
  if (labels.length <= 2) return host;
  originSuffixes ??= new Set(originSuffixRules.split('\n'));
  // Longest matching public suffix plus one label. An exception rule
  // explicitly names the registrable domain. Unknown TLDs use "*".
  let start = labels.length - 2;
  for (let i = Math.max(0, labels.length - originSuffixDepth); i < labels.length - 1; ++i) {
    const suffix = labels.slice(i).join('.');
    if (originSuffixes.has('!' + suffix)) {
      start = i;
      break;
    }
    if (originSuffixes.has(suffix) || originSuffixes.has('*.' + labels.slice(i + 1).join('.'))) {
      start = Math.max(0, i - 1);
      break;
    }
  }
  let site = labels.slice(start).join('.');
  if (dotted) site += '.';
  return site;
};
const compareOrigins = (left, right, site) => {
  const a = originValue(left), b = originValue(right);
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a.scheme !== b.scheme) return false;
  if (site) return a.host === b.host || siteHost(a.host) === siteHost(b.host);
  return a.host === b.host && a.port === b.port;
};
class Origin {
  constructor() { originValues().set(this, Symbol()); }
  static from(value) {
    const origin = extractOrigin(value);
    if (!origin) throw new TypeError('Cannot extract an origin from this value');
    const result = Object.create(Origin.prototype);
    originValues().set(result, origin);
    return result;
  }
  get opaque() { return typeof originValue(this) !== 'object'; }
  isSameOrigin(other) { return compareOrigins(this, other, false); }
  isSameSite(other) { return compareOrigins(this, other, true); }
}
tag(Origin, 'Origin');
Object.defineProperty(Origin, 'from', { enumerable: true });
