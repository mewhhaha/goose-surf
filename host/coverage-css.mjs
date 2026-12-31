// CSS rule usage: CSS.startRuleUsageTracking, takeCoverageDelta and
// stopRuleUsageTracking, for any number of sessions of a page at once.
//
// The engine notes which rules match while any session tracks. It knows them by
// name (cov_places in src/ks_css.goose); the document turns names into places in
// the text that CSS.getStyleSheetText gives (usedPlaces in src/web/5-cssom.js).
import { now } from './common.mjs';

let starts = 0;

// Is a frame in the document of another, without a box?
const unseen = frame => { for (; frame && !frame.main; frame = frame.parent) if (frame.size?.hidden) return true; return false; };

export class CssCoverage {
  #frames; // () => the frames of the page
  #sessions = new Map(); // sessionId -> {used: frame -> {base, names}, told}
  #run = 0;

  constructor(frames) { this.#frames = frames; }
  #live() { return [...this.#frames()].filter(f => f.engine && f.base); }
  #track(frame, enabled) { return frame.call('CSS.trackUsedRules', { enabled, run: this.#run }).catch(() => {}); }
  // A frame has a new document.
  watch(frame) { if (this.#sessions.size && frame.base) this.#track(frame, true); }
  forget(frame) { for (const { used } of this.#sessions.values()) used.delete(frame); }
  // Has every session take note of what was used until now.
  async #collect() {
    await Promise.all(this.#live().map(async frame => {
      const { base } = frame;
      if (unseen(frame)) return;
      const { used = [] } = await frame.call('CSS.takeUsedRules', {}).catch(() => ({}));
      if (frame.base !== base) return;
      for (const session of this.#sessions.values()) {
        let known = session.used.get(frame);
        if (known?.base !== base) session.used.set(frame, known = { base, names: new Map() });
        for (const entry of used) known.names.set(entry.join(), entry);
      }
    }));
  }
  async start(sessionId) {
    if (this.#sessions.has(sessionId)) return {};
    if (this.#sessions.size) await this.#collect();
    this.#sessions.set(sessionId, { used: new Map(), told: new Set() });
    this.#run = ++starts;
    await Promise.all(this.#live().map(f => this.#track(f, true)));
    return {};
  }
  async take(sessionId) {
    const session = this.#sessions.get(sessionId);
    if (!session) throw Error('CSS rule usage tracking is not enabled');
    await this.#collect();
    const coverage = [];
    await Promise.all(this.#live().map(async frame => {
      const known = session.used.get(frame);
      if (!known?.names.size || known.base !== frame.base) return;
      const places = await frame.hook('usedRules', [...known.names.values()]).catch(() => []);
      if (known.base !== frame.base) return;
      for (const [id, startOffset, endOffset] of places) {
        const styleSheetId = 'style-sheet-' + known.base + '-' + id, key = styleSheetId + ':' + startOffset + ':' + endOffset;
        if (session.told.has(key)) continue;
        session.told.add(key);
        coverage.push({ styleSheetId, startOffset, endOffset, used: true });
      }
    }));
    return { coverage, timestamp: now() };
  }
  async stop(sessionId) {
    const { coverage } = await this.take(sessionId);
    this.drop(sessionId);
    return { ruleUsage: coverage };
  }
  drop(sessionId) {
    if (this.#sessions.delete(sessionId) && !this.#sessions.size) for (const f of this.#live()) this.#track(f, false);
  }
}
