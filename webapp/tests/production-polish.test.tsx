import { describe, expect, it, vi } from 'vitest';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { ExpertLibrary } from '../src/pages/ExpertLibrary';
import { ExpertChat } from '../src/pages/ExpertChat';
import { Tasks } from '../src/pages/Tasks';

vi.mock('../src/services/expertService', () => ({}));
vi.mock('../src/api/client', () => ({ expertLibraryApi: {} }));
vi.mock('../src/components/DomainCascadeSelect', () => ({
  DomainCascadeSelect: () => null, selectionToCode: () => null,
}));
vi.mock('../src/hooks/useExpertApi', () => {
  const experts = [{ id: 'e', name: '陆明', domainCode: 'E01.01', domainName: '经济', level: 'domain',
    profile: { title: '研究员', personality: '审慎' }, philosophy: { core: ['实践'] }, totalReviews: 0, acceptanceRate: 0 }];
  return { useExperts: () => ({ experts, isLoading: false }) };
});
vi.mock('../src/components/ConfirmModal', () => ({ ConfirmModal: () => null }));
vi.mock('../src/components/CreateTaskModal', () => ({ CreateTaskModal: () => null }));
vi.mock('../src/components/ExportButton', () => ({
  ExportButton: ({ data }: { data: unknown[] }) => <span data-export={data.length} />,
}));
vi.mock('../src/contexts/TasksContext', () => {
  const tasks = [false, true].map((is_hidden, id) => ({
    id: String(id), topic: '任务' + id, created_at: '2026-01-01', status: 'pending', is_hidden,
  }));
  return { useTasks: () => ({ tasks }) };
});
vi.mock('../src/contexts/SettingsContext', () => ({
  useSettings: () => ({ settings: { defaultFilter: 'all' } }),
  TASK_STATUS_FILTERS: [{ key: 'all', label: '全部任务' }, { key: 'pending', label: '待处理' }],
}));
vi.mock('../src/utils/priority', () => ({
  calculatePriority: () => ({ level: 'low' }), getPriorityStyle: () => ({ label: '低' }),
}));

function render(page: React.ReactNode) {
  let tree!: ReactTestRenderer;
  act(() => { tree = create(<MemoryRouter initialEntries={['/tasks']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>{page}</MemoryRouter>); });
  return tree.root;
}

describe('专家和任务工作台', () => {
  it('专家档案可键盘打开，搜索无结果后可清空筛选', () => {
    const root = render(<ExpertLibrary />);
    expect(root.findByType('h1').children).toEqual(['专家库']);
    const profile = () => root.findAllByProps({ 'aria-label': '查看陆明的档案' });
    expect(profile()[0].type).toBe('button');
    act(() => root.findByProps({ 'aria-label': '搜索专家' }).props.onChange({ target: { value: '未知专家' } }));
    expect(profile()).toHaveLength(0);
    act(() => root.findByProps({ 'aria-label': '清空专家筛选' }).props.onClick());
    expect(profile()).toHaveLength(1);
  });
  it('对话页可通过键盘选中专家，并显示当前选择', () => {
    const root = render(<ExpertChat />);
    const item = root.findByProps({ 'aria-label': '与陆明对话' });
    expect(item.type).toBe('button');
    expect(item.props['aria-pressed']).toBe(true);
  });
  it('一级领域筛选包含该领域的子类专家', () => {
    const root = render(<ExpertLibrary />);
    const toggle = root.findAllByType('button').find(node => node.children.includes('宏观经济'))!;
    act(() => toggle.props.onClick());
    expect(root.findAllByProps({ 'aria-label': '查看陆明的档案' })).toHaveLength(1);
  });
  it('任务状态计数和导出均排除隐藏任务', () => {
    const root = render(<Tasks />);
    expect(root.findByProps({ 'aria-label': '全部任务 1' }).props['aria-pressed']).toBe(true);
    expect(root.findAllByProps({ 'data-export': 1 })).toHaveLength(1);
  });
  it('优先级筛选无结果时仍能切换回全部', () => {
    const root = render(<Tasks />);
    const select = () => root.findByProps({ 'aria-label': '任务优先级' });
    act(() => select().props.onChange({ target: { value: 'urgent' } }));
    expect(select().props.value).toBe('urgent');
    expect(root.findAllByType('h3')).toHaveLength(0);
    expect(root.findAllByProps({ 'data-export': 0 })).toHaveLength(1);
    act(() => select().props.onChange({ target: { value: 'all' } }));
    expect(root.findAllByType('h3')).toHaveLength(1);
  });
});
