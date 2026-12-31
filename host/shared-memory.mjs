// One broker per isolated document. A worker only gets access when its
// creator (or its own child) sends it that particular buffer. No process
// supplies an origin, an engine identity, or an address in another engine.
// Both hosts can represent raw bytes as Latin-1. Bound the work of a
// single store to one or two chunks, even on a large buffer.
const chunk = 4096;
const MAX_BYTES = 16 * 1024 * 1024;
const MAX_STORES = 4096;
const MAX_WAITERS = 4096;
const isBytes = s => {
  if (typeof s !== 'string') return false;
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) > 255) return false;
  return true;
};

// A host timer can fire before the requested interval has elapsed. Keep
// the waiter eligible for notification until the deadline, including when
// the delay exceeds the largest interval supported by setTimeout.
export const waitTimeout = (ms, expire) => {
  if (ms === Infinity) return () => {};
  if (!(Number.isFinite(ms) && ms > 0)) throw new RangeError('Invalid wait timeout');
  let canceled = false;
  const deadline = performance.now() + ms;
  const arm = remaining => setTimeout(tick, Math.max(1, Math.min(Math.ceil(remaining), 2 ** 31 - 1)));
  function tick() {
    if (canceled) return;
    const remaining = deadline - performance.now();
    if (remaining > 0) timer = arm(remaining);
    else expire();
  }
  let timer = arm(ms);
  return () => {
    if (canceled) return;
    canceled = true;
    clearTimeout(timer);
  };
};

export class SharedMemory {
  #stores = new Map();
  #next = 0;
  #bytes = 0;
  #waiters = 0;

  release(agent) {
    for (const [id, store] of this.#stores) {
      store.members.delete(agent);
      for (const w of store.waiters) {
        if (w.agent === agent) {
          w.cancel?.();
          store.waiters.delete(w);
          this.#waiters--;
        }
      }
      if (!store.members.size) {
        for (const w of store.waiters) {
          w.cancel?.();
          this.#waiters--;
        }
        store.waiters.clear();
        this.#bytes -= store.length;
        this.#stores.delete(id);
      }
    }
  }

  #canAccess(store, agent) {
    if (!store) return false;
    if (store.members.has(agent)) return true;
    // Same-origin isolated documents sharing one engine process can pass
    // SharedArrayBuffer references directly across realms.
    const owner = agent.engine?.owner;
    if (!owner || !agent.origin || agent.origin === 'null') return false;
    for (const m of store.members) {
      if (m.engine?.owner === owner && m.origin === agent.origin) {
        store.members.add(agent);
        return true;
      }
    }
    return false;
  }

  answer(agent, parent, request) {
    const {op, id, offset, size, value, timeout, ticket} = request;
    const deny = () => op === 'bytes'
      ? agent.engine.answerDialog(false, '')
      : agent.engine.answerDialog(true, 'null');
    const reply = result => agent.engine.answerDialog(true, JSON.stringify(result));
    const store = this.#stores.get(id);
    if (op === 'share') {
      let target = parent;
      if (request.child !== undefined) {
        target = agent.workers.get(request.child);
        if (!target && agent.closedSharedWorkers?.has(request.child)) {
          if (id !== undefined && !this.#canAccess(store, agent)) return deny();
          return reply('closed');
        }
      }
      if (target?.sharedMemory !== this) return deny();
      if (id === undefined) {
        // Bound the bytes retained outside the page's own RSS budget.
        if (!isBytes(value)) return deny();
        const needBytes = Number.isSafeInteger(request.needBytes) && request.needBytes >= value.length ? request.needBytes : value.length;
        const needStores = Number.isSafeInteger(request.needStores) && request.needStores >= 1 ? request.needStores : 1;
        if (needBytes + this.#bytes > MAX_BYTES || this.#stores.size + needStores > MAX_STORES) return deny();
        this.#bytes += value.length;
        const chunks = [];
        for (let i = 0; i < value.length; i += chunk) chunks.push(value.slice(i, i + chunk));
        this.#stores.set(++this.#next, {chunks, length:value.length, members:new Set([agent, target]), waiters:new Set()});
        return reply(this.#next);
      }
      if (!this.#canAccess(store, agent)) return deny();
      store.members.add(target);
      return reply(id);
    }
    if (!this.#canAccess(store, agent)) return deny();
    if (op === 'open') return reply(store.chunks.join(''));
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(size) || size < 1 || size > chunk ||
        offset > store.length - size) return deny();
    const index = Math.floor(offset / chunk), start = offset % chunk;
    let span = store.chunks[index];
    if (start + size > chunk) span += store.chunks[index + 1];
    const bytes = span.slice(start, start + size);
    if (op === 'bytes' || op === 'exchange') {
      if (op === 'exchange') {
        if (!isBytes(request.expected) || request.expected.length !== size) return deny();
        if (bytes !== request.expected) return reply(false);
      }
      if (value !== undefined) {
        if (!isBytes(value) || value.length !== size) return deny();
        span = span.slice(0, start) + value + span.slice(start + size);
        store.chunks[index] = span.slice(0, chunk);
        if (span.length > chunk) store.chunks[index + 1] = span.slice(chunk);
      }
      if (op === 'bytes') return agent.engine.answerDialog(true, value === undefined ? bytes : '');
      return reply(true);
    }
    const {waiters} = store;
    if (op === 'notify') {
      if ((size !== 4 && size !== 8) || offset % size !== 0) return deny();
      if (typeof request.count !== 'number' || !(request.count >= 0)) return deny();
      let n = 0;
      for (const w of waiters) {
        if (n >= request.count) break;
        if (w.offset === offset) { w.finish('ok'); n++; }
      }
      return reply(n);
    }
    if (op !== 'wait' || (size !== 4 && size !== 8) || offset % size !== 0) return deny();
    if (!isBytes(request.expected) || request.expected.length !== size) return deny();
    const async = ticket !== false && ticket !== undefined && ticket !== null;
    if (async ? !(Number.isSafeInteger(ticket) && ticket > 0) : !parent) return deny();
    // Compare and enqueue in a single turn, including for waitAsync.
    if (bytes !== request.expected) return reply('not-equal');
    if (timeout === 0) return reply('timed-out');
    if (timeout !== null && !(Number.isFinite(timeout) && timeout > 0)) return deny();
    if (this.#waiters >= MAX_WAITERS) return deny();
    const w = {agent, offset, cancel:undefined, finish: result => {
      if (!waiters.delete(w)) return;
      this.#waiters--;
      w.cancel?.();
      if (async) agent.engine.fetched(-1, {sharedWake:{ticket, result}});
      else reply(result);
    }};
    waiters.add(w);
    this.#waiters++;
    if (timeout !== null) w.cancel = waitTimeout(timeout, () => w.finish('timed-out'));
    if (async) reply('waiting');
  }
}
