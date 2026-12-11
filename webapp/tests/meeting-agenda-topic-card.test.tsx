import React from 'react';
import { afterEach, expect, it } from 'vitest';
import { act, create } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { TopicBriefCard } from '../src/apps/meeting/topics/TopicBriefCard';
import type { TopicBrief } from '../src/apps/meeting/v1Api';

// ADR-007 G6.1 · 议程项卡片：计数只显示非零项；显式立场、事实陈述人、张力、未署名观点都渲染；空区块隐藏
const meetingId = '11111111-1111-4111-8111-111111111111';
const agenda = {
  id: 'agenda-a1', kind: 'agenda', agendaItemId: 'a1', minor: false,
  title: '上海分行线下返佣', summary: '2 条立场 · 1 处张力', tags: [], decisions: [], openQuestions: [], risks: [],
  anchors: [9], unownedCount: 0, proposedRelationCount: 0, meta: {}, hasTension: true, needsReview: false, hasChronicQuestion: false,
  backgroundFacts: [{ id: 'k1', text: '分行已有直客团队', kind: 'fact', anchors: [8], speakerName: '上海分行' }],
  stances: [
    { personId: null, name: '上海分行', stance: 'proposal', claims: [], concerns: [], openQuestions: [], progress: [],
      statements: [{ id: 's1', text: '易鑫获客、分行直客后返佣', stance: 'proposal', reported: false, anchors: [9] }] },
    { personId: null, name: '易鑫', stance: 'oppose', claims: [], concerns: [], openQuestions: [], progress: [],
      statements: [{ id: 's2', text: '总部不建议线下返佣', stance: 'oppose', reported: true, anchors: [9] }] },
  ],
  tensions: [{ id: 't1', topic: '线下返佣 vs 总部合规', summary: '分行想返佣，总部要全掌控', intensity: 0.6, parties: ['上海分行', '易鑫'], anchors: [9] }],
  unattributed: [{ id: 'j1', text: '体系内运转才能掌控信息', kind: 'judgment', anchors: [] }],
} as TopicBrief;

let root: ReturnType<typeof create>;
afterEach(() => { if (root) act(() => root.unmount()); });

it('议程项卡片：计数只列非零项，渲染显式立场 / 事实陈述人 / 张力 / 未署名判断，隐藏空区块', () => {
  act(() => { root = create(<MemoryRouter><TopicBriefCard topic={agenda} meetingId={meetingId} defaultExpanded /></MemoryRouter>); });
  const text = JSON.stringify(root.toJSON());
  for (const s of ['立场', '张力', '背景']) expect(text).toContain(s);
  expect(text).not.toContain('"决议"," ","0"');
  expect(text).not.toContain('存在分歧张力'); // 有张力列表时不再只给标记
  expect(text).toContain('提出方案');
  expect(text).toContain('反对 / 质疑');
  expect(text).toContain('（转述）');
  expect(text).toContain('上海分行');
  expect(text).toContain('分行已有直客团队');
  expect(text).toContain('线下返佣 vs 总部合规');
  expect(text).toContain('上海分行 ↔ 易鑫');
  expect(text).toContain('体系内运转才能掌控信息');
  expect(text).not.toContain('决议与执行承接');
  expect(text).not.toContain('未决问题与风险阻塞');
});

it('旧聚类卡保持决议 / 立场 / 未决三项计数与空区块提示', () => {
  const legacy = { ...agenda, kind: undefined, tensions: undefined, unattributed: undefined, stances: [], backgroundFacts: [] } as TopicBrief;
  act(() => { root = create(<MemoryRouter><TopicBriefCard topic={legacy} meetingId={meetingId} defaultExpanded /></MemoryRouter>); });
  const text = JSON.stringify(root.toJSON());
  expect(text).toContain('存在分歧张力');
  expect(text).toContain('决议与执行承接');
  expect(text).toContain('该议题尚未形成明确决议。');
});

// ADR-007 G6.2 · 纪要补充 / 纪要说法不同的标记
it('纪要补充的条目带「纪要补充」，说法矛盾显示差异说明', () => {
  const topic = {
    ...agenda,
    stances: [], tensions: [], unattributed: [],
    backgroundFacts: [{ id: 'k9', text: '平台 200 万服务者', kind: 'fact', anchors: [], fromSummary: true }],
    decisions: [{
      id: 'd9', title: '从原团队带两三人', rationale: null, proposerName: null, proposerPersonId: null, isCurrent: true,
      needsReview: false, reviewReason: null, weakestAssumptionGrade: null, displayState: 'active', proposedRelationCount: 0,
      anchors: [3], meetingId, commitments: [], summaryConflict: { quote: '从云南调两三人', note: '纪要写从云南调人' },
    }],
  } as TopicBrief;
  act(() => { root = create(<MemoryRouter><TopicBriefCard topic={topic} meetingId={meetingId} defaultExpanded /></MemoryRouter>); });
  const text = JSON.stringify(root.toJSON());
  expect(text).toContain('纪要补充');
  expect(text).toContain('纪要写从云南调人');
});
