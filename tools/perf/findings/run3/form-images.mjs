// Adds N named images to a form and reads a few properties after each. Shows that the time grows with the square of N.
//   node tools/perf/findings/run3/form-images.mjs [--chromium]
import { open } from '../all-2/lib.mjs';
const { context, close } = await open();
for (const n of [500, 1000, 2000]) for (const what of ['src', 'width', 'form', 'named', 'length']) {
  const page = await context.newPage();
  await page.setContent('<!doctype html><body>');
  console.log(String(n).padStart(5), what.padEnd(7), await page.evaluate(([n, what]) => {
    const f = document.createElement('form'); document.body.append(f); const s = performance.now();
    for (let i = 0; i < n; i++) { const m = document.createElement('img'); m.name = 'n' + i % 7; f.append(m); what === 'named' ? f[m.name] : what === 'length' ? f.elements.length : m[what]; }
    return (performance.now() - s).toFixed(1) + ' ms';
  }, [n, what]));
  await page.close();
}
await close();
