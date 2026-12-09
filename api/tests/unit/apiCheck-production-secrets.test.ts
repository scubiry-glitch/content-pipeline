import { describe, it, expect } from 'vitest';
import { findInsecureProductionSecrets } from '../../src/services/apiCheck.js';

const prod = { NODE_ENV: 'production' } as NodeJS.ProcessEnv;

describe('findInsecureProductionSecrets（ADR-007 G1.2）', () => {
  it('非生产环境不检查', () => {
    expect(findInsecureProductionSecrets({ NODE_ENV: 'development', ADMIN_API_KEY: 'dev-api-key-change-in-production' })).toEqual([]);
    expect(findInsecureProductionSecrets({})).toEqual([]);
  });

  it('生产环境：未配置、默认值、过短都被拒绝', () => {
    expect(findInsecureProductionSecrets(prod)).toEqual(['ADMIN_API_KEY 未配置', 'COOKIE_SECRET 未配置']);
    expect(findInsecureProductionSecrets({ ...prod, ADMIN_API_KEY: 'dev-api-key-change-in-production' })).toContain('ADMIN_API_KEY 仍是默认值');
    expect(findInsecureProductionSecrets({ ...prod, ADMIN_API_KEY: 'k'.repeat(40), COOKIE_SECRET: 'dev-cookie-secret-change-in-production' })).toEqual(['COOKIE_SECRET 仍是默认值']);
    expect(findInsecureProductionSecrets({ ...prod, ADMIN_API_KEY: 'k'.repeat(40), COOKIE_SECRET: 'short' })).toEqual(['COOKIE_SECRET 长度不足 32 字符']);
  });

  it('生产环境：显式配置且足够长则通过；COOKIE_SECRET 缺省回落到 ADMIN_API_KEY 也可', () => {
    expect(findInsecureProductionSecrets({ ...prod, ADMIN_API_KEY: 'k'.repeat(40), COOKIE_SECRET: 'c'.repeat(40) })).toEqual([]);
    expect(findInsecureProductionSecrets({ ...prod, ADMIN_API_KEY: 'k'.repeat(40) })).toEqual([]);
  });
});
