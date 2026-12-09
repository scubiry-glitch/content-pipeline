import { defineConfig } from 'vitest/config';

// 默认（`npm test` / `npx vitest run`）：只跑不需要数据库的单元测试。
// 真库测试在 tests/integration，用 `npm run test:integration`，见 04-development/testing.md。
// ADR-007 G0.3
export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts'],
    exclude: ['tests/integration/**', 'tests/e2e/**', 'node_modules/**'],
  },
});
