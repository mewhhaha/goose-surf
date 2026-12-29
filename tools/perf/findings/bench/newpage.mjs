export default async function ({ browser, phase }) {
  const c = await browser.newContext();
  for (let i = 0; i < 25; i++) {
    let p;
    await phase('new', async () => { p = await c.newPage(); });
    await phase('evaluate', () => p.evaluate(() => 1));
    await phase('content', () => p.setContent('<!doctype html><main>Hello</main>'));
    await phase('shut', () => p.close());
  }
}
