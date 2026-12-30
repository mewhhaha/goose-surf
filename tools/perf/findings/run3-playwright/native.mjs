// For tools/perf/native/profile.mjs: CASE=role node tools/perf/native/profile.mjs native.mjs --phase run
import { cases, page_html } from './cases.mjs';
export default async function ({ page, phase }) {
  const [rows, run, before, after] = cases[process.env.CASE || 'role'];
  await page.setContent(page_html(+(process.env.ROWS || rows)));
  await before?.(page); await run(page); await after?.(page);
  await before?.(page);
  await phase('run', () => run(page));
  await after?.(page);
}
