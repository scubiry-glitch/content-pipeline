import { act, create } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { LayoutCadence } from './LayoutCadence';
import { LayoutCommand } from './LayoutCommand';
import { LayoutDossier, type PortalLayoutProps } from './LayoutDossier';
import { LayoutSpine } from './LayoutSpine';

const navigate = vi.hoisted(() => vi.fn());
vi.mock('react-router-dom', async original => ({ ...await original<object>(), useNavigate: () => navigate }));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ currentWorkspace: null }) }));

const props: PortalLayoutProps = {
  activeTasksCount: 0, totalTasksCount: 0, displayName: '', greeting: '', dateStamp: '', dateStampCn: '',
  weekNo: 1, defaultAct: 'morning', onOpenCommand: vi.fn(),
  briefing: {
    loading: false, meetingsTotal: 0, recentMeetings: [], recentSignals: [], recentDocumentsTotal: null,
    commitmentsTotal: 7, commitmentsDueThisWeek: 2, openQuestionsTotal: null, longUnresolvedQuestions: null,
    newJudgmentsTotal: null, factsTotal: null, entitiesTotal: null, ceoDirtyItems: [], ceoDirtyRooms: [],
    proposedRelations: [], activeRelations: [], latestRunLabel: null,
  },
};

it.each([
  ['案头', LayoutDossier, 'pd-brief-item', 'pd-room'],
  ['指挥台', LayoutCommand, 'pc-gauge', 'pc-chip'],
  ['三幕剧场', LayoutCadence, 'pk-card', 'pk-btn-line'],
  ['时间复利星轨', LayoutSpine, 'ps-node-ledger', ''],
] as const)('%s 的本周到期与全部承诺入口保留用户选择', (_, Layout, cardClass, buttonClass) => {
  let root: ReturnType<typeof create>;
  const card = () => root.root.findAll(node => node.props.className?.split(' ').includes(cardClass))[0];
  try {
    act(() => { root = create(<Layout {...props} />); });
    act(() => card().props.onClick());
    expect(navigate).toHaveBeenLastCalledWith('/meeting/today?followUp=due');
    if (buttonClass) {
      const all = root.root.findAllByType('button').find(node =>
        node.props.className?.split(' ').includes(buttonClass) &&
        node.findAll(child => child.children.some(c => typeof c === 'string' && c.includes('全部承诺'))).length);
      expect(all).toBeDefined();
      act(() => all!.props.onClick());
      expect(navigate).toHaveBeenLastCalledWith('/meeting/axes/people?tab=commitments');
    }
    act(() => root.update(<Layout {...props} briefing={{ ...props.briefing, commitmentsDueThisWeek: 0 }} />));
    act(() => card().props.onClick());
    expect(navigate).toHaveBeenLastCalledWith('/meeting/axes/people?tab=commitments');
    expect(JSON.stringify(root.toJSON())).not.toMatch(/执行账本|项目与承诺轴|项目轴核销/);
  } finally {
    act(() => root?.unmount());
    navigate.mockClear();
  }
});

it('案头使用原生操作入口，缺少数据时不显示已同步或已隔离的保证', () => {
  const briefing = { ...props.briefing, commitmentsTotal: null, commitmentsDueThisWeek: null };
  const root = create(<LayoutDossier {...props} briefing={briefing} />);
  const entries = root.root.findAllByProps({ className: 'pd-brief-item' });
  expect(entries[0].type).toBe('button');
  expect(JSON.stringify(root.toJSON())).not.toMatch(/已同步|RLS 租户隔离|案头清朗/);
  root.unmount();
});
