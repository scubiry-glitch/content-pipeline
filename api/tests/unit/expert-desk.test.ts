import { expect, it } from 'vitest';
import { clean, dedupe, readDesk } from '../../src/modules/expert-library/desk.js';
import { assignLead } from '../../src/modules/expert-library/leadRoles.js';

const WS = '00000000-0000-4000-8000-000000000009';

it('主理人按分工关键词指派，负责人加权，无命中时为空', () => {
  const ids = ['e13-03', 'bank-11', 'bank-10'];
  expect(assignLead('网贷业务监管趋严的风险', ids)).toEqual({ id: 'e13-03', reason: '命中「风险」「监管」' });
  expect(assignLead('是否接受银联围标', ids)?.id).toBe('bank-11');
  expect(assignLead('信用卡贴息收官', ids, { id: 'bank-10', reason: '日报负责人' })).toEqual({ id: 'bank-10', reason: '日报负责人' });
  expect(assignLead('完全无关的话题', ids)).toBeNull();
  expect(assignLead('风险', ['not-configured'])).toBeNull();
});

it('去重按全文相似度，标题不同内容相同只留一条；清理分析稿内部编号', () => {
  const rows = [
    { t: '是否接受银联的合作/围标方案：说话人2转述银联合作提议并认为也还行，说话人1明确拒绝围标' },
    { t: '是否接受银联「全部底座+双渠道」合作模式：说话人2转述银联提议并认为也还行，说话人1明确拒绝围标' },
    { t: '拓客数量KPI vs 高价值客群方向' },
  ];
  expect(dedupe(rows, r => r.t).map(r => r.t.slice(0, 6))).toEqual(['是否接受银联', '拓客数量KP']);
  expect(clean('见 analysis.tension T2：p1点名科技板块')).toBe('p1点名科技板块');
  expect(clean('  正常文本 ')).toBe('正常文本');
});

it('总览只查当前工作区，按日报负责人指派，缺少研究产品时返回 null', async () => {
  const calls: Array<[string, unknown[]]> = [];
  const db = { query: async (sql: string, params: unknown[] = []) => {
    calls.push([sql, params]);
    if (sql.includes('FROM expert_profiles')) return { rows: [
      { expert_id: 'bank-10', name: '一一', domain: ['银行零售信贷'], dm: { pack: { initials: '一' }, reviewDimensions: ['口径一致性', { name: '证据纪律' }, '[object Object]'] },
        persona: { bias: ['偏好结构化'] }, signature_phrases: ['先确认问题'] },
      { expert_id: 'e13-03', name: '风控守门员', domain: ['银行战略'], dm: { profile: { title: '风控守门员' } }, persona: {}, signature_phrases: [] },
    ] };
    if (sql.includes('FROM mn_open_questions q')) return { rows: [{ text: '见 analysis.q T1：信用卡还是借记卡？', times_raised: 2, status: 'chronic', meeting: '会A', meeting_id: 'mA' }] };
    if (sql.includes('FROM mn_risks')) return { rows: [{ text: '网贷监管趋严', severity: 'critical', action_taken: false }] };
    if (sql.includes('FROM mn_discussions d')) return { rows: [
      { id: 'd1', topic: '要不要冲刺', source_kind: 'note', source_origin: '日报', meeting_id: null, meeting: null, lead_expert_id: 'bank-10',
        state: 'done', synthesis: '### 结论\n设上限', created_at: new Date('2026-12-14T08:00:00Z'), names: ['一一', null] },
    ] };
    if (sql.includes('FROM mn_asks k')) return { rows: [
      { meeting_id: 'm1', question: '饭卡能不能做？', focus_title: null, respondent_kind: 'expert', respondent_ref: 'bank-10', respondent_name: '一一', simulated: false, answer: '先算成本', meeting: '会C' },
      { meeting_id: 'm1', question: '饭卡能不能做？', focus_title: '张力 T1', respondent_kind: 'meeting', respondent_ref: null, respondent_name: '本会', simulated: false, answer: '会上倾向先试点', meeting: '会C' },
      { meeting_id: 'm2', question: '网贷监管怎么看？', focus_title: null, respondent_kind: 'participant', respondent_ref: '说话人2', respondent_name: '老王', simulated: true, answer: '收紧', meeting: '会D' },
    ] };
    if (sql.includes('FROM mn_counterfactuals c')) return { rows: [{ rejected_path: '返佣固定', tracking_note: '检验：若高于 2.7% 说明上限失守', due: new Date('2026-06-25T00:00:00Z'), meeting: '会B' }] };
    if (sql.includes('count(*)::int')) return { rows: [{ open_questions: 1, overdue_paths: 0, key_assumptions: 0 }] };
    if (sql.includes('FROM research_runs')) return { rows: [{ kind: 'daily', issue_date: new Date('2026-12-13T00:00:00Z'), owner: '一一',
      result: { date: '2026-12-13', insights: [{ text: '贴息收官，信用卡冲刺' }, { text: '' }], gaps: ['经营数据待核验'] } }] };
    return { rows: [] };
  } };
  const d = await readDesk(db, WS);
  expect(calls.every(([, p]) => p[0] === WS)).toBe(true);
  expect(d.roster.map(r => [r.initials, r.title, r.dims])).toEqual([['一', '', ['口径一致性', '证据纪律']], ['风', '', []]]);
  expect(d.meeting.find(m => m.kind === 'question')).toMatchObject({ title: '信用卡还是借记卡？', meetingId: 'mA', lead: { id: 'bank-10' } });
  expect(d.discussions).toEqual([{ id: 'd1', topic: '要不要冲刺', origin: '日报', meeting: null, meetingId: null, lead: 'bank-10',
    state: 'done', synthesis: '### 结论\n设上限', names: ['一一'], date: '2026-12-14' }]);
  expect(calls.find(([sql]) => sql.includes('FROM mn_asks k'))?.[0]).toContain('discussion_id IS NULL');
  expect(d.meeting.find(m => m.kind === 'risk')?.lead?.id).toBe('e13-03');
  expect(d.daily?.insights).toHaveLength(1);
  expect(d.daily?.insights[0].lead).toEqual({ id: 'bank-10', reason: '日报负责人' });
  expect(d.review.paths[0]).toMatchObject({ rejectedPath: '返佣固定', check: '若高于 2.7% 说明上限失守', meeting: '会B' });
  expect(d.asks.map(a => [a.title, a.meetingId, a.lead])).toEqual([
    ['饭卡能不能做？', 'm1', { id: 'bank-10', reason: '回答过此问' }],
    ['网贷监管怎么看？', 'm2', { id: 'e13-03', reason: '命中「监管」「网贷」' }],
  ]);
  expect(d.asks[0]).toMatchObject({ detail: '会上倾向先试点', meta: '围绕「张力 T1」' });
  expect(d.asks[0].answers?.map(a => a.name)).toEqual(['本会', '一一']);
  expect(d.asks[1].answers?.[0].simulated).toBe(true);
  expect(d.research).toBeNull();
});
