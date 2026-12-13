import { it, expect, vi } from 'vitest';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { Dashboard } from '../src/pages/Dashboard';

vi.mock('../src/components/StageConfig', () => ({ StageConfig: () => null }));
vi.mock('../src/components/ExpertInsights', () => ({ ExpertInsights: () => null }));
vi.mock('../src/api/client', () => ({ reportsApi: { getAll: async () => ({ items: [] }) } }));
vi.mock('../src/contexts/TasksContext', () => {
  const created_at = new Date().toISOString();
  const tasks = [
    { id: 'a', status: 'outline_pending', topic: '审核选题', created_at, updated_at: '2021-01-01' },
    { id: 'b', status: 'completed', topic: '以前的文稿', created_at, completed_at: '2021-01-02', updated_at: created_at },
    { id: 'c', status: 'pending', topic: '已隐藏的文稿', created_at, is_hidden: true },
  ];
  return { useTasks: () => ({ tasks }) };
});

it('概览只统计可见任务，用实际创建和完成时间绘制七天趋势', async () => {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><Dashboard /></MemoryRouter>);
  });
  const root = tree.root;
  expect(root.findByType('h1').children).toEqual(['任务概览']);
  expect(root.findAllByType('dt').map(item => item.children.join('')).filter(t => t === '进行中')).toHaveLength(1);
  expect(root.findAllByProps({ 'aria-label': '今天新增 2，完成 0' })).toHaveLength(1);
  const view = JSON.stringify(tree.toJSON());
  expect(view).not.toMatch(/逾期|已隐藏的文稿|24源正常|保租房政策|AI智能摘要/);
  expect(view).toContain('复制日报');
});
