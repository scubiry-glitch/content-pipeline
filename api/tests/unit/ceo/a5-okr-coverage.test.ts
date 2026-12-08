// api/tests/unit/ceo/a5-okr-coverage.test.ts
// A5.1 单元测试：OKR 覆盖度计算、幂等配置导入（两遍不变）、CEO 经 App 2 公开接口只读消费
import { describe, expect, it } from 'vitest';
import {
  computeOkrCoverage,
  expandDashboardOkrRows,
  importOkrConfig,
  setOkrPreferredLine,
  type OkrKrConfig,
  type OkrStorylineSnapshot,
} from '../../../src/modules/content-library/index.js';
import { getCeoOkrCoverage, saveCeoOkrConfig } from '../../../src/modules/ceo/index.js';

function createMockOkrDb(existingConcepts: Array<{ id: string; canonical_name: string; alias?: string }> = []) {
  const rows = new Map<string, { workspace_id: string; kind: string; external_id: string; data: any; entry_id: string | null }>();

  return {
    rows,
    async query(sql: string, params: unknown[] = []) {
      const q = sql.trim();

      // Lookup kernel_registry_entries / aliases by workspace
      if (/FROM kernel_registry_entries/i.test(q)) {
        return {
          rows: existingConcepts.map((c) => ({
            id: c.id,
            canonical_name: c.canonical_name,
            alias: c.alias ?? null,
          })),
        };
      }

      // Select existing OKR configs
      if (/^SELECT[\s\S]*FROM content_dashboard_config/i.test(q)) {
        const ws = String(params[0]);
        const list = [...rows.values()]
          .filter((r) => r.workspace_id === ws && r.kind === 'okr')
          .map((r) => ({ external_id: r.external_id, data: r.data, entry_id: r.entry_id }));
        return { rows: list };
      }

      // Upsert OKR config
      if (/^INSERT INTO content_dashboard_config/i.test(q)) {
        const [ws, externalId, dataJson, entryId] = params;
        const key = `${ws}:okr:${externalId}`;
        const parsed = typeof dataJson === 'string' ? JSON.parse(dataJson) : dataJson;
        rows.set(key, {
          workspace_id: String(ws),
          kind: 'okr',
          external_id: String(externalId),
          data: parsed,
          entry_id: entryId ? String(entryId) : null,
        });
        return { rows: [{ external_id: externalId, data: parsed, entry_id: entryId ?? null }] };
      }

      // Update preferredLineKey
      if (/^UPDATE content_dashboard_config/i.test(q)) {
        const [ws, externalId, preferredLineKey] = params;
        const key = `${ws}:okr:${externalId}`;
        const rec = rows.get(key);
        if (!rec) return { rows: [] };
        rec.data = { ...rec.data, preferredLineKey: preferredLineKey ?? null };
        return { rows: [{ external_id: rec.external_id, data: rec.data, entry_id: rec.entry_id }] };
      }

      return { rows: [] };
    },
  };
}

describe('A5.1 OKR coverage & idempotent concept-anchored config', () => {
  const storylines: OkrStorylineSnapshot[] = [
    {
      key: 'line-ai-search',
      label: 'AI 检索准确率提升',
      topicId: 'concept-search',
      subjectIds: ['subj-ai'],
      groupIds: ['grp-tech'],
      memberCount: 5,
      signalScore5: 4.2,
      signalTier: 'high',
      contentQualified: true,
      status: 'active',
      flags: [],
    },
    {
      key: 'line-channel-pilot',
      label: '华东渠道试点',
      topicId: 'concept-channel',
      subjectIds: ['subj-sales'],
      groupIds: [],
      memberCount: 2,
      signalScore5: 2.6,
      signalTier: 'medium',
      contentQualified: false,
      status: 'sprout',
      flags: ['single_point'],
    },
  ];

  const krs: OkrKrConfig[] = [
    {
      id: 'O1-KR1',
      objectiveId: 'O1',
      objectiveTitle: '打造核心知识引擎',
      title: '核心检索召回率达到 90%',
      anchorConceptIds: ['concept-search'],
      minEvidenceCount: 3,
    },
    {
      id: 'O1-KR2',
      objectiveId: 'O1',
      objectiveTitle: '打造核心知识引擎',
      title: '完成华东大区渠道验证',
      anchorConceptIds: ['concept-channel'],
      minEvidenceCount: 3,
    },
    {
      id: 'O2-KR1',
      objectiveId: 'O2',
      objectiveTitle: '构建商业化闭环',
      title: '签约 5 家头部金融机构',
      anchorConceptIds: ['concept-finance-unmatched'],
      minEvidenceCount: 3,
    },
  ];

  it('classifies KRs into covered / weak / uncovered and collects needsEvidenceKrs', () => {
    const result = computeOkrCoverage(krs, storylines, new Map([
      ['concept-search', 'AI 检索'],
      ['concept-channel', '华东渠道'],
      ['concept-finance-unmatched', '金融大客'],
    ]));

    expect(result.summary.totalObjectives).toBe(2);
    expect(result.summary.totalKrs).toBe(3);
    expect(result.summary.coveredKrs).toBe(1);
    expect(result.summary.weakKrs).toBe(1);
    expect(result.summary.uncoveredKrs).toBe(1);
    expect(result.summary.coveragePct).toBe(33);
    expect(result.summary.needsEvidenceCount).toBe(2);

    // Uncovered comes before weak in needsEvidenceKrs
    expect(result.needsEvidenceKrs.map((k) => [k.id, k.coverageStatus])).toEqual([
      ['O2-KR1', 'uncovered'],
      ['O1-KR2', 'weak'],
    ]);

    const o1 = result.objectives.find((o) => o.objectiveId === 'O1')!;
    expect(o1.coveredKrs).toBe(1);
    expect(o1.weakKrs).toBe(1);
    expect(o1.krs[0].matchedLines[0].key).toBe('line-ai-search');
    expect(o1.krs[0].anchorConcepts[0]).toEqual({ id: 'concept-search', name: 'AI 检索' });
  });

  it('storylines without a topic (topicId null) still match KRs via subject / group anchors', () => {
    const untopiced: OkrStorylineSnapshot[] = [
      { ...storylines[0], key: 'line-no-topic', topicId: null, subjectIds: ['subj-finance'], groupIds: [] },
    ];
    const result = computeOkrCoverage(
      [{ ...krs[2], anchorConceptIds: ['subj-finance'], minEvidenceCount: 1 }],
      untopiced,
    );
    expect(result.objectives[0].krs[0].matchedLines.map((l) => l.key)).toEqual(['line-no-topic']);
    expect(computeOkrCoverage([{ ...krs[2], anchorConceptIds: ['other'] }], untopiced).summary.uncoveredKrs).toBe(1);
  });

  it('honors preferredLineKey manual override when matching KR to storyline', () => {
    const withPref: OkrKrConfig[] = [
      {
        id: 'O2-KR1',
        objectiveId: 'O2',
        objectiveTitle: '构建商业化闭环',
        title: '签约 5 家头部金融机构',
        anchorConceptIds: ['concept-finance-unmatched'],
        preferredLineKey: 'line-ai-search',
      },
    ];
    const result = computeOkrCoverage(withPref, storylines);
    expect(result.summary.coveredKrs).toBe(1);
    expect(result.objectives[0].krs[0].matchedLines[0].matchReason).toBe('preferred');
  });

  it('imports OKR config idempotently (running twice produces zero diff and preserves preferredLineKey)', async () => {
    const db = createMockOkrDb([
      { id: '11111111-1111-4111-8111-111111111111', canonical_name: 'AI 检索', alias: '智能检索' },
    ]);
    const ws = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const payload: OkrKrConfig[] = [
      {
        id: 'O1-KR1',
        objectiveId: 'O1',
        objectiveTitle: '核心引擎',
        title: '提升智能检索召回率',
        anchorConceptIds: [],
        anchorConceptNames: ['智能检索'],
      },
    ];

    const first = await importOkrConfig(db as any, ws, payload);
    expect(first.inserted).toBe(1);
    expect(first.updated).toBe(0);
    expect(first.unchanged).toBe(0);
    expect(db.rows.size).toBe(1);
    // Alias resolved to canonical kernel_registry_entries UUID
    const stored = [...db.rows.values()][0];
    expect(stored.entry_id).toBe('11111111-1111-4111-8111-111111111111');
    expect(stored.data.anchorConceptIds).toContain('11111111-1111-4111-8111-111111111111');

    // Manually set a preferred storyline
    const prefRes = await setOkrPreferredLine(db as any, ws, 'O1-KR1', 'line-ai-search');
    expect(prefRes?.preferredLineKey).toBe('line-ai-search');

    // Re-importing exact same config is idempotent and preserves preferredLineKey
    const second = await importOkrConfig(db as any, ws, payload);
    expect(second.inserted).toBe(0);
    expect(second.updated).toBe(0);
    expect(second.unchanged).toBe(1);
    expect(db.rows.size).toBe(1);
    expect([...db.rows.values()][0].data.preferredLineKey).toBe('line-ai-search');
  });

  it('CEO planning facade reads OKR coverage safely with null workspace and delegates to App 2 bridge', async () => {
    const empty = await getCeoOkrCoverage({} as any, null);
    expect(empty.summary.totalKrs).toBe(0);
    expect(empty.meta.display_state).toBe('empty');

    let calledWs: string | null = null;
    const fakeResult = {
      ...computeOkrCoverage(krs, storylines),
      availableLines: [{ key: 'line-ai-search', label: 'AI 检索准确率提升' }],
      meta: { source: 'derived' as const, freshness: null, display_state: 'ready' as const, proposed_relation_count: 0 },
    };
    const res = await getCeoOkrCoverage({} as any, 'ws-1', {}, async (_db, ws) => {
      calledWs = ws;
      return fakeResult;
    });
    expect(calledWs).toBe('ws-1');
    expect(res.summary.coveredKrs).toBe(1);

    let savedCount = 0;
    const importRes = await saveCeoOkrConfig({} as any, 'ws-1', krs, async (_db, _ws, items) => {
      savedCount = items.length;
      return { total: items.length, inserted: items.length, updated: 0, unchanged: 0, anchoredCount: items.length };
    });
    expect(savedCount).toBe(3);
    expect(importRes.inserted).toBe(3);
  });

  it('expands real 115 nested Objective rows and resolves routeIds to kernel concept UUIDs', () => {
    const expanded = expandDashboardOkrRows(
      [
        {
          external_id: 'BK-O1',
          entry_id: null,
          data: {
            id: 'BK-O1',
            title: '房+人项目',
            groupTitle: '贝壳',
            krs: [
              { id: 'BK-O1-KR1', title: '南京保租房项目', routeIds: ['gg-o1-kr1-nanjing'] },
              { id: 'BK-O1-KR2', title: '沈阳东博项目', routeIds: ['gg-o1-kr2-shenyang'] },
            ],
          },
        },
      ],
      new Map([['gg-o1-kr1-nanjing', 'aacfac18-c215-4a87-a6ab-ee3741c0a06d']]),
    );
    expect(expanded).toHaveLength(2);
    expect(expanded[0].objectiveTitle).toBe('[贝壳] 房+人项目');
    expect(expanded[0].anchorConceptIds).toEqual(['aacfac18-c215-4a87-a6ab-ee3741c0a06d']);
    expect(expanded[1].anchorConceptIds).toEqual([]);
  });
});
