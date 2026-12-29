// Is window.find there, and does it find?
export default async ({ page, phase }) => {
  await page.setContent('<!doctype html><p>one needle two');
  await phase('find', () => page.evaluate(() => typeof find === 'function' && find('needle') && getSelection().toString()));
};
