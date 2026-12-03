import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/src/**/*.test.ts', 'apps/*/test/**/*.test.ts'],
    fileParallelism: false,
    env: { NODE_ENV: 'test' },
  },
});
