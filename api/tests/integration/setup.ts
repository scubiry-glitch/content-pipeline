// ADR-007 G0.3 · 集成测试唯一的数据源：TEST_DATABASE_URL
//
// 在任何测试文件被加载之前运行。测试里被测代码会读 DATABASE_URL / DB_* 建连接池，
// 这里把它们统一指向测试库；开发库变量一律清掉，避免误连、误写。
const testUrl = process.env.TEST_DATABASE_URL?.trim();
if (!testUrl) {
  throw new Error(
    '[integration] 未设置 TEST_DATABASE_URL。集成测试只认这个变量，不会回落到开发库。\n' +
      '  起一个一次性测试库：npm run test:db:up   （需要 Docker）\n' +
      '  然后：            TEST_DATABASE_URL=postgres://test:test@localhost:54329/postgres npm run test:integration',
  );
}

for (const key of Object.keys(process.env)) {
  if (/^(DB_|DATABASE_)/.test(key)) delete process.env[key];
}
process.env.DATABASE_URL = testUrl;

// 被 vitest 的 env 注入覆盖不了的 dotenv：若某处 `import 'dotenv/config'`，让它找不到文件
if (!process.env.DOTENV_CONFIG_PATH) process.env.DOTENV_CONFIG_PATH = './.env.integration-disabled';
