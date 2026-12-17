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

it('跨会演变按日期呈现被替代、复述与当前决议，保留未知时间的证据', () => {
  const source = (id: string, at: string, text: string) => ({
    id,
    kind: 'decision',
    text,
    at,
    meetingId: id,
    anchors: [4],
  });
  const old = source('a', '2026-01-01', '按周付'),
    repeat = source('b', '2026-01-10', '按周付'),
    active = source('c', '2026-02-01', '按月付');
  const risk = { id: 'r', kind: 'risk', text: '待核对成本' };
  const data: BoardData = {
    version: 'v',
    total: 1,
    totals: { assigned: 4, sources: 4, actions: 0 },
    unassigned: [],
    items: [
      {
        key: 'l',
        lineId: 'l',
        label: '采购',
        version: 'v',
        meetingCount: 3,
        sourceCount: 4,
        stalled: false,
        current: [],
        attention: [],
        changes: [],
        issues: [
          {
            key: 'k',
            label: '付款周期',
            evolution: { meetingCount: 3, currentIds: ['c'], replacedIds: ['a'] },
            facts: [
              { ...active, sources: [active] },
              { ...old, sources: [old, repeat] },
              { ...risk, sources: [risk] },
            ],
          },
        ],
      },
    ],
  };
  const html = renderToStaticMarkup(
    <MemoryRouter>
      <BoardContent data={data} />
    </MemoryRouter>,
  );
  expect(html).toContain('跨 3 场会议');
  expect(html).toMatch(/已被替代.*复述.*当前有效.*时间未标注.*待核对成本/);
  expect(html.match(/turn=4/g)).toHaveLength(3);
});

it('旧子议题链接定位到仍可见的决策，失效链接不能按标题猜测', () => {
  const d = { id: 'd', kind: 'decision', text: '调整交付地点' };
  const data: BoardData = {
    version: '1',
    total: 1,
    unassigned: [],
    totals: { assigned: 1, sources: 1, actions: 0 },
    items: [
      {
        key: 'a',
        lineId: 'line:a',
        label: '采购',
        version: '1',
        meetingCount: 1,
        sourceCount: 1,
        stalled: false,
        current: [],
        attention: [],
        changes: [],
        issues: [
          {
            key: 'k',
            issueId: 'issue:current',
            issueAliases: ['issue:past'],
            label: '设备移交',
            facts: [{ ...d, sources: [d] }],
          },
        ],
      },
    ],
  };
  const render = (id: string) =>
    renderToStaticMarkup(
      <MemoryRouter initialEntries={['/kb/storylines?line=line:a&scopeId=p&issue=' + id]}>
        <BoardContent data={data} />
      </MemoryRouter>,
    );
  const html = render('issue:past');
  expect(html).toMatch(/<details[^>]*open[^>]*><summary>设备移交/);
  expect(html).toContain('issue=issue%3Acurrent');
  expect(html).toContain('scopeId=p');
  expect(render('issue:missing')).toContain('当前范围内无法定位该子议题');
});

it('跨会决策显示分支、汇合及原文入口，不显示缺失端点',()=>{
  const facts=['启用东库','更换探头','调整保险','联动验收'].map((text,i)=>{
    const item={id:String(i),kind:'decision',text,meetingId:'meeting'+i,anchors:[i+1]};
    return {...item,sources:[item]};
  });
  const data:BoardData={total:1,version:'v',totals:{sources:4,assigned:4,actions:0},unassigned:[],items:[{
    key:'k',label:'东库',lineId:'l',meetingCount:4,sourceCount:4,version:'v',stalled:false,
    current:[],attention:[],changes:[],issues:[{key:'i',label:'东库',facts}],
    decisionLinks:[['1','0'],['2','0'],['3','1'],['3','2'],['hidden','1']].map(([id,priorId])=>({id,priorId,rel:'based_on' as const})),
  }]};
  const html=renderToStaticMarkup(<MemoryRouter><BoardContent data={data}/></MemoryRouter>);
  expect(html).toContain('跨会决策关系（4）');
  expect(html).toContain('分支');
  expect(html).toContain('汇合');
  expect(html).not.toContain('hidden');
});

it('G2 · 待核对组合保留原话、标明依据，不能伪造归线或显示不完整组合', () => {
  const data: BoardData = {
    total: 0, items: [], version: '1', totals: { assigned: 0, actions: 0, sources: 2 },
    unassigned: [
      { id: 'x', kind: 'question', text: '可否提货？', meetingId: 'm1' },
      { id: 'y', kind: 'decision', text: '下周出库', meetingId: 'm2' },
    ],
    reviewIssues: [{ key: 'g', sources: ['question:x','decision:y'], basis: ['relation'], meetingCount: 2 }],
  };
  const render = () => renderToStaticMarkup(<MemoryRouter><BoardContent data={data}/></MemoryRouter>);
  const html = render();
  expect(html).toContain('待核对议题');
  expect(html).toContain('已生效关系');
  expect(html).toContain('0 / 2 条证据已归线');
  expect(html).toContain('下周出库');
  data.unassigned.pop();
  expect(render()).not.toContain('待核对议题');
});

it('G2 · 两端都展示跨会非决策议题，标明语义依据并保留各自原文', () => {
  const facts = ['首批何时装车？', '车队几点来提货？'].map((text,i) => {
    const q={id:String(i),kind:'question',text,meetingId:'m'+i};
    return {...q,sources:[q]};
  });
  const data: BoardData = { version: 'v', total: 1, totals: {assigned: 2, actions: 0, sources: 2},
    unassigned: [], items: [{key: 'k',lineId: 'L',label:'提货',version:'v',meetingCount:2,sourceCount:2,stalled:false,
      attention:[],current:[],changes:[],issues:[{key:'i',label:'车辆到达时间',facts,basis:['semantic']}]}]};
  for(const view of ['knowledge','meeting'] as const){
    const html=renderToStaticMarkup(<MemoryRouter><BoardContent data={data} view={view}/></MemoryRouter>);
    expect(html).toContain('跨 2 场会议');
    expect(html).toContain('语义相近且有共同业务词');
    expect(html).toContain('首批何时装车');
    expect(html).toContain('车队几点来提货');
    expect(html).not.toContain('决策子议题');
  }
});

it('G3/G4 · 双端摘要回查汇报会与原行动，待核验不写成已完成，缺失端点不显示关系', () => {
  const d = { kind: 'decision', id: 'd', text: '同意分期', meetingId: 'm1', anchors: [1] };
  const c = {
    kind: 'commitment',
    id: 'c',
    text: '签署补充合同',
    meetingId: 'm1',
    owner: '陈工',
    due: '2026-06-01',
    anchors: [3],
  };
  const event = {
    rel: 'progresses',
    to: 'commitment:c',
    meetingId: 'm2',
    turn: 8,
    at: '2026-05-01',
    status: 'active' as const,
    cross: true,
  };
  const brief = {
    current: ['decision:d'],
    blockers: [],
    next: ['commitment:c'],
    latest: event,
    context: [],
    events: [
      event,
      { ...event, status: 'proposed' as const, rel: 'completes' },
      { ...event, from: 'decision:hidden', rel: 'caused_by', status: 'clue' as const },
    ],
  };
  const data: BoardData = {
    version: 'v',
    total: 1,
    unassigned: [],
    totals: { assigned: 2, sources: 2, actions: 1 },
    items: [
      {
        key: 'k',
        lineId: 'l',
        label: '回款',
        version: 'v',
        meetingCount: 1,
        sourceCount: 2,
        stalled: false,
        current: [],
        attention: [],
        changes: [],
        brief,
        issues: [{ key: 'i', label: '付款条件', brief, facts: [d, c].map((f) => ({ ...f, sources: [f] })) }],
      },
    ],
  };
  for (const view of ['knowledge', 'meeting'] as const) {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <BoardContent data={data} view={view} />
      </MemoryRouter>,
    );
    for (const label of [
      '管理摘要',
      '当前结论',
      '最新变化',
      '阻塞与风险',
      '下一步',
      '陈工',
      '2026-06-01',
      '汇报进展',
      '待核验',
      'turn=8',
      'turn=3',
      '子议题摘要',
    ])
      expect(html).toContain(label);
    expect(html).not.toContain('已完成');
    expect(html).not.toContain('因果');
  }
});
