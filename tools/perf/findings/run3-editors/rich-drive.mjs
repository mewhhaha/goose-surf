// One edit of rich-text.mjs for the script profiler. DO: backspace, type, paste. SIZE=200 paragraphs. DO=none only sets up.
//   DO=paste node tools/perf/js/jsprof.mjs data:text/html, --only-after --drive tools/perf/findings/run3-editors/rich-drive.mjs
const W = 'the quick brown fox jumps over a lazy dog while seven wizards mix strong potions'.split(' ');
const para = i => Array.from({ length: 40 }, (_, k) => W[(i * 7 + k * 3) % W.length]).join(' ');
export default async ({ page }) => {
  await page.setContent(`<!doctype html><html lang=en><style>body{font:14px Arial}</style><div id=e contenteditable>${Array.from({ length: +(process.env.SIZE ?? 200) }, (_, i) => `<p>${para(i)}</p>`).join('')}</div>`);
  await page.evaluate(() => { e.focus(); getSelection().selectAllChildren(e); e.offsetHeight; });
  const what = process.env.DO ?? 'paste';
  if (what === 'backspace') await page.keyboard.press('Backspace');
  if (what === 'type') await page.keyboard.press('x');
  if (what === 'paste') { await page.keyboard.press('Control+c'); await page.keyboard.press('Control+End'); await page.keyboard.press('Control+v'); }
};
