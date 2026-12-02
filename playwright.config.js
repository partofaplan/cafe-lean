const os = require('os');
const path = require('path');
const { defineConfig, devices } = require('@playwright/test');

const PORT = Number(process.env.E2E_PORT || 3210);

module.exports = defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'node server.js',
    url: `http://127.0.0.1:${PORT}/healthz`,
    reuseExistingServer: false,
    env: {
      PORT: String(PORT),
      DATA_DIR: path.join(os.tmpdir(), `cafe-lean-e2e-${process.pid}`),
      // Every test creates a meeting from the same address; production limits would throttle the suite.
      // Lets tests run real (two second) timers instead of waiting out the one minute minimum
      MIN_PHASE_SECONDS: '2',
      // Most flows here are about counting votes, so meetings show totals; hidden totals (the
      // product default) have their own tests, which switch them on
      HIDE_VOTES: 'false',
      RATE_CREATE: '10000',
      RATE_IDENTITIES: '10000',
      RATE_LOOKUPS: '10000',
    },
  },
});
