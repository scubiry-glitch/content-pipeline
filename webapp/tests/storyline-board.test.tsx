import { it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { boardLink, BoardContent, type BoardData } from '../src/apps/knowledge/StorylineBoard';
it('双入口保留线、范围、来源和日期，未选范围时返回全库', () => {
  const params = new URLSearchParams('scopeId=p&source=meeting_signal&since=2026-01-01&line=route%3Aa');
  const link = boardLink('meeting', params, 'route:a');
  expect(link).toContain('/meeting/scopes?');
  for (const [k, v] of params) expect(new URL(link, 'https://test/').searchParams.get(k)).toBe(v);
  expect(boardLink('knowledge', params, 'k')).toContain('/kb/storylines?');
});
it('未归线风险和空态可见，有来源时直达原文', () => {
  const data: BoardData = {
    version: 'abc',
    total: 0,
    items: [],
    totals: { sources: 1, actions: 0, assigned: 0 },
    unassigned: [{ id: 'r', kind: 'risk', text: '账号异常', meetingId: 'm', anchors: [12] }],
  };
  const html = renderToStaticMarkup(
    <MemoryRouter>
      <BoardContent data={data} />
    </MemoryRouter>,
  );
  expect(html).toContain('账号异常');
  expect(html).toContain('turn=12');
  expect(html).toContain('未归线');
  expect(html).toContain('尚未形成故事线');
});

it('规划跳转校验版本并保留项目与账本引用', async () => {
  const { planningEvidenceLink } = await import('../src/apps/ceo/planning/planningEvidenceLink');
  const url = new URL(
    planningEvidenceLink('old', 'p', { lineId: 'line:x', version: 'v1', ledgerIds: ['commitment:c'] }),
    'https://test/',
  );
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    view: 'execution',
    scopeId: 'p',
    line: 'line:x',
    version: 'v1',
    ledger: 'commitment:c',
  });
});

it('主体角色按日期展示，连续同一角色只保留首次变化并链接原会', () => {
  const data: BoardData = {
    version: '1',
    total: 0,
    items: [],
    unassigned: [],
    totals: { sources: 0, actions: 0, assigned: 0 },
    profiles: [
      {
        id: 's',
        name: '青屿',
        history: ['意向方', '执行方', '执行方'].map((role, i) => ({
          role,
          date: '2026-01-0' + (i + 1),
          meetingId: 'm' + i,
          projects: ['星港项目'],
          matched: '青社',
        })),
      },
    ],
  };
  const html = renderToStaticMarkup(
    <MemoryRouter>
      <BoardContent data={data} />
    </MemoryRouter>,
  );
  expect(html).toContain('青屿');
  expect(html).toContain('意向方');
  expect(html.match(/执行方/g)).toHaveLength(1);
  expect(html).toContain('2026-01-02');
  expect(html).toContain('星港项目');
});

it('未归线承诺区分账本关系和待核对线索，不重复提醒', () => {
  const data: BoardData = {
    total: 0,
    items: [],
    version: '1',
    totals: { assigned: 0, actions: 2, sources: 3 },
    unassigned: [
      { kind: 'decision', id: 'd', text: '阶段验收' },
      { kind: 'commitment', id: 'c', text: '交付复核' },
      { kind: 'commitment', id: 's', text: '反馈结果' },
    ],
    followUps: [
      {
        decisionId: 'd',
        actions: [
          { id: 'c', basis: 'implements' },
          { id: 's', basis: 'agenda' },
        ],
      },
    ],
  };
  const html = renderToStaticMarkup(
    <MemoryRouter>
      <BoardContent data={data} />
    </MemoryRouter>,
  );
  expect(html).toContain('已关联');
  expect(html).toContain('同一议程，待核对');
  expect(html).not.toContain('未归线的风险、问题与行动');
});

it('主线突出多证据子议题，独立证据可展开追溯', () => {
  const fact = (kind: string, id: string, text: string) => {
    const f = { kind, id, text, meetingId: 'm', anchors: [9] };
    return { ...f, sources: [f] };
  };
  const data: BoardData = {
    version: '1',
    total: 1,
    unassigned: [],
    totals: { assigned: 3, sources: 3, actions: 0 },
    items: [
      {
        key: 'a',
        lineId: 'line:a',
        label: '采购',
        version: '1',
        meetingCount: 1,
        sourceCount: 3,
        stalled: false,
        current: [],
        attention: [],
        changes: [],
        issues: [
          {
            key: 'a',
            label: '设备移交',
            facts: [fact('decision', 'd', '明天交付'), fact('assumption', 'a', '验收完成')],
          },
          { key: 'b', label: '预算', facts: [fact('question', 'q', '何时付款')] },
        ],
      },
    ],
  };
  const html = renderToStaticMarkup(
    <MemoryRouter>
      <BoardContent data={data} />
    </MemoryRouter>,
  );
  expect(html).toContain('决策子议题（1）');
  expect(html).toContain('设备移交');
  expect(html).toContain('其他证据（1）');
  expect(html).toContain('何时付款');
  expect(html).toContain('turn=9');
});
