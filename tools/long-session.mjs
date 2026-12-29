// Feed one or more JSON lines from bench-browser.mjs to this summarizer.
// Keep stages and tabs separate. Never compare across a document reset.
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';

const perBatch = {pixels:4, background:4, instance:6, code:40};

for await (const line of createInterface({input:process.stdin})) {
  const {kind, workload, stage, mode, data, closed, afterClosePss} = JSON.parse(line);
  assert(data?.length, 'Expected a completed lifetime run');
  for (const [name, samples] of Object.entries(Object.groupBy(data, p => p.stage ?? p.tab ?? stage ?? workload))) {
    const count = p => p.removed ?? p.replaced ?? p.count ?? p.batch * perBatch[name];
    const end = count(samples.at(-1));
    const warm = samples.find(p => count(p) >= end / 5);
    const mid = samples.find(p => count(p) >= end / 2);
    assert(end > count(mid), 'Need samples at and after halfway');
    const summary = {};
    for (const key of ['pss','host','factory','page','workers','imageSlots','cssImageSlots',
      'internedTextBytes','textBytes','bytecodeBytes','usedSize','wasmBytes','wasmInstanceSlots','wasmMemorySlots',
      'domNodes','handleSlots','liveRealms']) {
      const read = p => p[key] ?? p.heap?.[key];
      const last = read(samples.at(-1));
      if (last == null) continue;
      const peak = Math.max(...samples.map(read).filter(Number.isFinite));
      const late = (last - read(mid)) * 1000 / (end - count(mid));
      assert(Number.isFinite(late) && Number.isFinite(read(warm)), 'Missing checkpoint for ' + key);
      summary[key] = {warm:read(warm), mid:read(mid), end:last, peak, latePer1000:late};
    }
    const after = closed?.[name]?.pss ?? afterClosePss;
    console.log(JSON.stringify({kind, workload, name, mode, warm:count(warm), mid:count(mid), end, after, summary}));
  }
}
