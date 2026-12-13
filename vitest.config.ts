import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'migrations/**/*.test.ts', 'dev/**/*.test.ts'],
    environment: 'node',
  },
});
