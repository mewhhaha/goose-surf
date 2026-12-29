// Ten reads of a height in the page, in a frame of the same site, and in both by turns. SIZE rows in each.
const N = Number(process.env.SIZE ?? 1000);
export default async ({ page, phase }) => {
  await page.setContent('<!doctype html><html lang=en><style>body{font:14px Arial}</style><div id=root></div><iframe id=f></iframe>');
  await page.evaluate(N => {
    const rows = Array.from({ length: N }, (_, i) => `<p>Row ${i} <b>bold</b> some text</p>`).join('');
    root.innerHTML = rows;
    const d = window.d = f.contentDocument;
    d.open(); d.write('<!doctype html><html lang=en><style>body{font:14px Arial}</style>' + rows); d.close();
    root.offsetHeight; d.body.offsetHeight;
  }, N);
  await phase('page x10', () => page.evaluate(() => { for (let i = 0; i < 10; i++) root.offsetHeight; }));
  await phase('frame x10', () => page.evaluate(() => { for (let i = 0; i < 10; i++) d.body.offsetHeight; }));
  await phase('page, frame x10', () => page.evaluate(() => { for (let i = 0; i < 10; i++) { root.offsetHeight; d.body.offsetHeight; } }));
};
