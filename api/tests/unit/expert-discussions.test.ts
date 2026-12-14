import { expect, it } from 'vitest';
import { listWorkspaceDiscussions, reviewWorkspaceDiscussion, toDiscussion } from '../../src/modules/expert-library/discussions.js';

const WS = '00000000-0000-4000-8000-000000000001';
const result = {
  topic: '报价还没到，要不要先批预算？',
  participantSummary: [
    { expertId: 'E1', expertName: '甲', position: '先定上限' },
    { expertId: 'E2', expertName: '乙', position: '等报价齐了再审' },
    { expertId: 'E3', position: '缺姓名的条目被丢弃' },
  ],
  consensus: ['签约等正式报价'],
  disagreements: ['正式报价到齐前要不要先批上限', '  '],
  finalVerdict: '先问财务能否保留额度。',
  rounds: [
    { round: 1, phase: 'independent', opinions: [{ expertId: 'E1', expertName: '甲', content: '独立观点不算质疑' }] },
    { round: 2, phase: 'cross_examination', opinions: [
      { expertId: 'E1', expertName: '甲', content: '运费没算进去，上限怎么成立？', targetExpertId: 'E2' },
      { expertId: 'E2', expertName: '乙', content: '' },
    ] },
  ],
};

it('研讨摘要保留立场、分歧和交叉质疑，丢弃空内容并标出质疑对象', () => {
  const d = toDiscussion({ id: 'd1', topic: '', output_sections: JSON.stringify(result),
    created_at: '2026-12-14T01:00:00Z', review: null });
  expect(d.topic).toBe(result.topic);
  expect(d.participants.map(p => p.expertName)).toEqual(['甲', '乙']);
  expect(d.disagreements).toEqual(['正式报价到齐前要不要先批上限']);
  expect(d.challenges).toEqual([{ from: '甲', to: '乙', content: '运费没算进去，上限怎么成立？' }]);
  expect(d.review).toBeNull();
  expect(toDiscussion({ id: 'd2', topic: '旧格式', output_sections: null, created_at: '2026-12-14T01:00:00Z' }))
    .toMatchObject({ topic: '旧格式', participants: [], challenges: [], finalVerdict: '' });
});

it('列表只按工作区读取未隐藏的辩论，条数限制在 1 至 50', async () => {
  const calls: Array<[string, unknown[]]> = [];
  const db = { query: async (sql: string, params: unknown[] = []) => {
    calls.push([sql, params]);
    return { rows: [
      { id: 'd1', topic: 't', output_sections: result, created_at: new Date(), review: '3', reviewed_at: '2026-12-14T01:00:00Z' },
      { id: 'd2', topic: 't', output_sections: result, created_at: new Date(), review: '4', reviewed_at: '2026-12-14T01:00:00Z' },
    ] };
  } };
  const items = await listWorkspaceDiscussions(db, WS, 500);
  expect(items.map(i => i.review)).toEqual([3, null]);
  expect(calls[0][0]).toContain("params->>'workspaceId' = $1");
  expect(calls[0][0]).toContain('is_hidden');
  expect(calls[0][1]).toEqual([WS, 50]);
});

it('回看只更新本工作区的记录，不属于本工作区时返回 null', async () => {
  const empty = { query: async () => ({ rows: [] }) };
  expect(await reviewWorkspaceDiscussion(empty, WS, 'other', 5)).toBeNull();
  let seen: unknown[] = [];
  const db = { query: async (sql: string, params: unknown[] = []) => {
    seen = params;
    expect(sql).toContain("params->>'workspaceId' = $3");
    expect(sql).not.toContain('user_rating');
    return { rows: [{ expert_id: 'E1', params: { expertIds: ['E1', 'E2'], workspaceId: WS, review: 1, reviewedAt: '2026-12-14T01:00:00Z' } }] };
  } };
  expect(await reviewWorkspaceDiscussion(db, WS, 'd1', 1)).toEqual({ expertIds: ['E1', 'E2'], reviewedAt: '2026-12-14T01:00:00.000Z' });
  expect(seen).toEqual([1, 'd1', WS]);
});
