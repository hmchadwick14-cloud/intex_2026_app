import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './tests/browser', workers: 1, timeout: 120000,
  use: { baseURL: 'http://localhost:8082', viewport: { width: 390, height: 844 }, channel: 'chrome', screenshot: 'only-on-failure', trace: 'retain-on-failure' },
  webServer: { command: 'node tests/browser-server.js', env: { NODE_ENV: 'test' }, url: 'http://localhost:8082/health', reuseExistingServer: false, timeout: 30000 }
});
