/**
 * ADR-006 P2.2 · 议题优先视图（Topic-First）聚类与 HTTP 契约单测（零 LLM）
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';

const { resolveSessionMock } = vi.hoisted(() => ({
  resolveSessionMock: vi.fn(),
}));

vi.mock('../../../src/services/auth/sessions.js', () => ({
  SESSION_COOKIE_NAME: 'cp_session',
  resolveSession: resolveSessionMock,
}));

import { assembleTopicBriefs, bigramJaccard } from '../../../src/modules/meeting-notes/l3/topicCluster.js';
import type { TopicAssemblyInput } from '../../../src/modules/meeting-notes/l3/topicTypes.js';
import { getMeetingTopicBriefs } from '../../../src/modules/meeting-notes/l3/topicBriefService.js';
import { tensionCardFingerprint } from '../../../src/modules/meeting-notes/l3/tensionSourceReview.js';
import { createV1Routes } from '../../../src/routes/v1/index.js';

const WS = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const M1 = '11111111-1111-4111-8111-111111111111';
const S1 = '22222222-2222-4222-8222-222222222222';
const NOW = '2026-12-07T06:00:00.000Z';

describe('P2.2 · assembleTopicBriefs 纯函数聚类与 ViewMeta', () => {
  it('混合议题以决议作标题时，摘要沿用决议内容，并保留张力记录', () => {
    const input: TopicAssemblyInput = {
      targetKind: 'meeting', targetId: M1, title: '实施规划',
      decisions: [
        { id: 'd1', title: '下周开始联调', is_current: true },
        { id: 'd2', title: '分两期验收', is_current: true },
        { id: 'd3', title: '已经取消的旧方案', is_current: false },
      ], commitments: [], assumptions: [], questions: [], risks: [], judgments: [], counterfactuals: [],
      tensions: [{ id: 't1', topic: '费用归属', summary: '双方仍在讨论费用如何分摊', between_ids: ['甲', '乙'] }],
      relations: ['d1', 'd2', 'd3'].map(src_id => ({
        id: src_id + '-t1', src_type: 'mn.decision', src_id, dst_type: 'mn.tension', dst_id: 't1',
        rel: 'contested_by', status: 'confirmed',
      })),
    };
    const mixed = assembleTopicBriefs(input).topics;
    expect(mixed).toHaveLength(1);
    expect(mixed[0].title).toBe('下周开始联调');
    expect(mixed[0].summary).toBe('下周开始联调。分两期验收');
    expect(mixed[0].hasTension).toBe(true);
    expect(mixed[0].decisions).toHaveLength(3);
    const sole = assembleTopicBriefs({ ...input, decisions: input.decisions.slice(0, 1) }).topics[0];
    expect(sole.summary).toBe(sole.title);
    const onlyDecision = assembleTopicBriefs({ ...input, decisions: input.decisions.slice(0, 1), tensions: [], relations: [] });
    expect(onlyDecision.topics[0].summary).toBe('形成 1 项决议，承接 0 项承诺');
    input.decisions[0].rationale = '接口已经验收';
    expect(assembleTopicBriefs(input).topics[0].summary).toBe('接口已经验收');
    expect(assembleTopicBriefs({ ...input, decisions: [], relations: [] }).topics[0].summary)
      .toBe('双方仍在讨论费用如何分摊');
  });
  it('已核实的单方或备选方案能定位本场原文，不会凭空出现另一方', async () => {
    const content = '甲方：会前已预留场地。两次讨论都提到成本。\n乙方：下周再确认交付时间。两次讨论都提到成本。';
    const row = { id: 't1', meeting_id: M1, topic: '交付时间', summary: '讨论备选日期', between_ids: [], moments: [], source: 'staged', stage_run: 'r1' };
    const review = { kind: 'options', parties: [], note: '备选方案', evidence: [
      { line: 2, quote: '下周再确认交付时间' }, { line: 2, quote: '会前已预留场地' },
      { line: 1, quote: '两次讨论都提到成本' },
    ] };
    const saved = { fingerprint: tensionCardFingerprint(row, 'r1'), review };
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('FROM v_mn_meeting m')) return { rows: [{
        id: M1, title: '项目安排', ...(sql.includes('a.content') ? { content, tension_reviews: { 'axis/t1': saved } } : {}),
      }] };
      if (sql.includes('FROM mn_tensions')) return { rows: [row] };
      return { rows: [] };
    });
    const load = (access?: 'workspace') => getMeetingTopicBriefs({ query } as any, WS, M1, access);
    expect((await load('workspace'))?.topics[0]).toMatchObject({ anchors: [2], hasTension: false, stances: [] });
    expect((await load())?.topics[0].anchors).toEqual([]);
    saved.fingerprint = 'stale';
    expect((await load('workspace'))?.topics[0]).toMatchObject({ anchors: [], hasTension: true });
  });
  it('跨场重提问题时保留来源会议的轮次，并排除在本场人物和议题的引文之外', async () => {
    const first = S1, last = M1;
    const query = vi.fn(async (sql: string, params: unknown[]) => {
      if (sql.includes('FROM v_mn_meeting m')) return { rows: [{ id: params[0], content: '甲：第一段。\n乙：第二段。' }] };
      if (sql.includes('FROM v_question_ledger v')) return { rows: [
        { id: 'q1', text: '报价依据', first_meeting: first, last_meeting: last, anchor_run_meeting: first,
          source: 'staged', status: 'open', owner_name: '甲', anchor_turns: [2] },
        { id: 'q2', text: '验收时间', first_meeting: first, last_meeting: last,
          source: 'manual', status: 'open', anchor_turns: [1] },
      ] };
      return { rows: [] };
    });
    for (const id of [first, last]) {
      const result = await getMeetingTopicBriefs({ query } as any, WS, id, 'workspace');
      const topic = result?.topics.find(t => t.openQuestions.some(q => q.id === 'q1'));
      expect(topic?.openQuestions[0]).toMatchObject({ meetingId: first, lastRaisedMeetingId: last, anchors: [2] });
      expect(topic?.anchors).toEqual(id === first ? [2] : []);
      expect(topic?.stances[0].openQuestions[0].anchors).toEqual(id === first ? [2] : []);
      expect(result?.topics.flatMap(t => t.openQuestions).find(q => q.id === 'q2')).toMatchObject({ meetingId: null, anchors: [] });
    }
  });
  it('无署名判断的议题保留轮次，只预览同场同轮能逐字核对的引文', async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('FROM v_mn_meeting m')) return {rows: [{
        id: M1, title: '研究纪要',
        ...(sql.includes('a.content') ? {content: '甲方：第一项记录材料来源。本次会议共同约定。\n乙方：第二项注明验收条件和交付期限。本次会议共同约定。'} : {}),
      }]};
      if (sql.includes('FROM v_judgment_reuse v')) return {rows: [
        {id: 'j1', text: '交付安排', source_quote: '验收条件和交付期限', anchor_turns: [2], source: 'staged'},
        {id: 'j2', text: '年度审查', source_quote: '验收条件和交付期限', anchor_turns: [1], source: 'staged'},
        {id: 'j3', text: '采购方案', source_quote: '从未提及的报价', anchor_turns: [7], source: 'staged'},
        {id: 'j4', text: '修订依据', source_quote: '第一项记录材料来源', anchor_turns: [19], source: 'staged'},
        {id: 'j5', text: '结算条件', source_quote: '本次会议共同约定', anchor_turns: [20], source: 'staged'},
      ]};
      return {rows: []};
    });
    const res = await getMeetingTopicBriefs({query} as any, WS, M1, 'workspace');
    const topic = res?.topics.find(t => t.title === '交付安排');
    expect(topic?.anchors).toEqual([2]);
    expect(topic?.stances).toEqual([]);
    expect(res?.topics.find(t => t.title === '采购方案')?.anchors).toEqual([]);
    expect(res?.topics.find(t => t.title === '修订依据')?.anchors).toEqual([1]);
    expect(res?.topics.find(t => t.title === '结算条件')?.anchors).toEqual([]);
    const matchedExcerpts = {1: '第一项记录材料来源', 2: '验收条件和交付期限'};
    expect(res?.sourceExcerpts).toEqual(matchedExcerpts);
    expect((await getMeetingTopicBriefs({query} as any, null, M1, 'workspace'))?.sourceExcerpts).toBeUndefined();
    expect((await getMeetingTopicBriefs({query} as any, null, M1, 'admin'))?.sourceExcerpts).toEqual(matchedExcerpts);
  });
  it('预览风险所指向的本场原话，仅返回已引用轮次的短摘录', async () => {
    const passage = '待核实的是外部课程的使用授权。' + '补充说明。'.repeat(100);
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('FROM v_mn_meeting m')) return { rows: [{
        id: M1, title: '课程授权', ...(sql.includes('a.content') ? { content: '甲方：会前整理。\n乙方：' + passage } : {}),
      }] };
      if (sql.includes('FROM v_risk_heat v')) return { rows: [{
        id: 'r1', first_meeting: M1, text: '核实课程授权', anchor_turns: [2, 99], source: 'manual_import',
      }] };
      return { rows: [] };
    });
    const result = await getMeetingTopicBriefs({ query } as any, WS, M1, 'workspace');
    expect(result?.topics[0].risks[0].anchors).toEqual([2]);
    expect(Object.keys(result?.sourceExcerpts ?? {})).toEqual(['2']);
    expect(result?.sourceExcerpts?.[2]).toContain('待核实的是外部课程的使用授权');
    expect(Array.from(result!.sourceExcerpts![2])).toHaveLength(240);
    expect((await getMeetingTopicBriefs({ query } as any, WS, M1))?.sourceExcerpts).toBeUndefined();
  });
  it('备选方案的锚点显示本场原文，可同时核对同轮的判断和说话人的限定条件', async () => {
    const passage = '已有验收流程。单独协商有困难，所以建议复用框架。';
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('FROM v_mn_meeting m')) return { rows: [{
        id: M1, title: '验收安排', ...(sql.includes('a.content') ? { content: '甲方：讨论验收安排。\n乙方：' + passage } : {}),
      }] };
      if (sql.includes('FROM v_judgment_reuse v')) return { rows: [
        { id: 'j1', text: '验收判断', source_quote: '已有验收流程', anchor_turns: [2], source: 'staged' },
      ] };
      if (sql.includes('FROM mn_counterfactuals cf')) return { rows: [
        { id: 'cf1', meeting_id: M1, rejected_path: '单独协商', rejected_by_name: '乙方', anchor_turns: [2, 99], source: 'staged' },
      ] };
      return { rows: [] };
    });
    const result = await getMeetingTopicBriefs({ query } as any, WS, M1, 'workspace');
    expect(result?.sourceExcerpts?.[2]).toBe('已有验收流程');
    expect(result?.alternativeSourceTurns?.[2]).toContain(passage);
    expect(result?.alternativeSourceTurns?.[99]).toBeUndefined();
    expect((await getMeetingTopicBriefs({ query } as any, null, M1, 'workspace'))?.alternativeSourceTurns).toBeUndefined();
  });
  it('分别显示能归属到一方的引句，保留转述并剔除两方重复引用', () => {
    const res = assembleTopicBriefs({
      targetKind: 'meeting', targetId: M1, title: '双方立场',
      decisions: [], commitments: [], assumptions: [], questions: [], risks: [], judgments: [], counterfactuals: [], relations: [],
      tensions: [{ id: 't1', topic: '交付时间', summary: '双方尚未商定日期', source: 'staged',
        between_ids: ['p1', 'p2', 'p3'], between_names: ['甲', null, '乙'],
        moments: [{ by: 'p1', quote: '请本月交付', turn: 2 }, '乙（#t4）：转述：测试需要两周',
          { who: '甲', quote: '收到材料' }, { who: '乙', quote: '收到材料' }, '未具名的说明'] }],
    });
    const t = res.topics[0];
    expect(t.stances.map(s => [s.personId, s.stance, s.positions.map(p => [p.text, p.reported])])).toEqual([
      ['p1', 'stated', [['请本月交付', false]]], ['p3', 'stated', [['测试需要两周', true]]],
    ]);
    expect(t.anchors).toEqual([2, 4]);
    expect(t.meta.display_state).toBe('ok');
  });

  it('分项查询故障时仍返回议题结果并标记降级', async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('FROM v_mn_meeting')) return {rows: [{id: M1, title: '测试'}]};
      if (sql.includes('FROM mn_tensions')) throw Error('unavailable');
      return {rows: []};
    });
    const res = await getMeetingTopicBriefs({ query } as any, WS, M1);
    expect(res?.topics).toEqual([]);
    expect(res?.meta.display_state).toBe('degraded');
  });

  it('空数据返回 topics=[] 且 display_state=empty', () => {
    const res = assembleTopicBriefs({
      targetKind: 'meeting',
      targetId: M1,
      title: '空会议',
      decisions: [],
      commitments: [],
      assumptions: [],
      questions: [],
      risks: [],
      judgments: [],
      tensions: [],
      counterfactuals: [],
      relations: [],
    });

    expect(res.topics).toEqual([]);
    expect(res.pendingProposedCount).toBe(0);
    expect(res.pendingUnownedCount).toBe(0);
    expect(res.meta.display_state).toBe('empty');
    expect(res.meta.source).toBe('unknown');
  });

  it('图关系连通分量 + 共享 about 主体 + bigram 聚合出完整 4 段议题脉络', () => {
    const res = assembleTopicBriefs({
      targetKind: 'meeting',
      targetId: M1,
      title: 'Q2 推理层投决会',
      quoteHitRate: 0.91,
      decisions: [
        {
          id: 'd1',
          meeting_id: M1,
          title: '单笔投资上限锁定为 6000 万美元',
          rationale: '兼顾 LP 风险敞口与头部推理层份额',
          proposer_person_id: 'p1',
          proposer_name: '林远',
          is_current: true,
          needs_review: false,
          source: 'staged',
          updated_at: NOW,
          display_state: 'ok',
          proposed_relation_count: 1,
          anchor_turns: [12, 18],
        },
      ],
      commitments: [
        {
          id: 'c1',
          meeting_id: M1,
          person_id: 'p2',
          owner_name: '陈默',
          text: '两周内提交推理层 3 家候选标的尽调包',
          state: 'on_track',
          progress: 0.5,
          unowned: false,
          source: 'staged',
          updated_at: NOW,
          display_state: 'ok',
          proposed_relation_count: 0,
          anchor_turns: [24],
        },
        {
          id: 'c2',
          meeting_id: M1,
          person_id: null,
          raw_name: '神秘分析师',
          text: '整理单笔投资上限锁定为 6000 万美元的 LP 沟通材料',
          state: 'on_track',
          progress: 0,
          unowned: true,
          source: 'staged',
          updated_at: NOW,
          display_state: 'ok',
          proposed_relation_count: 0,
          anchor_turns: [28],
        },
      ],
      assumptions: [
        {
          id: 'a1',
          meeting_id: M1,
          text: '头部推理芯片下半年供货缺口持续超过 30%',
          grade: 'A',
          state: 'confirmed',
          affected_decisions: ['d1'],
          source: 'staged',
          updated_at: NOW,
          display_state: 'ok',
          proposed_relation_count: 0,
          anchor_turns: [9],
        },
      ],
      questions: [
        {
          id: 'q1',
          first_meeting: M1,
          last_meeting: M1,
          text: '二级市场退出窗口是否足以覆盖 6000 万上限',
          status: 'open',
          times_raised: 3,
          owner_person_id: 'p3',
          owner_name: '周岚',
          source: 'staged',
          updated_at: NOW,
          display_state: 'ok',
          proposed_relation_count: 0,
          anchor_turns: [31],
        },
      ],
      risks: [
        {
          id: 'r1',
          first_meeting: M1,
          text: '估值倍数回调导致 IRR 下滑',
          severity: 'high',
          heat: 0.85,
          trend: 'rising',
          has_action: false,
          source: 'staged',
          updated_at: NOW,
          display_state: 'ok',
          proposed_relation_count: 0,
          anchor_turns: [33],
        },
      ],
      judgments: [],
      tensions: [
        {
          id: 't1',
          meeting_id: M1,
          topic: '单笔投资上限',
          summary: '风控侧认为 6000 万偏激进，业务侧认为不设此上限抢不到份额',
          intensity: 0.8,
          between_ids: ['p1', 'p3'],
          between_names: ['林远', '周岚'],
          source: 'staged',
        },
      ],
      counterfactuals: [
        {
          id: 'cf1',
          meeting_id: M1,
          rejected_path: '维持 4000 万上限保守方案',
          rejected_at_decision_id: 'd1',
          rejected_by_person_id: 'p3',
          rejected_by_name: '周岚',
          anchor_turns: [19],
        },
        {
          id: 'cf2',
          meeting_id: M1,
          rejected_path: '取消单笔上限',
          rejected_at_decision_id: 'd1',
          rejected_by_person_id: 'p1',
          rejected_by_name: '林远',
          anchor_turns: [19],
        },
      ],
      relations: [
        { id: 'rel1', src_type: 'mn.commitment', src_id: 'c1', dst_type: 'mn.decision', dst_id: 'd1', rel: 'implements', status: 'active' },
        { id: 'rel2', src_type: 'mn.question', src_id: 'q1', dst_type: 'mn.decision', dst_id: 'd1', rel: 'blocks', status: 'active' },
        { id: 'rel3', src_type: 'mn.risk', src_id: 'r1', dst_type: 'mn.decision', dst_id: 'd1', rel: 'threatens', status: 'active' },
        { id: 'rel4', src_type: 'mn.decision', src_id: 'd1', dst_type: 'content.entity', dst_id: 'e1', rel: 'about', status: 'active', entity_name: 'AI 推理层' },
        { id: 'rel5', src_type: 'mn.tension', src_id: 't1', dst_type: 'content.entity', dst_id: 'e1', rel: 'about', status: 'active', entity_name: 'AI 推理层' },
      ],
    });

    expect(res.topics.length).toBe(1);
    const t = res.topics[0];
    expect(t.title).toContain('6000 万美元');
    expect(t.tags).toContain('AI 推理层');
    expect(t.hasTension).toBe(true);
    expect(t.hasChronicQuestion).toBe(true);
    expect(t.needsReview).toBe(true); // proposed_relation_count = 1
    expect(t.backgroundFacts.length).toBe(1);
    expect(t.decisions.length).toBe(1);
    expect(t.decisions[0].commitments.length).toBe(2); // c1 via implements + c2 via bigram >= 0.35
    expect(t.openQuestions.length).toBe(1);
    expect(t.openQuestions[0].chronic).toBe(true);
    expect(t.risks.length).toBe(1);
    expect(t.stances.length).toBeGreaterThanOrEqual(3); // 林远, 陈默, 周岚, 神秘分析师
    expect(t.stances.find(s => s.personId === 'p2')).toMatchObject({ stance: 'follow_up', progress: [{ id: 'c1' }] });
    expect(t.stances.find(s => s.name === '神秘分析师')?.stance).toBe('follow_up');
    expect(t.stances.find(s => s.personId === 'p1')).toMatchObject({
      stance: 'support', concerns: [], rejectedAlternatives: [{ id: 'cf2', anchors: [19] }],
    });
    expect(t.stances.find(s => s.personId === 'p3')).toMatchObject({
      stance: 'alternative', concerns: [],
      rejectedAlternatives: [{ id: 'cf1', text: '维持 4000 万上限保守方案', anchors: [19] }],
    });
    expect(t.anchors).toEqual([9, 12, 18, 19, 24, 28, 31, 33]);
    expect(res.pendingProposedCount).toBe(1);
    expect(res.pendingUnownedCount).toBe(1);
    expect(res.meta.display_state).toBe('ok');
    expect(res.meta.source).toBe('staged');
    expect(res.meta.quote_hit_rate).toBe(0.91);
  });

  it('旧版数据或低引文命中率触发 display_state=degraded', () => {
    const legacy = assembleTopicBriefs({
      targetKind: 'scope',
      targetId: S1,
      title: '测试 Scope',
      quoteHitRate: 0.45,
      decisions: [
        {
          id: 'd-old',
          title: '历史决策',
          source: 'oneshot',
          updated_at: NOW,
          display_state: 'degraded',
          proposed_relation_count: 0,
        },
      ],
      commitments: [],
      assumptions: [],
      questions: [],
      risks: [],
      judgments: [],
      tensions: [],
      counterfactuals: [],
      relations: [],
    });

    expect(legacy.topics.length).toBe(1);
    expect(legacy.meta.source).toBe('legacy');
    expect(legacy.meta.display_state).toBe('degraded');
    expect(legacy.meta.quote_hit_rate).toBe(0.45);
  });

  it('bigramJaccard 对高度相似中文文本返回 >= 0.35，对无关文本返回 < 0.1', () => {
    expect(bigramJaccard('单笔投资上限锁定6000万', '单笔投资上限6000万LP沟通')).toBeGreaterThanOrEqual(0.35);
    expect(bigramJaccard('单笔投资上限锁定6000万', '前端部署流程与暗黑主题切换')).toBeLessThan(0.1);
  });
});

describe('P2.2 · /api/v1/meetings/:id/topics & /api/v1/scopes/:id/topics HTTP 契约', () => {
  beforeEach(() => {
    resolveSessionMock.mockReset();
    resolveSessionMock.mockResolvedValue({
      sessionId: 's1',
      expiresAt: new Date(Date.now() + 3600_000),
      user: { id: 'u1', email: 'ceo@example.com', name: 'CEO', isSuperAdmin: false, mustChangePassword: false },
      currentWorkspace: { id: WS, name: 'Default', slug: 'default', role: 'owner' },
      workspaces: [{ id: WS, name: 'Default', slug: 'default', role: 'owner' }],
    });
  });

  it('会议不存在时返回 404；存在且无节点时返回 200 + display_state=empty', async () => {
    const dbQuery = vi.fn(async (sql: string, params?: any[]) => {
      if (sql.includes('FROM v_mn_meeting') && params?.[0] === M1) {
        return { rows: [{ id: M1, title: '例会' }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    const app = Fastify();
    await app.register(cookie);
    await app.register(createV1Routes({ dbQuery }), { prefix: '/api/v1' });

    const notFound = await app.inject({
      method: 'GET',
      url: '/api/v1/meetings/00000000-0000-0000-0000-000000000000/topics',
      headers: { authorization: 'Bearer tok' },
    });
    expect(notFound.statusCode).toBe(404);

    const ok = await app.inject({
      method: 'GET',
      url: `/api/v1/meetings/${M1}/topics`,
      headers: { authorization: 'Bearer tok' },
    });
    expect(ok.statusCode).toBe(200);
    const body = ok.json();
    expect(body.targetKind).toBe('meeting');
    expect(body.title).toBe('例会');
    expect(body.topics).toEqual([]);
    expect(body.meta.display_state).toBe('empty');
  });

  it('GET /api/v1/scopes/:id/topics 返回 Scope 议题列表与 ViewMeta', async () => {
    const dbQuery = vi.fn(async (sql: string) => {
      if (sql.includes('FROM mn_scopes')) {
        return { rows: [{ id: S1, name: 'AI 基础设施' }], rowCount: 1 };
      }
      if (sql.includes('FROM v_decision_lineage')) {
        return {
          rows: [
            {
              id: 'd1',
              meeting_id: M1,
              title: '推进算力合作',
              is_current: true,
              needs_review: false,
              source: 'staged',
              updated_at: NOW,
              display_state: 'ok',
              proposed_relation_count: 0,
              anchor_turns: [5],
            },
          ],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    });

    const app = Fastify();
    await app.register(cookie);
    await app.register(createV1Routes({ dbQuery }), { prefix: '/api/v1' });

    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/scopes/${S1}/topics`,
      headers: { authorization: 'Bearer tok' },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.targetKind).toBe('scope');
    expect(body.title).toBe('AI 基础设施');
    expect(body.topics.length).toBe(1);
    expect(body.meta.display_state).toBe('ok');
  });
});
