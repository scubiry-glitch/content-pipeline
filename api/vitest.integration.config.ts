import { defineConfig } from 'vitest/config';

// 真库集成测试专用配置（ADR-007 G0.3）。
// - 只认 TEST_DATABASE_URL；未设置时 setup 直接抛错，不回落到开发库的 DATABASE_URL / DB_*。
// - 屏蔽 api/.env（dotenv），避免开发库配置渗入测试进程。
export default defineConfig({
  test: {
    include: ['tests/integration/**/*.test.ts'],
    setupFiles: ['./tests/integration/setup.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    env: {
      DOTENV_CONFIG_PATH: './.env.integration-disabled',
    },
  },
});
