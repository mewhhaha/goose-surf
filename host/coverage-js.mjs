// JavaScript coverage: Profiler.startPreciseCoverage, takePreciseCoverage and
// stopPreciseCoverage, for any number of sessions of a page at once.
//
// The engine counts the calls of each function, and how often its parts run,
// where V8 does (cov_hit in src/es_compile.goose). Here the counts become the
// ranges that Chromium answers, which are V8's: see blocksOf.
import { now } from './common.mjs';

// The parts of a function from outside in. A place without an end is where
// something goes on: after a loop, or after `return`, where nothing does.
const inOrder = (a, b) => a.start - b.start || b.end - a.end;

// Calls visit(block, parent, next) for each, and leaves out those for which it
// answers true. `next` is the block that follows inside of the parent, if any.
const sift = (fn, blocks, visit) => {
  const kept = [], around = [fn];
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i], next = blocks[i + 1];
    while (around.length > 1 && around.at(-1).end <= block.start) around.pop();
    const parent = around.at(-1);
    if (visit(block, parent, next && next.start < parent.end ? next : undefined, kept.at(-1))) continue;
    kept.push(block);
    around.push(block);
  }
  return kept;
};
const joinNeighbours = (block, parent, next) => {
  if (next?.start !== block.end || next.count !== block.count) return false;
  next.start = block.start;
  return true;
};
const same = (a, b) => a?.start === b.start && a.end === b.end;
const joinSame = (block, parent, next, before) => {
  if (!same(before, block)) return false;
  before.count = Math.max(before.count, block.count);
  return true;
};

// The steps of V8's CollectBlockCoverage, in its order.
const blocksOf = (fn, parts) => {
  let blocks = [];
  for (let i = 0; i < parts.length; i += 3) blocks.push({ start: parts[i], end: parts[i + 1], count: parts[i + 2] });
  blocks.sort(inOrder);
  // Two at one place are one, and one at the start of a part is none.
  blocks = blocks.filter((b, i) => {
    if (b.end !== -1) return true;
    const next = blocks[i + 1];
    if (next && same(next, b)) { next.count = Math.max(next.count, b.count); return false; }
    return true;
  });
  blocks = blocks.filter((b, i) => b.end !== -1 || blocks[i - 1]?.start !== b.start);
  blocks = sift(fn, blocks, (block, parent, next) => {
    if (block.start >= fn.end) return true;
    if (block.end === -1) block.end = next ? next.start : parent === fn ? fn.end - 1 : parent.end;
    return false;
  });
  blocks = sift(fn, blocks, joinNeighbours).sort(inOrder);
  blocks = sift(fn, blocks, joinSame);
  blocks = sift(fn, blocks, (block, parent) => block.count === parent.count);
  blocks = sift(fn, blocks, joinNeighbours);
  blocks = sift(fn, blocks, (block, parent) => !block.count && !parent.count);
  return blocks.filter(b => b.start !== b.end);
};

const functionsOf = (fns, { detailed, callCount, told }) => {
  const functions = [], around = [], once = n => callCount ? n : Math.min(n, 1);
  const list = [...fns].map(([key, [functionName, start, end, count, block, parts]]) => ({ key, functionName, start, end, count, block, parts })).sort(inOrder);
  for (const fn of list) {
    while (around.length && around.at(-1).end <= fn.start) around.pop();
    const isBlockCoverage = !!detailed && !!fn.block;
    const blocks = isBlockCoverage ? blocksOf({ ...fn, count: once(fn.count) }, fn.parts.map((x, i) => i % 3 === 2 ? once(x) : x)) : [];
    let { count } = fn;
    if (!callCount && count) {
      // Without counts a call is told of once, or with the parts each time.
      count = blocks.length || !told.has(fn.key) ? 1 : 0;
      told.add(fn.key);
    }
    if (!count && !around.at(-1)?.count && !blocks.length) continue;
    around.push({ end: fn.end, count });
    functions.push({ functionName: fn.functionName, ranges: [{ start: fn.start, end: fn.end, count }, ...blocks].map(b => ({ startOffset: b.start, endOffset: b.end, count: b.count })), isBlockCoverage });
  }
  return functions;
};

export class JsCoverage {
  #frames; // () => the frames of the page
  #changed; // tells the engines whether to count
  #sessions = new Map(); // sessionId -> {detailed, callCount, scripts: frame -> {base, scripts, told}}

  constructor(frames, changed) { this.#frames = frames; this.#changed = changed; }
  get on() { return this.#sessions.size > 0; }
  // Has every session take note of what ran until now.
  async #collect() {
    const live = [...this.#frames()].filter(f => f.engine && f.base);
    for (const session of this.#sessions.values()) for (const [frame, { base }] of session.seen) if (!live.includes(frame) || frame.base !== base) session.seen.delete(frame);
    await Promise.all(live.map(async frame => {
      const { base } = frame, sessions = [...this.#sessions.values()];
      const { counts = [] } = await frame.call('Profiler.takeCounts', {}).catch(() => ({}));
      if (frame.base !== base) return;
      for (const session of sessions) {
        let seen = session.seen.get(frame);
        if (!seen) session.seen.set(frame, seen = { base, scripts: new Map(), told: new Map() });
        for (const { id, url, fns } of counts) {
          if (!seen.scripts.has(id)) seen.scripts.set(id, { url, fns: new Map() });
          const known = seen.scripts.get(id).fns;
          // They come in one order. A script can be all of one arrow function, and has both.
          for (const [i, fn] of fns.entries()) {
            const key = fn[1] + ':' + fn[2] + ':' + i, before = known.get(key);
            known.set(key, before ? add(before, fn) : fn);
          }
        }
      }
    }));
  }
  async start(sessionId, { callCount = false, detailed = false }) {
    if (this.on) await this.#collect();
    this.#sessions.set(sessionId, { callCount, detailed, seen: new Map() });
    this.#changed();
    return { timestamp: now() };
  }
  async take(sessionId) {
    const session = this.#sessions.get(sessionId);
    if (!session) throw Error('Precise coverage has not been started.');
    await this.#collect();
    const result = [];
    for (const [frame, seen] of session.seen) {
      for (const [id, { url, fns }] of seen.scripts) {
        // The numbers of a document's own scripts are only its own, see parsed in page.mjs.
        const scriptId = id < 0 ? seen.base + '.' + -id : String(id);
        if (!seen.told.has(id)) seen.told.set(id, new Set());
        const functions = functionsOf(fns, { ...session, told: seen.told.get(id) });
        if (functions.length) result.push({ scriptId, url, functions });
      }
      seen.scripts.clear();
    }
    return { result, timestamp: now() };
  }
  stop(sessionId) {
    if (this.#sessions.delete(sessionId)) this.#changed();
    return {};
  }
}
// The counts of one function from two times, or of code that is there twice.
const add = (a, b) => {
  const places = new Map();
  for (const parts of [a[5], b[5]]) for (let i = 0; i < parts.length; i += 3) {
    const key = parts[i] + ':' + parts[i + 1], at = places.get(key);
    if (at) at[2] += parts[i + 2]; else places.set(key, parts.slice(i, i + 3));
  }
  return [a[0], a[1], a[2], a[3] + b[3], a[4] || b[4], [...places.values()].flat()];
};
