// Copies 50, 200 and 400 paragraphs of rich text and pastes them, at the end and in the middle of a paragraph by turns.
//   node tools/perf/findings/forms/run.mjs tools/perf/findings/run3-editors/paste.mjs
// HASH=1 prints a hash of the result (markup and caret), to compare builds.
import { createHash } from 'node:crypto';
import rich from './rich-drive.mjs';
export default async ({ page, phase, run }) => {
  for (const n of [50, 200, 400]) {
    process.env.SIZE = n; process.env.DO = 'none';
    await rich({ page });
    await page.keyboard.press('Control+c');
    if (run % 2) await page.keyboard.press('Control+End');
    else { await page.keyboard.press('Control+Home'); await page.evaluate(() => getSelection().collapse(e.firstChild.firstChild, 9)); }
    await phase('paste ' + n, () => page.keyboard.press('Control+v'));
    if (process.env.HASH) console.log(run % 2 ? 'end' : 'middle', n, createHash('md5').update(await page.evaluate(() => e.innerHTML + getSelection().focusOffset + getSelection().focusNode.data)).digest('hex'));
  }
};
