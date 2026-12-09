/** ADR-007 G4.1：关键配置启动校验 */
import { describe, it, expect } from 'vitest';
import { MissingConfigError, checkStartupConfig, logStartupConfig } from '../../../src/config/startupCheck.js';

describe('checkStartupConfig', () => {
  it('没有任何数据库配置 → 拒绝启动', () => {
    expect(() => checkStartupConfig({})).toThrow(MissingConfigError);
  });
  it('DATABASE_URL 或 DB_HOST 任一即可；LLM key 缺失不拦', () => {
    expect(checkStartupConfig({ DB_HOST: '127.0.0.1' })).toEqual({ db: 'host', llmKeys: [] });
    expect(checkStartupConfig({ DATABASE_URL: 'postgres://x', KIMI_API_KEY: 'k' })).toEqual({ db: 'url', llmKeys: ['KIMI_API_KEY'] });
  });
  it('摘要只列变量名，不打值', () => {
    const lines: string[] = [];
    logStartupConfig(checkStartupConfig({ DB_HOST: 'h', OPENAI_API_KEY: 'sk-secret' }), { log: (m: string) => lines.push(m) });
    expect(lines[0]).toContain('OPENAI_API_KEY');
    expect(lines[0]).not.toContain('sk-secret');
  });
});
