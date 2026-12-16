import { it, expect, vi } from 'vitest';
import { readProjectFacts, factDecision } from '../../../src/modules/meeting-notes/scope/projectFacts.js';

it('复用可见事实，去除重复内容，跨会边必须双方可见且属于本场', async () => {
  const query = vi.fn(async (sql: string) => {
    expect(sql).toContain('workspace_id=$1');
    if (sql.includes('mn_relations')) {
      expect(sql).toContain("status='active'");
      return {
        rows: ['b', 'hidden', 'b'].map((dst_id) => ({
          id: 'a',
          src_type: 'mn.meeting',
          src_id: 'a',
          dst_type: 'mn.decision',
          dst_id,
        })),
      };
    }
    expect(sql).toContain('retracted_at IS NULL');
    expect(sql).toContain("confidentiality IN ('public','internal')");
    return {
      rows: [
        { id: 'a', kind: 'mn.commitment', node: 'x', body: '协调交付', source: 'staged' },
        { id: 'a', kind: 'mn.commitment', node: 'y', body: '协调交付', source: 'staged' },
        { id: 'b', kind: 'mn.decision', node: 'b', body: '完成签约', source: 'manual_import' },
      ],
    };
  });
  const result = await readProjectFacts({ query }, 'w', ['a', 'b']);
  expect(result.get('a')?.texts).toEqual(['协调交付']);
  expect([...result.get('a')!.links]).toEqual(['b']);
  expect(result.get('b')?.texts).toEqual(['完成签约']);
  expect((await readProjectFacts({ query }, 'w', [])).size).toBe(0);
});
it('两场独立历史关系仅能支持同向候选，冲突降级，单边不能自动升级', () => {
  const guess = {
    action: 'review' as const,
    scopeId: 's',
    sources: ['a'],
    score: 0.35,
    margin: 0.1,
    parts: 4,
    votes: 3,
    meaning: 0.2,
    nearest: 0.3,
  };
  expect(factDecision(guess, ['s']).action).toBe('review');
  expect(factDecision(guess, ['s', 's']).action).toBe('bind');
  expect(factDecision({ ...guess, action: 'bind' }, ['s', 'other']).action).toBe('review');
  expect(factDecision({ ...guess, action: 'bind' }, ['other']).action).toBe('review');
});
