import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: true,
  workers: process.env.CI ? 4 : 2,
  // Generous, because compressing is slow on a busy computer.
  timeout: 90_000,
  retries: process.env.CI ? 1 : 0,
  // Edge comes with Windows. Elsewhere: BROWSER=chrome, or BROWSER=chromium after "npx playwright install chromium".
  use: { actionTimeout: 8_000, baseURL: 'http://localhost:4173', channel: process.env.BROWSER ?? 'msedge', viewport: { width: 1440, height: 900 } },
  webServer: { command: 'npm run preview', url: 'http://localhost:4173', reuseExistingServer: true },
});
