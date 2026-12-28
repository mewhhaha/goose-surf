import { expect, test } from '@playwright/test';

for (const name of ['first', 'second']) {
  test(`uses the ${name} worker`, async ({ page }) => {
    await page.setContent('<input aria-label="Name"><output></output>');
    await page.getByLabel('Name').fill(name);
    await page.evaluate(() => { document.querySelector('output').textContent = document.querySelector('input').value; });
    await expect(page.locator('output')).toHaveText(name);
  });
}
