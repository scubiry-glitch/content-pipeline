import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { OverviewTab } from '../src/pages/task-detail/OverviewTab';

afterEach(() => vi.unstubAllGlobals());

it('概览仅展示一次实际进度，保留重做和意图书入口，确认大纲由父级提供', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ purposeText: '关注增长' }) })));
  const context = {
    task: { id: 'test', topic: '选题', status: 'planning', progress: 37, created_at: '2026-01-01' },
    onRedoStage: vi.fn(), workflowRules: [],
  };
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Routes><Route element={<Outlet context={context} />}><Route path="/" element={<OverviewTab />} /></Route></Routes>
      </MemoryRouter>,
    );
  });
  const root = renderer.root;
  expect(root.findAllByType('h1')).toHaveLength(0);
  expect(root.findByType('progress').props.value).toBe(37);
  expect(JSON.stringify(renderer.toJSON())).not.toMatch(/Task Overview|fixed bottom|确认大纲|Confirm Outline/);
  act(() => root.findAllByType('button').find(button => button.children.includes('重新研究'))!.props.onClick());
  expect(context.onRedoStage).toHaveBeenCalledWith('research');
  act(() => root.findByProps({ 'aria-expanded': false }).props.onClick());
  expect(root.findByType('textarea').props.value).toBe('关注增长');
});
