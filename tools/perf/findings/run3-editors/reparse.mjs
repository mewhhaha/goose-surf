// CodeMirror: what its own parser does for each of 30 keys. Steps, distinct starts, time and how far it got.
//   node tools/perf/findings/forms/run.mjs --runs 1 tools/perf/findings/run3-editors/reparse.mjs
import type from './type.mjs';
export default async o => {
  process.env.ED = 'cm'; process.env.ONLY = 'load';
  await type(o); delete process.env.ONLY;
  const { page, phase } = o;
  await page.waitForTimeout(1500);
  await page.locator('.cm-content .cm-line').nth(1).click();
  await page.evaluate(() => {
    const p = Object.getPrototypeOf(P.startParse('a')), adv = p.advance; window.log = []; let last = null;
    p.advance = function () {
      if (last !== this) { last = this; log.push({ from: this.parsedPos, frags: this.fragments?.fragments?.length ?? null, steps: 0, ms: 0, stacks: 0 }); }
      const l = log.at(-1), t = performance.now(), r = adv.call(this);
      l.ms += performance.now() - t; l.steps++; l.stacks += this.stacks.length; l.to = this.parsedPos; l.done = !!r; return r;
    };
  });
  await page.keyboard.type('hello wide world of the typing');
  await page.waitForTimeout(500);
  await phase('parses', () => page.evaluate(() => log.length + ' line: ' + ed.state.doc.line(2).text.slice(0, 140)));
  console.log(await page.evaluate(() => log.map(l => `${l.from}-${l.to} ${l.done ? 'done' : 'cut'} steps ${l.steps} stacks ${l.stacks} ${l.ms.toFixed(1)}ms`).slice(0, 34).join('\n')));
};
