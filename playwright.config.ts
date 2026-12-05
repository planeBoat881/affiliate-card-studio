import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './tests/e2e', workers: 1, timeout: 180000,
  outputDir: 'work/e2e-artifacts',
  reporter: [['list'], ['json', { outputFile: 'work/e2e-report.json' }]],
  expect: { timeout: 20000 },
});
