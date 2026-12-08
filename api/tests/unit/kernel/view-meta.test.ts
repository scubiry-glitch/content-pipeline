/**
 * ADR-006 P1.4 · ViewMeta 降级契约 + App 1 readL3View 单测
 */
import { describe, it, expect, vi } from 'vitest';
import { buildViewMeta } from '../../../src/kernel/contracts/index.js';
import { readL3View } from '../../../src/modules/meeting-notes/index.js';

const WS = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const SCOPE = 'e4e4e4e4-e4e4-e4e4-e4e4-e4e4e4e4e4e4';

describe('kernel/contracts · buildViewMeta', () => {
  it('空结果返回 display_state=empty、freshness=null、source=unknown', () => {
    expect(buildViewMeta([])).toEqual({
      source: 'unknown',
      freshness: null,
      display_state: 'empty',
      proposed_relation_count: 0,
    });
  });

  it('全部为 staged 且引文命中率达标时返回 ok，并累加 proposed_relation_count 与最新 freshness', () => {
    const meta = buildViewMeta(
      [
        { source: 'staged', updated_at: '2026-12-06T10:00:00Z', display_state: 'ok', proposed_relation_count: 2 },
        { source: 'staged', updated_at: '2026-12-07T08:30:00Z', display_state: 'ok', proposed_relation_count: 1 },
      ],
      { quoteHitRate: 0.89 },
    );
    expect(meta).toEqual({
      source: 'staged',
      freshness: '2026-12-07T08:30:00.000Z',
      display_state: 'ok',
      quote_hit_rate: 0.89,
      proposed_relation_count: 3,
    });
  });

  it('legacy 来源或引文命中率低于阈值时自动降级为 degraded', () => {
    const legacyMeta = buildViewMeta([
      { source: 'claude_cli', updated_at: '2026-12-07T01:00:00Z', display_state: 'degraded' },
    ]);
    expect(legacyMeta.source).toBe('legacy');
    expect(legacyMeta.display_state).toBe('degraded');

    const lowQuoteMeta = buildViewMeta(
      [{ source: 'staged', updated_at: '2026-12-07T01:00:00Z', display_state: 'ok' }],
      { quoteHitRate: 0.55 },
    );
    expect(lowQuoteMeta.source).toBe('staged');
    expect(lowQuoteMeta.display_state).toBe('degraded');
    expect(lowQuoteMeta.quote_hit_rate).toBe(0.55);
  });

  it('混合 staged + legacy 来源标记 source=mixed', () => {
    const meta = buildViewMeta([
      { source: 'staged', display_state: 'ok' },
      { source: 'claude_cli', display_state: 'degraded' },
    ]);
    expect(meta.source).toBe('mixed');
    expect(meta.display_state).toBe('degraded');
  });
});

describe('meeting-notes · readL3View', () => {
  it('按 workspace_id 和 scope_ids 过滤并返回 { items, meta }', async () => {
    const query = vi.fn(async () => ({
      rows: [
        {
          id: 'd1',
          title: '华东三城试点',
          source: 'staged',
          updated_at: '2026-12-07T09:00:00Z',
          display_state: 'ok',
          proposed_relation_count: 2,
        },
      ],
    }));

    const out = await readL3View({ query }, 'v_decision_lineage', {
      workspaceId: WS,
      scopeId: SCOPE,
      limit: 50,
    });

    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toMatch(/FROM v_decision_lineage/);
    expect(sql).toMatch(/workspace_id = \$1::uuid/);
    expect(sql).toMatch(/scope_ids && \$2::uuid\[\]/);
    expect(params).toEqual([WS, [SCOPE], 50]);
    expect(out.items).toHaveLength(1);
    expect(out.meta).toEqual({
      source: 'staged',
      freshness: '2026-12-07T09:00:00.000Z',
      display_state: 'ok',
      proposed_relation_count: 2,
    });
  });

  it('查询成功且没有记录时显示 empty', async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    const out = await readL3View({ query }, 'v_risk_heat', { workspaceId: WS });
    expect(out.items).toEqual([]);
    expect(out.meta.display_state).toBe('empty');
  });

  it('查询失败时返回空列表并标记 degraded', async () => {
    const query = vi.fn(async () => {
      throw new Error('relation does not exist');
    });
    const out = await readL3View({ query }, 'v_risk_heat', { workspaceId: WS });
    expect(out.items).toEqual([]);
    expect(out.meta.display_state).toBe('degraded');
  });
});
