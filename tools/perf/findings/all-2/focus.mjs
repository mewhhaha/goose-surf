// focus() on each of n fields in turn, ms for all. Each page is a new tab.
//   [BUILD=dir] node tools/perf/findings/all-2/focus.mjs [--chromium]
import { open } from './lib.mjs';
const { context, close } = await open();
for (const [name, field] of [['fields on one screen', '<input>'], ['a page that scrolls', '<div><input></div>']]) {
  const times = [];
  for (const n of [100, 200, 400, 800]) {
    const page = await context.newPage();
    await page.setContent('<!doctype html>' + field.repeat(n));
    times.push(await page.evaluate(() => {
      const fields = [...document.querySelectorAll('input')];
      document.body.offsetHeight;
      const from = performance.now();
      for (const f of fields) f.focus();
      return (performance.now() - from).toFixed(0);
    }));
    await page.close();
  }
  console.log(name.padEnd(24), 'n = 100 / 200 / 400 / 800:', times.join(' / '), 'ms');
}
await close();
