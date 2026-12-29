// Rows stay in the order they were stored, all of them and those of each URL.
const cacheTable = () => ({rows:new Set(), byURL:new Map()});
const cacheKey = url => url.split('#', 1)[0];
const addCached = ({rows, byURL}, row) => {
  const key = cacheKey(row.request.url), same = byURL.get(key);
  rows.add(row);
  if (same) same.add(row); else byURL.set(key, new Set([row]));
};
const dropCached = ({rows, byURL}, row) => {
  const key = cacheKey(row.request.url), same = byURL.get(key);
  rows.delete(row);
  same.delete(row);
  if (!same.size) byURL.delete(key);
};
// The only rows that a request can match.
const cachedNear = ({rows, byURL}, request, opts) =>
  [...(request && !opts?.ignoreSearch ? byURL.get(cacheKey(request.url)) ?? [] : rows)];

// One store per browser context. The standalone document uses the same
// operations locally. No Request, Response or AbortSignal crosses the bridge.
export class CacheStore {
  #partitions = new Map();
  #serial = 0;
  #size = 0;

  // Deleting a name unlinks it. Already opened Cache objects keep working
  // until the last document or worker that opened the old cache goes away.
  #drop(partition, cache) {
    this.#size -= cache.size;
    partition.handles.delete(cache.id);
    if (!partition.handles.size) this.#partitions.delete(partition.key);
  }
  release(owner) {
    for (const partition of this.#partitions.values()) {
      for (const cache of partition.handles.values()) {
        cache.owners.delete(owner);
        if (!cache.linked && !cache.owners.size) this.#drop(partition, cache);
      }
    }
  }
  clear(origin) {
    for (const partition of this.#partitions.values()) {
      if (origin === '*' || partition.origin === origin) {
        for (const cache of partition.handles.values()) this.#drop(partition, cache);
      }
    }
  }

  ask(owner, origin, site, data) {
    if (!origin || origin === 'null') return {error:'SecurityError'};
    const {op, name, cacheId, query, options, entries} = data;
    const key = JSON.stringify([site, origin]);
    const partition = this.#partitions.get(key) ??
      {key, origin, names:new Map(), handles:new Map()};
    const {names, handles} = partition;
    // Charge for names, metadata and encoded bodies. Reject oversized
    // writes before publishing any part of an addAll batch.
    const limit = 32 * 1024 * 1024;
    if (op === 'open') {
      let cache = names.get(name);
      if (!cache) {
        const size = 256 + name.length * 2;
        if (this.#size + size > limit) return {error:'QuotaExceededError'};
        cache = {id:++this.#serial, linked:true, owners:new Set(), ...cacheTable(), size};
        this.#size += size;
        this.#partitions.set(key, partition);
        names.set(name, cache);
        handles.set(cache.id, cache);
      }
      cache.owners.add(owner);
      return {value:cache.id};
    }
    if (op === 'has') return {value:names.has(name)};
    if (op === 'names') return {value:[...names.keys()]};
    if (op === 'unlink') {
      const cache = names.get(name);
      if (!cache) return {value:false};
      names.delete(name);
      cache.linked = false;
      if (!cache.owners.size) this.#drop(partition, cache);
      return {value:true};
    }
    const matches = (entry, request, opts = {}) => {
      if (!request) return true;
      if (!opts.ignoreMethod && request.method !== 'GET') return false;
      const path = url => url.split(opts.ignoreSearch ? /[?#]/ : '#', 1)[0];
      if (path(request.url) !== path(entry.request.url)) return false;
      if (opts.ignoreVary) return true;
      const header = (req, name) => {
        const fields = req.headers.filter(h => h[0] === name);
        return fields.length ? fields.map(h => h[1]).join(', ') : null;
      };
      return entry.vary.every(k => header(request,k) === header(entry.request,k));
    };
    if (op === 'find') {
      for (const [k,cache] of names) {
        if (name !== undefined && name !== k) continue;
        const hit = cachedNear(cache,query,options).find(row => matches(row,query,options));
        if (hit) return {value:hit.response};
      }
      return {};
    }
    const cache = handles.get(cacheId);
    if (!cache?.owners.has(owner)) return {error:'InvalidStateError'};
    if (op === 'put') {
      const added = cacheTable(), dropped = new Set();
      let delta = 0;
      for (const entry of entries) {
        const hit = row => matches(row,entry.request);
        if (cachedNear(added,entry.request).some(hit)) return {error:'InvalidStateError'};
        // Account for the already encoded body without serializing it again.
        const {body, ...metadata} = entry.response;
        const size = 128 + (body?.length ?? 0) + 2 * JSON.stringify({...entry, response:metadata}).length;
        delta += size;
        addCached(added, {...entry, size});
        for (const row of cachedNear(cache,entry.request)) if (hit(row)) dropped.add(row);
      }
      for (const row of dropped) delta -= row.size;
      if (this.#size + delta > limit) return {error:'QuotaExceededError'};
      for (const row of dropped) dropCached(cache,row);
      for (const row of added.rows) addCached(cache,row);
      cache.size += delta;
      this.#size += delta;
      return {};
    }
    const near = cachedNear(cache,query,options), hit = row => matches(row,query,options);
    if (op === 'match') return {value:near.find(hit)?.response};
    if (op === 'delete') {
      let removed = 0;
      for (const row of near.filter(hit)) {
        dropCached(cache,row);
        removed += row.size;
      }
      cache.size -= removed;
      this.#size -= removed;
      return {value:removed !== 0};
    }
    return {value:near.filter(hit).map(row => op === 'keys' ? row.request : row.response)};
  }
}

// Contents of files go between page and host as JSON in JSON, where a byte can
// take seven. If the start shows that they need much more room that way, they
// go as base64, which takes a third more.
export const betterAsBase64 = bytes => {
  if (bytes.length < 1024) return false;
  const start = bytes.slice(0, 4096), sent = JSON.stringify(JSON.stringify(start));
  return sent.length + sent.replace(/[\0-\x7f]+/g, '').length > start.length * 1.5;
};
// The origin private file systems of one browser context, a tree per origin
// and storage site. A standalone document uses the same operations locally.
// File contents are binary strings. An open writable stream shares its file's
// lock; a synchronous access handle holds it alone.
export class OpfsStore {
  #partitions = new Map();
  #locks = new Map();
  #serial = 0;

  release(owner) {
    for (const [id, lock] of this.#locks) if (lock.owner === owner) this.#unlock(id);
  }
  clear(origin) {
    for (const [key, partition] of this.#partitions) {
      if (origin === '*' || partition.origin === origin) this.#partitions.delete(key);
    }
  }
  #unlock(id) {
    const lock = this.#locks.get(id);
    if (!lock) return;
    this.#locks.delete(id);
    if (lock.mode === 'sync') lock.node.exclusive = false;
    else lock.node.writers--;
  }

  // The same for a document or worker in another process.
  askFor(owner, origin, site, data) {
    if (data.base64) {
      try { data = {...data, data:atob(data.data)}; }
      catch { return {error:'InvalidStateError'}; }
    }
    const r = this.ask(owner, origin, site, data), bytes = r.value?.data;
    return bytes && betterAsBase64(bytes) ? {value:{...r.value, data:btoa(bytes), base64:true}} : r;
  }
  ask(owner, origin, site, data) {
    if (!origin || origin === 'null') return {error:'SecurityError'};
    const {op, path, name, kind, id} = data;
    const key = JSON.stringify([site, origin]);
    let partition = this.#partitions.get(key);
    if (!partition) this.#partitions.set(key, partition = {origin, root:{kind:'directory', children:new Map()}});
    const find = (parts, wanted) => {
      let node = partition.root;
      for (const part of parts) node = node?.children?.get(part);
      return node?.kind === wanted ? node : null;
    };
    const busy = node => node.kind === 'file' ? node.exclusive || node.writers > 0 : [...node.children.values()].some(busy);
    if (op === 'unlock') { this.#unlock(id); return {}; }
    if (op === 'commit' || op === 'patch') {
      const lock = this.#locks.get(id);
      if (!lock) return {error:'InvalidStateError'};
      const {node} = lock;
      if (op === 'commit') {
        node.data = data.data;
        this.#unlock(id);
      } else {
        const {at, size} = data;
        const head = node.data.length >= at ? node.data.slice(0, at) : node.data + '\0'.repeat(at - node.data.length);
        node.data = (head + data.data + node.data.slice(at + data.data.length)).slice(0, size);
      }
      node.modified = Date.now();
      return {};
    }
    if (op === 'read' || op === 'open') {
      const node = find(path, 'file');
      if (!node) return {error:'NotFoundError'};
      if (op === 'read') return {value:{data:node.data, modified:node.modified}};
      const sync = data.mode === 'sync';
      if (node.exclusive || (sync && node.writers)) return {error:'NoModificationAllowedError'};
      if (sync) node.exclusive = true;
      else node.writers++;
      this.#locks.set(++this.#serial, {node, owner, mode:data.mode});
      return {value:{id:this.#serial, data:data.keep ? node.data : ''}};
    }
    const dir = find(path, 'directory');
    if (!dir) return {error:'NotFoundError'};
    if (op === 'list') return {value:[...dir.children].map(([k, node]) => [k, node.kind])};
    let node = dir.children.get(name);
    if (op === 'child') {
      if (!node) {
        if (!data.create) return {error:'NotFoundError'};
        dir.children.set(name, node = kind === 'file' ? {kind, data:'', modified:Date.now(), writers:0, exclusive:false} : {kind, children:new Map()});
      }
      return node.kind === kind ? {} : {error:'TypeMismatchError'};
    }
    if (op === 'empty') node = dir; // the root itself stays
    if (!node) return {error:'NotFoundError'};
    if (busy(node)) return {error:'NoModificationAllowedError'};
    if (node.kind === 'directory' && node.children.size && !data.recursive) return {error:'InvalidModificationError'};
    if (op === 'empty') dir.children.clear();
    else dir.children.delete(name);
    return {};
  }
}
