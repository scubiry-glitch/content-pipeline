import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { act, create } from 'react-test-renderer';
import { it, expect, vi } from 'vitest';
import { PlanningPage } from '../src/apps/ceo/planning/PlanningPage';
vi.mock('../src/apps/ceo/planning/DailyPushSettingsPanel',()=>({DailyPushSettingsPanel:()=>null}));

vi.mock('../src/contexts/AuthContext', () => ({ useAuth: () => ({ currentWorkspace: { id: 'local' } }) }));
vi.mock('../src/apps/ceo/planning/GoalBoardPanel', () => ({ GoalBoardPanel: () => null }));
vi.mock('../src/apps/ceo/planning/OkrCoveragePanel', () => ({ OkrCoveragePanel: () => null }));
vi.mock('../src/apps/ceo/planning/TopicCandidatePanel', () => ({ TopicCandidatePanel: () => null }));
vi.mock('../src/apps/ceo/planning/CommitmentTriagePanel', () => ({ CommitmentTriagePanel: () => null }));

it('规划台加载规则版；点按生成后展示逐项和汇总置信度并保留证据导航', async () => {
  const source = {
    id: 'f',
    sourceKey: 'mn.commitment:x',
    title: '核对样本',
    rationale: '原规则',
    actionHint: '初始动作',
    rank: 1,
    priority: 'P0',
    category: 'follow_up',
    confidentiality: 'public',
    dependencies: [{ id: 'x', type: 'mn.commitment', meetingId: 'meeting', confidentiality: 'public' }],
  };
  const report = {
    schemaVersion: 'ceo.daily_focus.v2',
    memberHash: 'basis',
    headline: '规则汇总',
    method: 'rule',
    confidence: 'medium',
    actions: ['初始动作'],
    items: [{ id: 'f', brief: '原规则', action: '初始动作', confidence: 'medium', method: 'rule' }],
  };
  const bundle = {
    generatedAt: '2026-12-08',
    memberHash: 'basis',
    highestConfidentiality: 'public',
    weeklyReview: {
      weekStart: '2026-12-07',
      weekEnd: '2026-12-13',
      commitmentScorecard: { total: 1 },
      attentionSummary: [],
      nextWeekFocus: [],
    },
    dailyFocus: [source],
    agenda: [],
    basisChangedIds: [],
    meta: { source: 'staged', display_state: 'ok', proposed_relation_count: 0 },
    focusReport: report,
  };
  let posts = 0;
  vi.stubGlobal('fetch', async (input: string, opts: RequestInit) => {
    const u = new URL(input, 'http://local');
    let data: any;
    if (u.pathname.endsWith('/daily-focus')) {
      posts++;
      expect(opts.method).toBe('POST');
      expect(JSON.parse(String(opts.body))).toEqual({ scopeId: 's', workspaceId: 'local' });
      data = {
        ...report,
        method: 'fallback',
        confidence: 'low',
        headline: '回退后的摘要',
        items: [{ ...report.items[0], method: 'fallback', confidence: 'low', brief: '核对回执' }],
      };
    } else data = u.pathname.endsWith('/ceo/planning') ? bundle : { items: [] };
    return new Response(JSON.stringify(data));
  });
  let root!: ReturnType<typeof create>;
  try {
    await act(async () => {
      root = create(
        <MemoryRouter
          future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
          initialEntries={['/ceo?scopeId=s']}
        >
          <PlanningPage />
        </MemoryRouter>,
      );
    });
    expect(posts).toBe(0);
    const button = (t: string) =>
      root.root.findAllByType('button').find((b) => b.children.join('').includes(t));
    await act(async () => button('重新生成焦点简报')!.props.onClick());
    expect(posts).toBe(1);
    const page = JSON.stringify(root.toJSON());
    expect(page).toContain('回退后的摘要');
    expect(page).toContain('规则兜底');
    expect(page).toContain('核对回执');
    expect(button('议题脉络')).toBeTruthy();
  } finally {
    if (root) act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
