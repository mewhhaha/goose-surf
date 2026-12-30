// The first edit of a page loads the editing commands. One edit per fresh page, with and without loading them before.
//   node tools/perf/findings/forms/run.mjs --runs 28 tools/perf/findings/run3-editors/first-edit.mjs
import rich from './rich-drive.mjs';
export default async ({ page, phase, run }) => {
  process.env.SIZE = 200; process.env.DO = 'none';
  const loaded = run % 2, key = run % 4 < 2 ? 'Backspace' : 'x';
  await rich({ page });
  if (loaded) await phase('load', () => page.evaluate(() => document.queryCommandState('bold')));
  await phase((loaded ? 'loaded ' : 'first ') + key, () => page.keyboard.press(key));
};
