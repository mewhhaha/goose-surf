// One broker per isolated document. A worker only gets access when its
// creator (or its own child) sends it that particular buffer. No process
// supplies an origin, an engine identity, or an address in another engine.
// Both hosts can represent raw bytes as Latin-1. Bound the work of a
// single store to one or two chunks, even on a large buffer.
const chunk = 4096;
export class SharedMemory {
  #stores = new Map();
  #next = 0;
  #bytes = 0;

  release(agent) {
    for (const [id, store] of this.#stores) {
      if (!store.members.delete(agent)) continue;
      for (const w of store.waiters) {
        if (w.agent === agent) {
          clearTimeout(w.timer);
          store.waiters.delete(w);
        }
      }
      if (!store.members.size) {
        this.#bytes -= store.length;
        this.#stores.delete(id);
      }
    }
  }

  answer(agent, parent, request) {
    const {op, id, offset, size, value, timeout, ticket} = request;
    const reply = result => agent.engine.answerDialog(true, JSON.stringify(result));
    const store = this.#stores.get(id);
    if (op === 'share') {
      let target = parent;
      if (request.child !== undefined) target = agent.workers.get(request.child);
      if (target?.sharedMemory !== this) return reply(null);
      if (id === undefined) {
        // Bound the bytes retained outside the page's own RSS budget.
        if (typeof value !== 'string' || value.length + this.#bytes > 16 * 1024 * 1024 ||
            this.#stores.size >= 4096) return reply(null);
        this.#bytes += value.length;
        const chunks = [];
        for (let i = 0; i < value.length; i += chunk) chunks.push(value.slice(i, i + chunk));
        this.#stores.set(++this.#next, {chunks, length:value.length, members:new Set([agent, target]), waiters:new Set()});
        return reply(this.#next);
      }
      if (!store?.members.has(agent)) return reply(null);
      store.members.add(target);
      return reply(id);
    }
    if (!store?.members.has(agent)) return reply(null);
    if (op === 'open') return reply(store.chunks.join(''));
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(size) || size < 1 || size > chunk ||
        offset + size > store.length) return reply(null);
    const index = Math.floor(offset / chunk), start = offset % chunk;
    let span = store.chunks[index];
    if (start + size > chunk) span += store.chunks[index + 1];
    const bytes = span.slice(start, start + size);
    if (op === 'bytes' || op === 'exchange') {
      if (op === 'exchange' && bytes !== request.expected) return reply(false);
      if (value !== undefined) {
        if (typeof value !== 'string' || value.length !== size) return reply(null);
        span = span.slice(0, start) + value + span.slice(start + size);
        store.chunks[index] = span.slice(0, chunk);
        if (span.length > chunk) store.chunks[index + 1] = span.slice(chunk);
      }
      if (op === 'bytes') return agent.engine.answerDialog(true, bytes);
      return reply(true);
    }
    const {waiters} = store;
    if (op === 'notify') {
      let n = 0;
      for (const w of waiters) {
        if (n >= request.count) break;
        if (w.offset === offset) { w.finish('ok'); n++; }
      }
      return reply(n);
    }
    if (op !== 'wait' || (!parent && !ticket)) return reply(null);
    // Compare and enqueue in a single turn, including for waitAsync.
    if (bytes !== request.expected) return reply('not-equal');
    if (timeout === 0) return reply('timed-out');
    if (timeout !== null && !(Number.isFinite(timeout) && timeout > 0)) return reply(null);
    const w = {agent, offset, finish(result) {
      if (!waiters.delete(w)) return;
      clearTimeout(w.timer);
      if (ticket) agent.engine.fetched(-1, {sharedWake:{ticket, result}});
      else reply(result);
    }};
    waiters.add(w);
    const sleep = remaining => {
      const delay = Math.min(remaining, 2 ** 31 - 1);
      w.timer = setTimeout(() => {
        if (remaining > delay) sleep(remaining - delay);
        else w.finish('timed-out');
      }, delay);
    };
    if (timeout !== null) sleep(Math.ceil(timeout));
    if (ticket) reply('waiting');
  }
}
