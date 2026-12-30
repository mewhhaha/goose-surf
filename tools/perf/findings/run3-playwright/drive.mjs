// For the profilers: CASE=role node tools/perf/js/jsprof.mjs blank.html --only-after --drive drive.mjs
import { cases, page_html } from './cases.mjs';
export default async ({ page }) => {
  const [rows, run, before, after] = cases[process.env.CASE || 'role'];
  if (!page.ready) { await page.setContent(page_html(+(process.env.ROWS || rows))); page.ready = 1; await before?.(page); await run(page); await after?.(page); return; }
  await before?.(page); await run(page); await after?.(page);
};
