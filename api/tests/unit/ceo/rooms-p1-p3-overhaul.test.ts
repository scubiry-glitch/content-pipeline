import { describe, expect, it, vi } from 'vitest';
import { computeResponsibilityClarity } from '../../../src/modules/ceo/rooms/tower/aggregator.js';
import {
  getDeficit,
  listCommitmentsByStatus,
} from '../../../src/modules/ceo/rooms/tower/service.js';
import { listConcerns } from '../../../src/modules/ceo/rooms/boardroom/service.js';
import { classifyConflicts } from '../../../src/modules/ceo/rooms/war-room/aggregator.js';
import { archiveSandboxRun } from '../../../src/modules/ceo/rooms/war-room/sandbox-service.js';
import { warRoomFormationPrompt } from '../../../src/modules/ceo/prompts/war-room-formation.js';
import { getRubricMatrix } from '../../../src/modules/ceo/rooms/situation/service.js';
import {
  buildBlindspotRadar,
  buildDeterministicHeadline,
  validateBlindspotOutput,
  type BlindspotFacts,
} from '../../../src/modules/ceo/rooms/situation/blindspot.js';
import type { CeoEngineDeps } from '../../../src/modules/ceo/types.js';

function mockDeps(queryImpl: (sql: string, params?: any[]) => Promise<{ rows: any[] }>): CeoEngineDeps {
  return { db: { query: vi.fn(queryImpl) } } as unknown as CeoEngineDeps;
}

describe('P1 Tower overhaul', () => {
  it('computeResponsibilityClarity requires real owner (non-placeholder) + due_at within 90d', async () => {
    const queries: string[] = [];
    const deps = mockDeps(async (sql) => {
      queries.push(sql);
      return { rows: [{ clear_n: 18, total: 50 }] };
    });

    const clarity = await computeResponsibilityClarity(deps, 'ws-1');
    expect(clarity).toBe(0.36);
    expect(queries[0]).toContain('due_at IS NOT NULL');
    expect(queries[0]).toContain('说话人|Speaker|未知|匿名|待定|挂名');
    expect(queries[0]).toContain('make_interval(days =>');
  });

  it('listCommitmentsByStatus applies 60d default window and reports historicalCount', async () => {
    const queries: string[] = [];
    const deps = mockDeps(async (sql) => {
      queries.push(sql);
      if (sql.includes('SELECT COUNT(*)::int AS n')) {
        return { rows: [{ n: 142 }] };
      }
      return {
        rows: [
          {
            id: 'c1',
            what: '推进贵阳旅居合作签约',
            owner_name: '赵一濛',
            due_at: '2026-12-15T00:00:00Z',
            state: 'on_track',
            days_overdue_raw: 0,
            source_meeting_id: 'm1',
          },
        ],
      };
    });

    const res = await listCommitmentsByStatus(deps, 'ws-1', {});
    expect(res.windowDays).toBe(60);
    expect(res.historicalCount).toBe(142);
    expect(res.items).toHaveLength(1);
    expect(queries[0]).toContain('make_interval(days =>');
  });

  it('getDeficit returns stale=true when latest week_start is older than 14 days', async () => {
    const deps = mockDeps(async () => ({
      rows: [
        {
          week_start: new Date('2026-04-27T00:00:00Z'),
          total_hours: 48,
          deep_focus_hours: 12,
          meeting_hours: 20,
          target_focus_hours: 18,
        },
      ],
    }));

    const out = await getDeficit(deps, { workspaceId: 'ws-1' });
    expect(out.stale).toBe(true);
    expect(out.weekStart).toBe('2026-04-27');
    expect(out.energyGauge.value).toBeGreaterThan(0);
  });
});

describe('P2a Boardroom overhaul', () => {
  it('listConcerns defaults to pending and returns status counts', async () => {
    const queries: string[] = [];
    const deps = mockDeps(async (sql) => {
      queries.push(sql);
      if (sql.includes('GROUP BY c.status')) {
        return {
          rows: [
            { status: 'pending', n: 5 },
            { status: 'answered', n: 3 },
            { status: 'superseded', n: 1 },
          ],
        };
      }
      return {
        rows: [
          { id: 'cn-1', director_id: 'd1', director_name: '张三', topic: '现金流', status: 'pending', raised_count: 2 },
        ],
      };
    });

    const res = await listConcerns(deps, 'ws-1', {});
    expect(res.items).toHaveLength(1);
    expect(res.counts).toEqual({ pending: 5, answered: 3, superseded: 1 });
    expect(queries[0]).toContain("c.status = 'pending'");
  });

  it('listConcerns includes resolved rows when includeResolved=true', async () => {
    const queries: string[] = [];
    const deps = mockDeps(async (sql) => {
      queries.push(sql);
      if (sql.includes('GROUP BY c.status')) return { rows: [] };
      return { rows: [] };
    });

    await listConcerns(deps, 'ws-1', { includeResolved: true });
    expect(queries[0]).not.toContain("c.status = 'pending'");
  });
});

describe('P2b War Room overhaul', () => {
  it('classifyConflicts splits mn_tensions into destructive (>=0.8) and constructive (<0.8)', async () => {
    const deps = mockDeps(async (sql) => {
      if (sql.includes('v_judgment_reuse')) return { rows: [{ build: 1, destructive: 0 }] };
      if (sql.includes('mn_tensions')) return { rows: [{ high_intensity: 16, constructive: 643 }] };
      if (sql.includes('mn_silence_signals')) return { rows: [{ n: 234 }] };
      return { rows: [] };
    });

    const kinds = await classifyConflicts(deps, 'ws-1');
    expect(kinds).toEqual({ build: 644, destructive: 16, silent: 234, total: 894 });
  });

  it('archiveSandboxRun marks sandbox archived and rejects missing workspace', async () => {
    const deps = mockDeps(async () => ({ rows: [{ id: 'sb-1' }] }));
    await expect(archiveSandboxRun(deps, null, 'sb-1')).rejects.toThrow(/workspace required/);
    const out = await archiveSandboxRun(deps, 'ws-1', 'sb-1');
    expect(out.archived).toBe(true);
  });

  it('warRoomFormationPrompt uses real CEO name and excludes speaker placeholders', () => {
    const prompt = warRoomFormationPrompt.userPrompt({
      scopeId: null,
      scopeName: null,
      meetings: [],
      judgments: [],
      commitments: [
        { text: '跟进签约', dueAt: null, status: 'on_track', ownerName: '说话人1' },
        { text: '产品方案', dueAt: null, status: 'on_track', ownerName: '张建宇' },
      ],
      directors: [],
      brief: null,
      strategicLines: [],
      stakeholders: [],
      conceptDrifts: [],
      counterfactuals: [],
      topicLineages: [],
      consensusTracks: [],
      l3: {} as any,
      runId: 'run-1',
      extra: { ceoName: '赵一濛' },
    });
    expect(prompt).toContain('CEO 姓名: 赵一濛');
    expect(prompt).toContain('- 张建宇');
    expect(prompt).not.toContain('- 说话人1');
    expect(warRoomFormationPrompt.systemPrompt({} as any)).not.toContain('陈汀');
  });
});

describe('P3 Situation overhaul', () => {
  it('getRubricMatrix maps null stakeholder_id to scope or 全局综合 with evidence and orders newest first', async () => {
    const deps = mockDeps(async () => ({
      rows: [
        {
          stakeholder_name: '全局综合',
          kind: '全局评估',
          dimension: '战略清晰',
          score: 0.78,
          evidence_text: '80 条 judgments 中超过 30 条围绕存量房运营',
          computed_at: '2026-12-07T13:00:00Z',
        },
        {
          stakeholder_name: '美租',
          kind: '项目/业务线',
          dimension: '战略清晰',
          score: 0.55,
          evidence_text: '近 90 天 7 场美租会议样本',
          computed_at: '2026-05-02T14:00:00Z',
        },
      ],
    }));

    const out = await getRubricMatrix(deps, 'ws-1');
    expect(out.rows).toHaveLength(2);
    expect(out.rows[0].stakeholderName).toBe('全局综合');
    expect(out.rows[0].evidence['战略清晰']).toContain('80 条 judgments');
    expect(out.rows[1].stakeholderName).toBe('美租');
  });

  it('validateBlindspotOutput catches inflated headline counts (e.g. 12+ vs actual 2) and buildDeterministicHeadline stays truthful', () => {
    const facts: BlindspotFacts = {
      windowWeeks: 12,
      asOfDate: '2026-12-08',
      kbCorpus: { uniqueExternalDocs: 869, totalExternalFacts: 5000, latestExternalDate: '2026-12-01' },
      kbTopics: [
        {
          topic: '存量房REITs政策',
          kind: 'kb_topic',
          docCount: 12,
          factCount: 40,
          latestDate: '2026-12-01',
          evidence: [{ assetId: 'a1', title: 'REITs 2026 研报', date: '2026-12-01' }],
        },
        {
          topic: '长租公寓资金监管',
          kind: 'kb_topic',
          docCount: 8,
          factCount: 25,
          latestDate: '2026-11-28',
          evidence: [{ assetId: 'a2', title: '长租监管新规', date: '2026-11-28' }],
        },
      ],
      meetings: [{ id: 'm1', title: '贵阳旅居推进会', date: '2026-12-05', scopes: ['贵阳旅居'] }],
      l5Topics: [],
      strategicLines: [{ name: '贵阳旅居', kind: 'main' }],
    };

    const assessments = new Map([
      ['存量房REITs政策', { status: 'blindspot' as const, relevance: 'high' as const, reason: '未上会讨论' }],
      ['长租公寓资金监管', { status: 'blindspot' as const, relevance: 'medium' as const, reason: '未上会讨论' }],
    ]);
    const radar = buildBlindspotRadar(facts, assessments);
    expect(radar.totals.totalBlindspots).toBe(2);

    const bad = validateBlindspotOutput(
      {
        headline: '869份外部材料、35个议题，97场会议却让金融科技等12+个议题零讨论',
        questions: [{ q: '为什么 12 份存量房REITs政策研报从未上过会？', finding: 'zero_meeting_blindspot' }],
      },
      radar,
    );
    expect(bad.length).toBeGreaterThan(0);
    expect(bad[0]).toContain('12+个议题零讨论');

    const good = validateBlindspotOutput(
      {
        headline: '869份研报对照1场会：2项相关盲区（存量房REITs政策等）未上会',
        questions: [{ q: '知识库有 12 份存量房REITs政策研报，为何近 12 周会议一次未提？', finding: 'zero_meeting_blindspot' }],
      },
      radar,
    );
    expect(good).toEqual([]);

    const fallback = buildDeterministicHeadline(radar);
    expect(fallback).toContain('2项相关盲区');
    expect(fallback).toContain('存量房REITs政策');
  });
});
