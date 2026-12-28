import { expect, test, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { greeting } from './greeting.mjs';

vi.mock('./greeting.mjs', () => ({ greeting: () => 'Honk' }));

test('types, clicks and mocks a module', async () => {
  document.body.innerHTML = '<label>Name <input></label><button>Greet</button>';
  document.querySelector('button').onclick = event => {
    event.target.textContent = `${greeting()}, ${document.querySelector('input').value}`;
  };
  await userEvent.type(page.getByLabelText('Name'), 'goose');
  await page.getByRole('button').click();
  await expect.element(page.getByRole('button')).toHaveTextContent('Honk, goose');
});

test('resizes and captures the page', async () => {
  await page.viewport(500, 400);
  expect(innerWidth).toBe(500);
  const shot = await page.screenshot({ base64: true, save: false });
  expect(atob(shot.base64 ?? shot).slice(1, 4)).toBe('PNG');
});

test('captures a page taller than the viewport', async () => {
  await page.viewport(1200, 800);
  // Noise keeps the PNG large. It returns to the page in one WebSocket message.
  document.body.innerHTML = '<canvas width="400" height="600"></canvas><div style="height:3000px"></div>';
  const context = document.querySelector('canvas').getContext('2d');
  const noise = context.createImageData(400, 600);
  for (let i = 0; i < noise.data.length; i++) noise.data[i] = i % 4 === 3 ? 255 : Math.random() * 256;
  context.putImageData(noise, 0, 0);
  const shot = await page.screenshot({ base64: true, save: false });
  expect((shot.base64 ?? shot).length).toBeGreaterThan(128 * 1024);
});
