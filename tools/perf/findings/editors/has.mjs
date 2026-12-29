// Toggle a class 20 times on a badge next to SIZE paragraphs, with a layout read after each, under one rule that no element matches.
const N = Number(process.env.SIZE ?? 2000);
export default async ({ page, phase }) => {
  for (const rule of ['', '.card:has(.c){}', '.card:has(+ .c){}', '.x :has(.c){}']) {
    await page.setContent(`<!doctype html><html lang=en><style>${rule.replace('{}', '{color:red}')}</style>${Array.from({ length: N }, (_, i) => `<p class=row>Row ${i} <b class=k>bold</b></p>`).join('')}<div id=badge class=a>x</div>`);
    await page.evaluate(() => { badge.offsetTop; badge.classList.toggle('c'); badge.offsetTop; });
    await phase(rule || 'no rule', () => page.evaluate(() => { for (let i = 0; i < 20; i++) { badge.classList.toggle('c'); badge.offsetTop; } }));
  }
};
