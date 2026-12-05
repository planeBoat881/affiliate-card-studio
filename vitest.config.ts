import { defineConfig } from 'vitest/config';
export default defineConfig({ cacheDir: '.cache/vitest', test: { include: ['tests/*.test.ts'], maxWorkers: 1, testTimeout: 30000, hookTimeout: 30000 } });
