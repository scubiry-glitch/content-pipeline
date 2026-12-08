/**
 * Balcony 自我承诺与反思闭环：
 * 1) 读规划台本人议程（ceo_planning_items），仅查实际存在的列（source_key 等，不查不存在的 id / updated_at）
 * 2) upsertReflection 支持 INSERT ... ON CONFLICT、先跳过、以及同步转入本周规划台议程
 */
import { describe, it, expect } from 'vitest';
import { getSelfPromises, upsertReflection } from '../../../src/modules/ceo/rooms/balcony/service.js';

const NOW = '2026-12-08T01:00:00.000Z'; // 悉尼 12-08 周二，本周一 = 12-07

function deps(rows: any[]) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  return {
    calls,
    d: {
      db: {
        query: async (sql: string, params: unknown[]) => {
          calls.push({ sql, params });
          return { rows };
        },
      },
    } as any,
  };
}

describe('getSelfPromises', () => {
  it('done=已兑现；本周未完成=进行中；往周未完成=未兑现，且不引用不存在的 id/updated_at 列', async () => {
    const { d, calls } = deps([
      { source_key: 'manual:1', title: '定贵阳旅居方案', state: 'done', week_start: '2026-11-30', owner: null, review_on: null },
      { source_key: 'manual:2', title: '约 LP 季度沟通', state: 'delegated', week_start: '2026-12-07', owner: '小贝', review_on: '2026-12-11' },
      { source_key: 'manual:3', title: '复盘推理层尽调', state: 'planned', week_start: '2026-11-30', owner: null, review_on: null },
    ]);
    const res = await getSelfPromises(d, { workspaceId: 'ws', nowIso: NOW });
    expect(calls[0].sql).toMatch(/ceo_planning_items/);
    expect(calls[0].sql).toMatch(/source_key/);
    expect(calls[0].sql).not.toMatch(/\bid::text\b/);
    expect(calls[0].sql).not.toMatch(/\bupdated_at\b/);
    expect(calls[0].sql).not.toMatch(/ceo_balcony_reflections/);
    expect(res.items.map((x) => [x.what, x.tick])).toEqual([
      ['定贵阳旅居方案', 'kept'],
      ['约 LP 季度沟通', 'partial'],
      ['复盘推理层尽调', 'broken'],
    ]);
    expect(res.items[1].evidence).toContain('小贝');
    expect(res.summary).toMatchObject({ kept_count: 1, partial_count: 1, broken_count: 1 });
    // 兑现率只算已到期的（往周）：1 / 2
    expect(res.summary.kept_rate).toBe(0.5);
  });

  it('无议程时为空', async () => {
    const res = await getSelfPromises(deps([]).d, { workspaceId: 'ws', nowIso: NOW });
    expect(res.items).toEqual([]);
    expect(res.summary.kept_rate).toBe(0);
  });
});

describe('upsertReflection', () => {
  it('支持直接 INSERT ON CONFLICT 保存反思并同步转入规划台本周议程', async () => {
    const { d, calls } = deps([{ id: 'ref-1' }]);
    const res = await upsertReflection(d, {
      workspaceId: '61307c1b-f493-45d2-803d-1250ad26c14c',
      prismId: 'self',
      question: '贵阳旅居为什么迟迟没定最终方案？',
      userAnswer: '本周四前和团队敲定一期边界',
      mood: 'focused',
      promoteToAgenda: true,
      commitmentTitle: '周四前敲定贵阳旅居一期边界',
    });
    expect(res.ok).toBe(true);
    expect(res.id).toBe('ref-1');
    expect(res.promotedSourceKey).toMatch(/^manual:/);
    expect(calls[0].sql).toMatch(/INSERT INTO ceo_balcony_reflections/);
    expect(calls[0].sql).toMatch(/ON CONFLICT/);
    expect(calls[1].sql).toMatch(/INSERT INTO ceo_planning_items/);
  });

  it('支持先跳过本周反思且不创建规划项', async () => {
    const { d, calls } = deps([{ id: 'ref-skip' }]);
    const res = await upsertReflection(d, {
      workspaceId: '61307c1b-f493-45d2-803d-1250ad26c14c',
      skipped: true,
      promoteToAgenda: true,
    });
    expect(res).toMatchObject({ ok: true, id: 'ref-skip', skipped: true, promotedSourceKey: null });
    expect(calls).toHaveLength(1);
  });
});
