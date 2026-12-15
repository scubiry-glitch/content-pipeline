import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MeetingShell } from '../src/apps/meeting/MeetingShell';
import { PersonDossierPage } from '../src/apps/meeting/person/PersonDossierPage';

const get = vi.hoisted(() => vi.fn());
const getPerson = vi.hoisted(() => vi.fn());
vi.mock('../src/apps/meeting/v1Api', () => ({ meetingV1Api: { getPersonDossier: get } }));
vi.mock('../src/api/meetingNotes', () => ({ meetingNotesApi: { getPerson } }));
vi.mock('../src/components/WorkspacePill', () => ({ WorkspacePill: () => null }));

const profile = {
  person: { id: 'p', name: '林舒远', role: '负责人', org: '示例工作室', aliases: ['小林', '林老师'] },
  identityEvidence: {
    facts: [{ field: '单位', value: '示例工作室', state: 'verified',
      sources: [{ meetingId: 'origin', title: '项目会', excerpts: [] }] }],
    attendance: [],
  },
  reliability: { sampleN: 4 }, commitments: { summary: {}, items: [] }, topics: [], stanceEvolution: [],
  roleDistribution: [], decisions: [], judgments: [], questions: [], silences: [], meetings: [],
  meta: { source: 'staged', freshness: null, display_state: 'ok', proposed_relation_count: 0 },
};
let root: ReactTestRenderer;
async function mount(search = '', mobile = false) {
  vi.stubGlobal('window', { matchMedia: () => ({ matches: mobile, addEventListener() {}, removeEventListener() {} }) });
  await act(async () => {
    root = create(<MemoryRouter initialEntries={['/meeting/people/p' + search]}>
      <Routes>
        <Route path="/meeting" element={<MeetingShell />}>
          <Route path="people/:id" element={<PersonDossierPage />} />
        </Route>
      </Routes>
    </MemoryRouter>);
  });
}
const text = () => JSON.stringify(root.toJSON());
const button = (label: string) => root.root.findAllByType('button').find(b => b.children.includes(label))!;
const backLinks = () => root.root.findAllByType('a').filter(a => a.props['aria-label'] === '返回人物轴');
const details = () => root.root.findAllByType('button').find(b => b.props['aria-controls'] === 'person-dossier-details')!;
beforeEach(() => {
  get.mockReset().mockResolvedValue(profile);
  getPerson.mockReset().mockResolvedValue({ id: 'p', metadata: {} });
});
afterEach(() => {
  act(() => root?.unmount());
  vi.unstubAllGlobals();
});

it.each([false, true])('档案页只保留一处返回导航，手机保留菜单，长别名与来源按需展开（手机 %s）', async mobile => {
  await mount('', mobile);
  expect(backLinks()).toHaveLength(1);
  expect(root.root.findAllByProps({ title: '打开导航' })).toHaveLength(mobile ? 1 : 0);
  expect(root.root.findByType('h1').children).toEqual(['林舒远']);
  expect(text()).not.toMatch(/林老师|Staged|sample_n/);
  expect(details().props['aria-expanded']).toBe(false);
  await act(async () => details().props.onClick());
  expect(text()).toContain('林老师');
  expect(text()).toContain('Staged');
  expect(text()).toContain('/meeting/origin/c?tab=transcript');
  expect(get).toHaveBeenCalledTimes(1);
  expect(button('全部记录').props['aria-pressed']).toBe(true);
  expect(button('当前分组')).toBeUndefined();
  expect(button('本场会议')).toBeUndefined();
});

it('来自分组和会议的档案保留四个筛选，返回人物轴时保留分组', async () => {
  await mount('?scopeId=project-2&meetingId=m1', true);
  expect(backLinks()[0].props.href).toMatch(/axes\/people\?.*scopeId=project-2/);
  expect(button('本场会议').props['aria-pressed']).toBe(true);
  expect(get).toHaveBeenLastCalledWith('p', { meetingId: 'm1', scopeId: null, days: null });
  await act(async () => button('当前分组').props.onClick());
  expect(get).toHaveBeenLastCalledWith('p', { meetingId: null, scopeId: 'project-2', days: null });
  await act(async () => button('近 30 天').props.onClick());
  expect(get).toHaveBeenLastCalledWith('p', { meetingId: null, scopeId: null, days: 30 });
  expect(button('近 30 天').props['aria-pressed']).toBe(true);
});

it('收起时仍显示身份依据变化和待复核关系，展开状态不把姓名挤在同一行', async () => {
  get.mockResolvedValue({ ...profile, meta: { ...profile.meta, proposed_relation_count: 3 },
    identityEvidence: { facts: [{ ...profile.identityEvidence.facts[0], state: 'needs_review' }], attendance: [] } });
  await mount('', true);
  expect(text()).toContain('身份待复核');
  const status = root.root.findByProps({ 'data-testid': 'view-meta-bar' });
  expect(status.type).toBe('button');
  await act(async () => status.props.onClick());
  expect(root.root.findByProps({ 'data-testid': 'view-meta-bar' }).type).toBe('div');
  expect(root.root.findByType('h1').children).toEqual(['林舒远']);
});

it('加载失败时仍可从统一页头回到原人物轴分组', async () => {
  get.mockRejectedValueOnce(new Error('档案暂不可用'));
  await mount('?scopeId=s');
  expect(text()).toContain('档案暂不可用');
  expect(backLinks()).toHaveLength(1);
  expect(backLinks()[0].props.href).toContain('scopeId=s');
});

it('快速切换范围时旧请求不覆盖当前选中范围', async () => {
  let resolveOlder!: (result: typeof profile) => void;
  await mount();
  get.mockReturnValueOnce(new Promise(resolve => { resolveOlder = resolve; }));
  await act(async () => button('近 30 天').props.onClick());
  await act(async () => button('全部记录').props.onClick());
  await act(async () => resolveOlder({ ...profile, topics: [{ topic: '旧范围的议题' }] }));
  expect(text()).not.toContain('旧范围的议题');
  expect(button('全部记录').props['aria-pressed']).toBe(true);
});

it('缺少别名和身份依据时仍可查看资料来源，不展示空的详情区', async () => {
  get.mockResolvedValue({ ...profile, person: { ...profile.person, aliases: [] }, identityEvidence: undefined });
  await mount();
  expect(text()).toContain('数据来源');
  await act(async () => details().props.onClick());
  expect(text()).toContain('Staged');
  expect(text()).not.toContain('身份依据');
});

it('已关联专家档案时，展示直达专家详情页的快捷入口', async () => {
  getPerson.mockResolvedValue({
    id: 'p',
    metadata: {
      expert_export: {
        expert_id: 'E07-li-yingxin',
        domainCode: 'E07',
        level: 'domain',
        exportedAt: '2026-12-15T06:41:49.357Z',
      },
    },
  });
  await mount();
  const expertLinks = root.root.findAllByType('a').filter((a) => a.props.href === '/expert-admin/E07-li-yingxin');
  expect(expertLinks.length).toBeGreaterThanOrEqual(2);
  expect(text()).toContain('进入专家页面');
});
