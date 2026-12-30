// The keys of editors.mjs as a step for the script profiler. ED: cm slate ck lexical quill. KEYS=0 only clicks, to subtract.
//   ED=cm node tools/perf/js/jsprof.mjs out/perf-editors/cm.html --only-after --drive tools/perf/findings/run3-editors/drive.mjs
const at = { cm: '.cm-content .cm-line', slate: '#ed [data-slate-node=element]', ck: '.ck-content p', lexical: '#root p', quill: '.ql-editor p' };
const raf = page => page.evaluate(() => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0))));
export default async ({ page }) => {
  await page.waitForFunction(() => window.ready, null, { timeout: 30000 });
  await raf(page);
  await page.locator(at[process.env.ED]).nth(1).click();
  await raf(page);
  await page.keyboard.type('hello wide world of the typing'.slice(0, +(process.env.KEYS ?? 30)));
  await raf(page);
};
