import { it, expect, vi } from 'vitest';
import { projectOutcome, shadowDay } from '../../../scripts/knowledge/meeting-shadow.js';

it('未绑定会议仅作建议，独立记录新旧规则的一致、分歧和人工排除', () => {
  expect(projectOutcome([], ['p'], [], [])).toBe('legacy-only');
  expect(projectOutcome([], ['p'], ['p'], [])).toBe('agree');
  expect(projectOutcome([], ['p'], ['q'], [])).toBe('conflict');
  expect(projectOutcome([], [], ['p'], ['p'])).toBe('excluded');
  expect(projectOutcome(['p'], [], ['q'], [])).toBe('manual-conflict');
  expect(projectOutcome([], [], [null], [])).toBe('new-project');
  expect(projectOutcome([], [], [], [])).toBe('no-evidence');
});
it('拒绝无效日期和非本工作区项目，异常回滚', async () => {
  const query = vi.fn().mockResolvedValue({ rows: [] });
  await expect(shadowDay({ query }, 'ws', 'p', '2026-02-31')).rejects.toThrow();
  expect(query).not.toHaveBeenCalled();
  await expect(shadowDay({ query }, 'ws', 'p', '2026-12-16')).rejects.toThrow();
  expect(query.mock.calls[0][0]).toContain('READ ONLY');
  expect(query.mock.calls.at(-1)?.[0]).toBe('ROLLBACK');
});

it('单独复现短语不作为强证据，共同主体不能跨越项目冲突', async () => {
  const { corroborated } = await import('../../../scripts/knowledge/meeting-shadow.js');
  expect(corroborated([], [], [], [])).toBe(false);
  expect(corroborated(['p'], ['p'], [], [])).toBe(true);
  expect(corroborated([], [], ['a'], ['a'])).toBe(true);
  expect(corroborated(['p'], ['q'], ['a'], ['a'])).toBe(false);
  expect(corroborated(['p', 'q'], ['q'], ['a'], ['a'])).toBe(false);
});
