import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// ADR-007 G0.3：测试分层守卫。
// 1. 默认 `npm test` 只跑 tests/unit，不碰 tests/integration（真库）。
// 2. 集成测试只认 TEST_DATABASE_URL：setup 文件必须存在且在未设置时抛错；
//    任何测试文件不得自行读 DATABASE_URL / DB_* 决定是否跑（否则会误连开发库）。
// 不在本守卫里的例外（已存在、显式 skipIf）：见 04-development/testing.md。

const root = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const read = (p: string) => readFileSync(resolve(root, p), 'utf8');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = resolve(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.test\.ts$/.test(name)) out.push(full);
  }
  return out;
}

describe('测试分层（ADR-007 G0.3）', () => {
  it('默认 vitest 配置只包含 tests/unit，排除 integration 与 e2e', () => {
    const cfg = read('vitest.config.ts');
    expect(cfg).toMatch(/include:\s*\['tests\/unit\/\*\*\/\*\.test\.ts'\]/);
    expect(cfg).toMatch(/'tests\/integration\/\*\*'/);
    expect(cfg).toMatch(/'tests\/e2e\/\*\*'/);
  });

  it('集成测试 setup 在没有 TEST_DATABASE_URL 时抛错，且不回落到开发库', () => {
    expect(existsSync(resolve(root, 'tests/integration/setup.ts'))).toBe(true);
    const cfg = read('vitest.integration.config.ts');
    expect(cfg).toMatch(/setupFiles:\s*\['\.\/tests\/integration\/setup\.ts'\]/);
    const setup = read('tests/integration/setup.ts');
    expect(setup).toMatch(/process\.env\.TEST_DATABASE_URL\?\.trim\(\)/);
    expect(setup).toMatch(/throw new Error/);
    expect(setup).toMatch(/delete process\.env\[key\]/);
  });

  it('Scope 历史实验独立运行，默认单测和实验测试都不直连数据库', () => {
    const directory = 'experiments/scope/tests';
    const script = JSON.parse(read('package.json')).scripts['test:scope-experiments'];
    expect(script).toContain('--config experiments/scope/vitest.config.ts');
    expect(read('experiments/scope/vitest.config.ts')).toContain(directory + '/**/*.test.ts');
    const trials = walk(resolve(root, directory));
    expect(trials.length).toBeGreaterThan(0);
    const unit = walk(resolve(root, 'tests/unit'));
    expect(unit.length).toBeGreaterThan(100);
    const dbRe = /new (pg\.)?Pool\s*\(/;
    const offenders = [...unit, ...trials].filter((f) => dbRe.test(readFileSync(f, 'utf8')));
    expect(offenders, `这些单测直接连库，应迁到 tests/integration：\n${offenders.join('\n')}`).toEqual([]);
  });
});
