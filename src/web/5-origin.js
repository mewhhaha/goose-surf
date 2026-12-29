// HTML Origin is a comparison API. These records are never consulted for
// loading, messaging permissions, document.domain or storage partitioning.
const ORIGIN_VALUE = $.symbol('origin value');
const MESSAGE_ORIGIN = $.symbol('message origin');
const originUUID = Crypto.prototype.randomUUID;
const originRecord = (tuple, id) => {
  if (tuple === 'null') return { opaque: true, key: id ?? Symbol() };
  return { opaque: false, key: tuple };
};
// Each document or worker owns one origin. For opaque senders the identity
// must survive postMessage across processes, but not a new navigation.
K.comparisonOrigin = () => {
  if (embedder && K.may('same-origin')) return embedder.comparisonOrigin();
  if (!K.originRecord) {
    const tuple = K.originHere();
    if (tuple === 'null') K.originRecord = originRecord(tuple, originUUID.call(theCrypto));
    else K.originRecord = originRecord(tuple);
  }
  return K.originRecord;
};
const originSlot = value => {
  if (!value || typeof value !== 'object' || $.isProxy(value) || !_hasOwn.call(value, ORIGIN_VALUE))
    throw new TypeError('Expected an Origin');
  return value[ORIGIN_VALUE];
};
const hyperlinkURL = el => {
  const name = $.name(el), ns = $.ns(el);
  if (name !== 'a' && !(name === 'area' && ns === 0)) return null;
  if (ns !== 0 && ns !== 1 && ns !== 2) return null;
  let href = $.attr(el, 'href');
  if (ns === 1) {
    if (treeState.namesTwice) href = findAttrNS(el, null, 'href')?.value ?? findAttrNS(el, NS[4], 'href')?.value;
    href ??= $.attr(el, 'xlink:href');
  }
  if (href == null) return null;
  return resolveURL(href, el);
};
const extractOrigin = value => {
  let url;
  if (typeof value === 'string') url = parseAbsRaw(value);
  else if (value && typeof value === 'object' && !$.isProxy(value)) {
    if (_hasOwn.call(value, ORIGIN_VALUE)) return value[ORIGIN_VALUE];
    if (_hasOwn.call(value, MESSAGE_ORIGIN)) return value[MESSAGE_ORIGIN];
    if (_hasOwn.call(value, UD)) url = urlState(value);
    else if ($.isNode(value)) url = hyperlinkURL(value);
    else if (value === G) return K.comparisonOrigin();
    else if (_hasOwn.call(value, KEEPER)) {
      const k = keeperOf(value);
      if (k && k.window() === value && !k.left && sameDomain(k)) return k.comparisonOrigin();
    }
  }
  if (url) {
    // A live object URL retains its creator's origin, including opaque ones.
    if (url.scheme === 'blob' && blobs.has(hrefOf(url, true))) return K.comparisonOrigin();
    return originRecord(originOf(url));
  }
  throw new TypeError('Cannot extract an origin');
};

// A domain's site includes one label above its longest public suffix.
// IP addresses, bare suffixes and single-label hosts use the whole host.
let originSuffixes;
const siteHost = host => {
  if (host[0] === '[' || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return host;
  const labels = host.split('.');
  let dot = '';
  if (labels.at(-1) === '') { labels.pop(); dot = '.'; }
  if (labels.length <= 2) return host;
  originSuffixes ??= new Set(originSuffixRules.split('\n'));
  let start = labels.length - 2, suffix = labels.at(-1);
  const limit = Math.max(0, labels.length - originSuffixDepth);
  for (let i = start; i >= limit; --i) {
    const wildcard = originSuffixes.has('*.' + suffix);
    suffix = labels[i] + '.' + suffix;
    if (originSuffixes.has('!' + suffix)) { start = i; break; }
    if (wildcard || originSuffixes.has(suffix)) start = Math.max(0, i - 1);
  }
  return labels.slice(start).join('.') + dot;
};
class Origin {
  constructor() { hide(this, ORIGIN_VALUE, originRecord('null')); }
  static from(value) {
    const record = extractOrigin(value);
    const result = Object.create(Origin.prototype);
    hide(result, ORIGIN_VALUE, record);
    return result;
  }
  get opaque() { return originSlot(this).opaque; }
  isSameOrigin(other) { return originSlot(this).key === originSlot(other).key; }
  isSameSite(other) {
    const a = originSlot(this), b = originSlot(other);
    if (a.key === b.key) return true;
    if (a.opaque || b.opaque) return false;
    const left = parseAbsRaw(a.key), right = parseAbsRaw(b.key);
    return left.scheme === right.scheme && siteHost(left.host) === siteHost(right.host);
  }
}
Object.defineProperty(Origin, 'from', { enumerable: true });
tag(Origin, 'Origin');
