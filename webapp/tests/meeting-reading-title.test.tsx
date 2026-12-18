import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { MeetingDetailShell } from '../src/prototype/meeting/MeetingDetailShell';
import { VariantEditorial } from '../src/prototype/meeting/VariantEditorial';

const title = '2026-11-23 产品交付范围与优先级（逐字稿）';
vi.mock('../src/shared/useIsMobile', () => ({ useIsMobile: () => true }));
vi.mock('../src/api/meetingNotes', () => ({ meetingNotesApi: {
  getMeetingDetail: async (meetingId: string) => ({ analysis: {
    meetingId, title, date: '2026-11-23', participants: [{ name: '甲' }, { name: '乙' }],
    sameAs: { canonicalMeetingId: 'other', canonicalTitle: '另一份逐字稿' },
  } }),
  getMeetingHealth: async () => null,
  getParticipantsReview: async () => ({ items: [] }),
  getMeetingPersonNames: async () => ({}),
} }));
vi.mock('../src/apps/meeting/ask/MeetingAskProvider', () => ({ MeetingAskProvider: ({ children }: React.PropsWithChildren) => children }));
vi.mock('../src/apps/meeting/topics/TopicBriefsView', () => ({ TopicBriefsView: () => null }));
vi.mock('../src/shared/moments/MomentDeck', () => ({ MomentDeck: () => null }));

it('移动阅读页仅展示一个完整可编辑标题，保留人数和同场资料入口', async () => {
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(<MemoryRouter initialEntries={['/meeting/00000000-0000-4000-8000-000000000088/a']}>
      <Routes><Route path="/meeting/:id" element={<MeetingDetailShell />}>
        <Route path="a" element={<VariantEditorial />} />
      </Route></Routes>
    </MemoryRouter>);
  });
  const text = view.root.findAll(n => typeof n.type === 'string').flatMap(n => n.children.filter(c => typeof c === 'string')).join('');
  expect(text.split(title)).toHaveLength(2);
  expect(text.split('2026-11-23')).toHaveLength(2);
  expect(text).toContain('2 人参会');
  expect(view.root.findByProps({ href: '/meeting/other/a' })).toBeTruthy();
  const button = view.root.findAllByType('button').find(b => b.props.title?.includes('点击编辑会议名称'))!;
  act(() => button.props.onClick());
  expect(view.root.findByType('input').props.value).toBe(title);
  act(() => view.unmount());
});
