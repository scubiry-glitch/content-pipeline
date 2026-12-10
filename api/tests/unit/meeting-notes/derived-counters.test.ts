/**
 * ADR-005 G0.2 · 计数器派生化，重跑幂等
 *
 * times_raised / mention_count / reuse_count = 提起过它的「不同会议数」。
 * 会议 ID 集合记在 metadata（judgments 用 linked_meeting_ids），计数由集合大小得出；
 * 同一场会议重跑，计数不变。consensus_track 重跑先删本会议旧行再插入。
 */
import { describe, it, expect, vi } from 'vitest';
import { addMeetingToSet } from '../../../src/modules/meeting-notes/axes/_counters.js';
import { computeOpenQuestions } from '../../../src/modules/meeting-notes/axes/projects/openQuestionsComputer.js';
import { computeRiskHeat } from '../../../src/modules/meeting-notes/axes/projects/riskHeatComputer.js';
import { computeReusableJudgments } from '../../../src/modules/meeting-notes/axes/knowledge/reusableJudgmentsComputer.js';
import { computeConsensusTrack } from '../../../src/modules/meeting-notes/axes/knowledge/consensusTrackComputer.js';
import { persistClaudeAxes } from '../../../src/modules/meeting-notes/runs/persistClaudeAxes.js';

const M1 = '11111111-1111-1111-1111-111111111111';
const M2 = '22222222-2222-2222-2222-222222222222';

describe('addMeetingToSet（纯函数）', () => {
  it('同一会议加入多次，计数不变', () => {
    let meta: any = {};
    let r = addMeetingToSet(meta, 'raised_meeting_ids', M1);
    expect(r.count).toBe(1);
    meta = r.metadata;
    r = addMeetingToSet(meta, 'raised_meeting_ids', M1);
    expect(r.count).toBe(1);
    r = addMeetingToSet(r.metadata, 'raised_meeting_ids', M2);
    expect(r.count).toBe(2);
    expect(r.metadata.raised_meeting_ids).toEqual([M1, M2]);
  });

  it('历史行（无集合）冻结旧计数作为下限，之后重跑不再增长', () => {
    const r1 = addMeetingToSet({ x: 1 }, 'raised_meeting_ids', M1, { legacyCount: 3, seed: [M2] });
    expect(r1.count).toBe(3);
    expect(r1.metadata.raised_meeting_ids_legacy_count).toBe(3);
    expect(r1.metadata.x).toBe(1);
    const r2 = addMeetingToSet(r1.metadata, 'raised_meeting_ids', M1, { legacyCount: 99 });
    expect(r2.count).toBe(3); // 已有集合时忽略传入的 legacyCount
  });

  it('不修改入参', () => {
    const meta = { raised_meeting_ids: [M1] };
    addMeetingToSet(meta, 'raised_meeting_ids', M2);
    expect(meta.raised_meeting_ids).toEqual([M1]);
  });
});

/** 单表内存假库：只模拟各 computer 用到的 SELECT / UPDATE / INSERT / DELETE */
function makeFakeDeps(table: string, llmItems: unknown[]) {
  const rows: any[] = [];
  let nextId = 1;
  const query = vi.fn(async (sql: string, params: any[] = []) => {
    if (/FROM assets/i.test(sql) && !/INSERT/i.test(sql) && !sql.includes(table)) {
      return { rows: [{ id: M1, title: 't', content: '正文', metadata: {} }] };
    }
    if (new RegExp(`^\\s*SELECT[\\s\\S]*FROM ${table}`, 'i').test(sql)) {
      return { rows: rows.slice(0, 1) };
    }
    if (new RegExp(`^\\s*UPDATE ${table}`, 'i').test(sql)) {
      const row = rows.find((r) => r.id === params[0]);
      if (table === 'mn_open_questions') Object.assign(row, { times_raised: params[1], last_raised_meeting_id: params[2], status: params[3], metadata: JSON.parse(params[4]) });
      if (table === 'mn_risks') Object.assign(row, { mention_count: params[1], heat_score: params[5], metadata: JSON.parse(params[6]) });
      if (table === 'mn_judgments') Object.assign(row, { reuse_count: params[1], linked_meeting_ids: params[2] });
      return { rows: [], rowCount: 1 };
    }
    if (new RegExp(`^\\s*INSERT INTO ${table}`, 'i').test(sql)) {
      const id = `row-${nextId++}`;
      if (table === 'mn_open_questions') rows.push({ id, text: params[1], times_raised: 1, metadata: JSON.parse(params[6]) });
      if (table === 'mn_risks') rows.push({ id, text: params[1], mention_count: 1, heat_score: params[3], metadata: JSON.parse(params[6]) });
      if (table === 'mn_judgments') rows.push({ id, text: params[0], reuse_count: 1, linked_meeting_ids: [params[1]] });
      return { rows: [{ id }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
  const deps: any = {
    db: { query },
    llm: { complete: vi.fn(), completeWithSystem: vi.fn().mockResolvedValue(JSON.stringify(llmItems)) },
    embedding: { embed: vi.fn(), embedBatch: vi.fn() },
    expertApplication: { resolveForMeetingKind: vi.fn(() => null), shouldSkipExpertAnalysis: vi.fn(() => false) },
  };
  return { deps, rows, query };
}

describe('computer 路径：同一场会议落库 3 次计数不变', () => {
  it('open_questions.times_raised', async () => {
    const { deps, rows } = makeFakeDeps('mn_open_questions', [{ text: '要不要扩张华东', category: 'strategic' }]);
    for (let i = 0; i < 3; i++) await computeOpenQuestions(deps, { meetingId: M1 });
    expect(rows).toHaveLength(1);
    expect(rows[0].times_raised).toBe(1);
    expect(rows[0].metadata.raised_meeting_ids).toEqual([M1]);
  });

  it('open_questions：全库重算跳过已抽过的会议，不把换了措辞的同一问题再插一遍', async () => {
    const { deps, rows } = makeFakeDeps('mn_open_questions', [{ text: '要不要扩张华东', category: 'strategic' }]);
    await computeOpenQuestions(deps, { meetingId: M1 });
    deps.llm.completeWithSystem.mockResolvedValue(JSON.stringify([{ text: '是否应向华东扩张？', category: 'strategic' }]));
    deps.llm.completeWithSystem.mockClear();
    const r = await computeOpenQuestions(deps, { meetingId: M1, scopeKind: 'library' });
    expect(r.skipped).toBe(1);
    expect(deps.llm.completeWithSystem).not.toHaveBeenCalled();
    expect(rows).toHaveLength(1);
  });

  it('open_questions：全库重算遇到没抽过的会议照常抽取', async () => {
    const { deps, rows } = makeFakeDeps('mn_open_questions', [{ text: '要不要扩张华东', category: 'strategic' }]);
    const r = await computeOpenQuestions(deps, { meetingId: M1, scopeKind: 'library' });
    expect(r.created).toBe(1);
    expect(rows).toHaveLength(1);
  });

  it('risks.mention_count（heat 随之不漂移）', async () => {
    const { deps, rows } = makeFakeDeps('mn_risks', [{ text: '供应商集中', severity: 'high' }]);
    await computeRiskHeat(deps, { meetingId: M1 });
    const heat1 = rows[0].heat_score;
    for (let i = 0; i < 2; i++) await computeRiskHeat(deps, { meetingId: M1 });
    expect(rows).toHaveLength(1);
    expect(rows[0].mention_count).toBe(1);
    expect(rows[0].metadata.mentioned_meeting_ids).toEqual([M1]);
    if (heat1 !== undefined) expect(rows[0].heat_score).toBe(heat1);
  });

  it('judgments.reuse_count = linked_meeting_ids 去重后的数量', async () => {
    const { deps, rows } = makeFakeDeps('mn_judgments', [{ text: '先验证单店模型再扩张', domain: '战略' }]);
    for (let i = 0; i < 3; i++) await computeReusableJudgments(deps, { meetingId: M1 });
    expect(rows).toHaveLength(1);
    expect(rows[0].reuse_count).toBe(1);
    expect(rows[0].linked_meeting_ids).toEqual([M1]);
  });
});

describe('consensus_track：重跑先删本会议旧行', () => {
  it('3 次运行后行数与第 1 次相同', async () => {
    const tracks: any[] = [];
    const query = vi.fn(async (sql: string, params: any[] = []) => {
      if (/FROM mn_open_questions/i.test(sql)) return { rows: [{ topic: '议题A' }, { topic: '议题B' }] };
      if (/FROM mn_silence_signals/i.test(sql)) return { rows: [{ spoke: 2, silent: 1 }] };
      if (/^\s*DELETE FROM mn_consensus_tracks/i.test(sql)) {
        for (let i = tracks.length - 1; i >= 0; i--) if (tracks[i].meeting_id === params[0]) tracks.splice(i, 1);
        return { rows: [], rowCount: 0 };
      }
      if (/INSERT INTO mn_consensus_tracks/i.test(sql)) {
        tracks.push({ meeting_id: params[2], topic: params[1] });
        return { rows: [], rowCount: 1 };
      }
      return { rows: [] };
    });
    const deps: any = { db: { query } };
    for (let i = 0; i < 3; i++) await computeConsensusTrack(deps, { meetingId: M1 });
    expect(tracks).toHaveLength(2);
  });
});

describe('persistClaudeAxes：计数不信任 LLM 自报值', () => {
  function capture() {
    const inserts: Array<{ sql: string; params: any[] }> = [];
    const query = vi.fn(async (sql: string, params: any[] = []) => {
      if (/^\s*INSERT INTO mn_(open_questions|risks|judgments)\b/i.test(sql)) inserts.push({ sql, params });
      return { rows: [], rowCount: 0 };
    });
    return { deps: { db: { query } } as any, inserts };
  }
  const axesRoot: any = {
    axes: {
      projects: {
        openQuestions: [{ id: 'Q1', text: '问题一', timesRaised: 5 }],
        risks: [{ id: 'R1', text: '风险一', mentions: 7, meetings: 4 }],
      },
      knowledge: { reusableJudgments: [{ id: 'J1', text: '判断一', reuseCount: 9 }] },
    },
  };

  it('times_raised / mention_count / reuse_count 都写 1，LLM 值只进 metadata；3 次结果一致', async () => {
    const snapshots: string[] = [];
    for (let i = 0; i < 3; i++) {
      const { deps, inserts } = capture();
      await persistClaudeAxes(deps, M1, axesRoot, {});
      const q = inserts.find((x) => /mn_open_questions/.test(x.sql))!;
      const r = inserts.find((x) => /mn_risks/.test(x.sql))!;
      const j = inserts.find((x) => /mn_judgments/.test(x.sql))!;
      expect(q.params[3]).toBe(1);
      expect(JSON.parse(q.params[8]).raised_meeting_ids).toEqual([M1]);
      expect(JSON.parse(q.params[8]).llmClaimed).toEqual({ timesRaised: 5 });
      expect(r.params[2]).toBe(1);
      expect(JSON.parse(r.params[6]).mentioned_meeting_ids).toEqual([M1]);
      expect(j.params[4]).toBe(1);
      expect(j.params[5]).toEqual([M1]);
      snapshots.push(JSON.stringify([q.params, r.params, j.params]));
    }
    expect(new Set(snapshots).size).toBe(1);
  });
});
