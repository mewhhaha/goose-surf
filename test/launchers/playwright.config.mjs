export default {
  testDir: '.',
  testMatch: '*.playwright.mjs',
  fullyParallel: true,
  workers: 2,
  use: { launchOptions: { executablePath: process.env.KS_HOST } },
};
