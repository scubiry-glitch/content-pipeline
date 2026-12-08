/**
 * ADR-005 G3.5 · 替换占位计算
 *
 * - consensus_track：按议题分别计算（张力 / 沉默 / 决策 / contested_by 边），不再所有议题共用一个分数
 * - topic_lineage：链条补全（birth / mention / decision / death），不再只有 birth
 * - beliefDrift：立场值来自本人节点 + L2 关系（reaffirms / supersedes …），不再用 generality_score*2-1
 * - 命中率：MentalModelHitRate 改写 mn_model_hitrates(window='all')，mn_mental_model_hit_stats 只标弃用
 */
import { describe, it, expect, vi } from 'vitest';
import {
  scoreTopicConsensus,
  buildTopicLineage,
  buildBeliefSeries,
  hitRateFlag,
} from '../../../src/modules/meeting-notes/l3/knowledgeDerivations.js';
import { computeConsensusTrack } from '../../../src/modules/meeting-notes/axes/knowledge/consensusTrackComputer.js';
import { computeTopicLineage } from '../../../src/modules/meeting-notes/axes/knowledge/topicLineageComputer.js';
import { BeliefDriftComputer } from '../../../src/modules/meeting-notes/longitudinal/beliefDriftComputer.js';
import { MentalModelHitRate } from '../../../src/modules/meeting-notes/longitudinal/mentalModelHitRate.js';

const M1 = '11111111-1111-1111-1111-111111111111';
const M2 = '22222222-2222-2222-2222-222222222222';
const M3 = '33333333-3333-3333-3333-333333333333';
const PA = 'aaaaaaaa-0000-0000-0000-000000000001';
const PB = 'aaaaaaaa-0000-0000-0000-000000000002';
const S1 = 'cccccccc-0000-0000-0000-000000000001';
const WS1 = 'dddddddd-0000-0000-0000-000000000001';

describe('scoreTopicConsensus（纯函数）', () => {
  const base = { tensions: [], silences: [], decisions: [], contestedDecisionIds: new Set<string>() };

  it('没有任何信号 → 0.5，signals = 0', () => {
    const r = scoreTopicConsensus({ topic: '渠道定价策略', ...base });
    expect(r.consensusScore).toBe(0.5);
    expect(r.signals).toBe(0);
    expect(r.divergencePersons).toEqual([]);
    expect(r.dominantView).toBeNull();
  });

  it('同场两个议题得到不同分数：有张力的低，有决策的高', () => {
    const shared = {
      tensions: [{ id: 'T1', topic: '渠道定价策略 vs 直营定价', intensity: 0.8, personIds: [PA, PB] }],
      silences: [],
      decisions: [{ id: 'D1', title: '外企合同条款按标准版执行' }],
      contestedDecisionIds: new Set<string>(),
    };
    const a = scoreTopicConsensus({ topic: '渠道定价策略', ...shared });
    const b = scoreTopicConsensus({ topic: '外企合同条款', ...shared });
    expect(a.consensusScore).toBeLessThan(0.5);
    expect(a.divergencePersons.sort()).toEqual([PA, PB].sort());
    expect(a.evidenceRefs).toContainEqual({ type: 'mn.tension', id: 'T1' });
    expect(b.consensusScore).toBeGreaterThan(0.5);
    expect(b.dominantView).toBe('外企合同条款按标准版执行');
    expect(b.divergencePersons).toEqual([]);
    expect(a.consensusScore).not.toBe(b.consensusScore);
  });

  it('议题节点本身就是决策 / 有 resolves 边 → 视为已收敛；contested_by 的决策加分更少', () => {
    const plain = scoreTopicConsensus({ topic: '任意文字', topicDecisionIds: ['D1'], ...base,
      decisions: [{ id: 'D1', title: '决议甲' }] });
    const contested = scoreTopicConsensus({ topic: '任意文字', topicDecisionIds: ['D1'], ...base,
      decisions: [{ id: 'D1', title: '决议甲' }], contestedDecisionIds: new Set(['D1']) });
    expect(plain.consensusScore).toBeGreaterThan(contested.consensusScore);
    expect(contested.consensusScore).toBeGreaterThan(0.5);
  });

  it('议题上的异常沉默拉低分数（压住的分歧），正常发言不影响', () => {
    const r = scoreTopicConsensus({ topic: '定价机制', ...base,
      silences: [
        { personId: PA, topicId: '定价机制', state: 'abnormal_silence' },
        { personId: PB, topicId: '定价机制', state: 'spoke' },
        { personId: PB, topicId: '拍卖流程', state: 'abnormal_silence' },
      ] });
    expect(r.consensusScore).toBe(0.45);
    expect(r.signals).toBe(1);
  });

  it('分数夹在 0..1', () => {
    const r = scoreTopicConsensus({ topic: '定价', ...base,
      tensions: [1, 2, 3, 4, 5, 6].map((i) => ({ id: `T${i}`, topic: '定价', intensity: 1, personIds: [PA] })),
      silences: [1, 2, 3, 4].map(() => ({ personId: PB, topicId: '定价', state: 'abnormal_silence' })) });
    expect(r.consensusScore).toBeGreaterThanOrEqual(0);
    expect(r.consensusScore).toBeLessThanOrEqual(1);
  });
});

describe('buildTopicLineage（纯函数）', () => {
  const dates = new Map([
    [M1, '2026-10-01T00:00:00Z'],
    [M2, '2026-11-01T00:00:00Z'],
    [M3, '2026-11-20T00:00:00Z'],
  ]);
  const now = new Date('2026-12-02T00:00:00Z');

  it('birth → mention → decision → death，按日期排序', () => {
    const r = buildTopicLineage({
      birthMeetingId: M1,
      raisedMeetingIds: [M2, M1],
      reRaiseMeetingIds: [M2],
      resolutions: [{ meetingId: M3, decisionId: 'D9' }],
      status: 'resolved',
      meetingDates: dates,
      now,
    });
    expect(r.chain.map((e) => e.role)).toEqual(['birth', 'mention', 'decision', 'death']);
    expect(r.chain[2]).toMatchObject({ meeting_id: M3, decision_id: 'D9' });
    expect(r.mentionCount).toBe(3);
    expect(r.lastActiveAt).toBe('2026-11-20T00:00:00.000Z');
    expect(r.healthState).toBe('dead');
  });

  it('未解决：按最后活跃日期算健康度（不用 assets.created_at）', () => {
    const r = buildTopicLineage({
      birthMeetingId: M1, raisedMeetingIds: [M1, M2], reRaiseMeetingIds: [], resolutions: [],
      status: 'open', meetingDates: dates, now,
    });
    expect(r.chain.map((e) => e.role)).toEqual(['birth', 'mention']);
    expect(r.healthState).toBe('endangered'); // 最后提及 11-01，距 12-02 超过 30 天
    const alive = buildTopicLineage({
      birthMeetingId: M1, raisedMeetingIds: [M3], reRaiseMeetingIds: [], resolutions: [],
      status: 'open', meetingDates: dates, now,
    });
    expect(alive.healthState).toBe('alive');
  });

  it('同一会议只出现一次；缺日期的会议排在最后，不影响 last_active', () => {
    const r = buildTopicLineage({
      birthMeetingId: M1, raisedMeetingIds: [M1, M1, 'unknown-meeting'], reRaiseMeetingIds: [M1],
      resolutions: [], status: 'open', meetingDates: dates, now,
    });
    expect(r.chain.map((e) => e.meeting_id)).toEqual([M1, 'unknown-meeting']);
    expect(r.lastActiveAt).toBe('2026-10-01T00:00:00.000Z');
    expect(r.mentionCount).toBe(2);
  });
});

describe('buildBeliefSeries（纯函数）', () => {
  const n = (id: string, kind: 'decision' | 'judgment', meetingId: string, date: string, extra: any = {}) => ({
    id, kind, personId: PA, meetingId, date, text: id, confidence: null, ...extra,
  });

  it('reaffirms 保持立场，supersedes（同一人推翻自己）翻转立场', () => {
    const series = buildBeliefSeries({
      nodes: [
        n('D1', 'decision', M1, '2026-10-01'),
        n('D2', 'decision', M2, '2026-11-01'),
        n('D3', 'decision', M3, '2026-11-20'),
      ],
      relations: [
        { rel: 'reaffirms', srcId: 'D2', dstId: 'D1', confidence: 0.9 },
        { rel: 'supersedes', srcId: 'D3', dstId: 'D2', confidence: 0.85 },
      ],
      tensions: [],
    });
    expect(series).toHaveLength(1);
    expect(series[0].personId).toBe(PA);
    expect(series[0].points.map((p) => p.value)).toEqual([1, 1, -1]);
    expect(series[0].points[2].confidence).toBe(0.85);
    expect(series[0].points[2].note).toMatch(/supersedes/);
  });

  it('没有边的孤立决策不产出序列；judgment 按 domain 分组，无边时延续前值、低置信度', () => {
    const series = buildBeliefSeries({
      nodes: [
        n('D1', 'decision', M1, '2026-10-01'),
        n('J1', 'judgment', M1, '2026-10-01', { domain: '定价' }),
        n('J2', 'judgment', M2, '2026-11-01', { domain: '定价' }),
      ],
      relations: [],
      tensions: [],
    });
    expect(series).toHaveLength(1);
    expect(series[0].topicId).toBe('定价');
    expect(series[0].points.map((p) => p.value)).toEqual([1, 1]);
    expect(series[0].points[1].confidence).toBeLessThan(0.6);
    // 不再出现 generality_score*2-1 这种连续值
    expect(series[0].points.every((p) => Math.abs(p.value) === 1 || Math.abs(p.value) < 1)).toBe(true);
  });

  it('about 主体优先作为 topic；同会议有本人参与的张力 → 立场强度打折', () => {
    const series = buildBeliefSeries({
      nodes: [
        n('D1', 'decision', M1, '2026-10-01', { entityIds: ['E1'] }),
        n('D2', 'decision', M2, '2026-11-01', { entityIds: ['E1'] }),
      ],
      relations: [{ rel: 'based_on', srcId: 'D2', dstId: 'D1', confidence: 0.7 }],
      tensions: [{ meetingId: M2, personIds: [PA, PB], intensity: 0.6, topic: 'x' }],
    });
    expect(series).toHaveLength(1);
    expect(series[0].topicId).toBe('entity:E1');
    expect(series[0].points[0].value).toBe(1);
    expect(series[0].points[1].value).toBeCloseTo(0.7, 5);
    expect(series[0].points[1].note).toMatch(/contested/);
  });

  it('别人推翻本人的决策：不算本人立场变化（不同人分开成序列）', () => {
    const series = buildBeliefSeries({
      nodes: [
        n('D1', 'decision', M1, '2026-10-01'),
        { ...n('D2', 'decision', M2, '2026-11-01'), personId: PB },
      ],
      relations: [{ rel: 'supersedes', srcId: 'D2', dstId: 'D1', confidence: 0.9 }],
      tensions: [],
    });
    // 两人各自只有一个节点 → 都不足以构成漂移序列
    expect(series).toEqual([]);
  });
});

describe('hitRateFlag（纯函数，与旧 hit_stats 口径一致）', () => {
  it('priority / downweight / unused / neutral', () => {
    expect(hitRateFlag(0, 0, 0)).toBe('unused');
    expect(hitRateFlag(10, 0.8, 0.8)).toBe('priority');
    expect(hitRateFlag(10, 0.6, 0.5)).toBe('downweight');
    expect(hitRateFlag(10, 0.6, 0.7)).toBe('neutral');
  });
});

// ---------------- computer 接线 ----------------

describe('computeConsensusTrack：按议题分别写入', () => {
  it('不同议题写入不同分数，带 divergence / dominant_view / evidence，重跑幂等', async () => {
    const tracks: any[] = [];
    const query = vi.fn(async (sql: string, params: any[] = []) => {
      if (/^\s*DELETE FROM mn_consensus_tracks/i.test(sql)) {
        for (let i = tracks.length - 1; i >= 0; i--) if (tracks[i].meeting_id === params[0]) tracks.splice(i, 1);
        return { rows: [], rowCount: 0 };
      }
      if (/FROM mn_open_questions/i.test(sql)) return { rows: [{ id: 'Q1', topic: '渠道定价策略' }] };
      if (/FROM mn_decisions/i.test(sql)) return { rows: [{ id: 'D1', title: '外企合同条款按标准版执行' }] };
      if (/FROM mn_tensions/i.test(sql)) {
        return { rows: [{ id: 'T1', topic: '渠道定价策略 vs 直营', intensity: '0.8', between_ids: [PA, PB] }] };
      }
      if (/FROM mn_silence_signals/i.test(sql)) return { rows: [] };
      if (/FROM mn_relations/i.test(sql)) return { rows: [] };
      if (/INSERT INTO mn_consensus_tracks/i.test(sql)) {
        tracks.push({ scope_id: params[0], topic: params[1], meeting_id: params[2], score: params[3],
          divergence: JSON.parse(params[4]), dominant: params[5], evidence: JSON.parse(params[6]) });
        return { rows: [], rowCount: 1 };
      }
      return { rows: [] };
    });
    const deps: any = { db: { query } };
    for (let i = 0; i < 3; i++) await computeConsensusTrack(deps, { meetingId: M1 });
    // 议题：Q1、D1、T1（T1 与 Q1 相似度不足 0.85，不合并）
    expect(tracks.length).toBe(3);
    const q = tracks.find((t) => t.topic === '渠道定价策略');
    const d = tracks.find((t) => t.topic === '外企合同条款按标准版执行');
    expect(q.score).toBeLessThan(0.5);
    expect(q.divergence.sort()).toEqual([PA, PB].sort());
    expect(d.score).toBeGreaterThan(0.5);
    expect(d.dominant).toBe('外企合同条款按标准版执行');
    expect(new Set(tracks.map((t) => t.score)).size).toBeGreaterThan(1);
  });
});

describe('computeTopicLineage：链条补全', () => {
  it('写入 mention / decision / death，mention_count = 不同会议数，last_active 来自会议日期', async () => {
    const upserts: any[] = [];
    const members: any[][] = [];
    const query = vi.fn(async (sql: string, params: any[] = []) => {
      if (/FROM mn_open_questions/i.test(sql)) {
        return { rows: [{ id: 'Q1', topic: '渠道定价策略', status: 'resolved', birth: M1,
          last_raised_meeting_id: M2, times_raised: 2, raised: [M1, M2], workspace_id: WS1 }] };
      }
      if (/FROM mn_relations/i.test(sql)) {
        return { rows: [
          { rel: 're_raises', dst_id: 'Q1', src_id: M2, meeting_id: M2 },
          { rel: 'resolves', dst_id: 'Q1', src_id: 'D9', meeting_id: M3 },
        ] };
      }
      if (/FROM v_mn_meeting/i.test(sql)) {
        return { rows: [
          { id: M1, meeting_date: '2026-10-01T00:00:00Z' },
          { id: M2, meeting_date: '2026-11-01T00:00:00Z' },
          { id: M3, meeting_date: '2026-11-20T00:00:00Z' },
        ] };
      }
      if (/FROM assets/i.test(sql)) throw new Error('不应再读 assets.created_at');
      if (/FROM content_storylines/i.test(sql)) return { rows: [] };
      if (/INSERT INTO content_storylines/i.test(sql)) { upserts.push(params); return { rows: [{ id: 'SL1' }], rowCount: 1 }; }
      if (/INSERT INTO content_storyline_members/i.test(sql)) { members.push(params); return { rows: [], rowCount: 1 }; }
      return { rows: [] };
    });
    await computeTopicLineage({ db: { query } } as any, { scopeId: S1, scopeKind: 'project' });
    expect(upserts).toHaveLength(1);
    // 经 App 2 ingestTopicLineage 写入 content_storylines（ADR-006 P4.4）
    const [workspaceId, scopeId, , topic, , birth, health, lastActive, mentionCount] = upserts[0];
    expect(workspaceId).toBe(WS1);
    expect(scopeId).toBe(S1);
    expect(topic).toBe('渠道定价策略');
    expect(birth).toBe(M1);
    expect(health).toBe('dead');
    expect(lastActive).toBe('2026-11-20T00:00:00.000Z');
    expect(members.map((m) => m[5])).toEqual(['birth', 'mention', 'decision', 'death']);
    expect(mentionCount).toBe(3);
    // 只读 active 节点
    const qSql = query.mock.calls.find(([s]) => /FROM mn_open_questions/i.test(s))![0];
    expect(qSql).toMatch(/node_status\s*=\s*'active'/);
  });
});

describe('BeliefDriftComputer：读真实节点 + 关系', () => {
  it('不再读 generality_score；写入 reaffirms/supersedes 推出的立场；清掉本 scope 未再产出的旧序列', async () => {
    const writes: any[] = [];
    const deletes: any[] = [];
    const query = vi.fn(async (sql: string, params: any[] = []) => {
      if (/generality_score/i.test(sql)) throw new Error('不应再读 generality_score');
      if (/FROM mn_decisions/i.test(sql)) {
        return { rows: [
          { id: 'D1', kind: 'decision', person_id: PA, meeting_id: M1, date: '2026-10-01', text: '甲', confidence: 0.8, domain: null },
          { id: 'D2', kind: 'decision', person_id: PA, meeting_id: M2, date: '2026-11-01', text: '乙', confidence: 0.8, domain: null },
        ] };
      }
      if (/FROM mn_relations/i.test(sql)) {
        return { rows: [{ rel: 'supersedes', src_id: 'D2', dst_id: 'D1', dst_type: 'mn.decision', confidence: 0.9 }] };
      }
      if (/FROM mn_tensions/i.test(sql)) return { rows: [] };
      if (/INSERT INTO mn_belief_drift_series/i.test(sql)) { writes.push(params); return { rows: [], rowCount: 1 }; }
      if (/DELETE FROM mn_belief_drift_series/i.test(sql)) { deletes.push(params); return { rows: [], rowCount: 4 }; }
      return { rows: [] };
    });
    const r = await new BeliefDriftComputer({ db: { query } } as any).recomputeForScope(S1, null);
    expect(r.updated).toBe(1);
    expect(writes).toHaveLength(1);
    expect(writes[0][0]).toBe(PA);
    expect(JSON.parse(writes[0][3]).map((p: any) => p.value)).toEqual([1, -1]);
    expect(deletes).toHaveLength(1);
    expect(deletes[0][0]).toBe(S1);
  });
});

describe('MentalModelHitRate：合并到 mn_model_hitrates', () => {
  it('写 mn_model_hitrates(window=all)，不再写 mn_mental_model_hit_stats；列表从新表读出旧形状', async () => {
    const sqls: string[] = [];
    const upserts: any[] = [];
    const query = vi.fn(async (sql: string, params: any[] = []) => {
      sqls.push(sql);
      if (/FROM mn_mental_model_invocations/i.test(sql)) {
        return { rows: [{ model_name: '第一性原理', invocations: 10, hits: 9, hits_30d: 1, inv_30d: 2 }] };
      }
      if (/INSERT INTO mn_model_hitrates/i.test(sql)) { upserts.push(params); return { rows: [], rowCount: 1 }; }
      if (/FROM mn_model_hitrates/i.test(sql)) {
        return { rows: [{ model_name: '第一性原理', invocations: 10, hits: 9, hit_rate: '0.900', trend_30d: '0.5000', flag: 'priority', computed_at: 'x' }] };
      }
      return { rows: [] };
    });
    const svc = new MentalModelHitRate({ db: { query } } as any);
    const out = await svc.recomputeForScope(S1, 'run-1');
    expect(out.rows).toBe(1);
    expect(sqls.some((s) => /INSERT INTO mn_mental_model_hit_stats/i.test(s))).toBe(false);
    expect(upserts).toHaveLength(1);
    const [scopeId, model, window, total, correct, rate, metaJson] = upserts[0];
    expect([scopeId, model, window, total, correct]).toEqual([S1, '第一性原理', 'all', 10, 9]);
    expect(rate).toBe(0.9);
    expect(JSON.parse(metaJson)).toMatchObject({ flag: 'priority', trend_30d: 0.5, last_updated_run_id: 'run-1' });

    const list = await svc.listForScope(S1);
    expect(list[0]).toMatchObject({ model_name: '第一性原理', invocations: 10, hits: 9, flag: 'priority' });
    const listSql = sqls[sqls.length - 1];
    expect(listSql).toMatch(/FROM mn_model_hitrates/);
    expect(listSql).not.toMatch(/mn_mental_model_hit_stats/);
  });
});
