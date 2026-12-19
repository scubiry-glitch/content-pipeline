import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['experiments/scope/tests/**/*.test.ts'],
  },
});
