import React from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { act, create } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({ workspaceId: 'one', loading: false }));
vi.mock('../src/shared/workspaceContext', () => ({ useWorkspaceContext: () => session }));

it('文档页按开始、结束日期筛选，清空后不再带日期参数', async () => {
  const { DocumentsPage } = await import('../src/apps/knowledge/KnowledgeOpsPages');
  const urls: URL[] = [];
  vi.stubGlobal('fetch', async (input: string) => {
    const u = new URL(input, 'http://local');
    urls.push(u);
    return Response.json({ data: { items: [], total: 0, editable: false, lines: [] } });
  });
  let root!: ReturnType<typeof create>;
  const setDate = (label: string, value: string) =>
    act(async () => {
      const input = root.root.findAllByType('input').find((i) => i.props['aria-label'] === label)!;
      expect(input.props.type).toBe('date');
      input.props.onChange({ target: { value } });
    });
  const last = () => urls.at(-1)!;
  const page = () => JSON.stringify(root.toJSON());
  try {
    await act(async () => {
      root = create(
        <MemoryRouter initialEntries={['/kb/documents']}>
          <Routes>
            <Route path="/kb/documents" element={<DocumentsPage />} />
          </Routes>
        </MemoryRouter>,
      );
    });
    expect(last().pathname).toBe('/api/v1/knowledge/documents');
    expect(last().searchParams.has('from')).toBe(false);
    expect(page()).not.toContain('没有时间的文档不显示');

    await setDate('开始日期', '2026-12-01');
    expect(last().searchParams.get('from')).toBe(new Date(2026, 11, 1).toISOString());
    expect(last().searchParams.has('to')).toBe(false);
    expect(last().searchParams.get('offset')).toBe('0');
    expect(page()).toContain('没有时间的文档不显示');

    await setDate('结束日期', '2026-12-10');
    expect(last().searchParams.get('from')).toBe(new Date(2026, 11, 1).toISOString());
    expect(last().searchParams.get('to')).toBe(new Date(2026, 11, 11).toISOString());

    await setDate('开始日期', '');
    await setDate('结束日期', '');
    expect(last().searchParams.has('from')).toBe(false);
    expect(last().searchParams.has('to')).toBe(false);
    expect(page()).not.toContain('没有时间的文档不显示');
  } finally {
    act(() => root?.unmount());
    vi.unstubAllGlobals();
  }
});

it('文档筛选可收起，读取失败不显示空结果和零计数，重试后恢复', async () => {
  const { DocumentsPage } = await import('../src/apps/knowledge/KnowledgeOpsPages');
  const get = vi.fn().mockResolvedValueOnce(Response.json({ message: '断开' }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ data: { items: [], total: 0, lines: [] } }));
  vi.stubGlobal('fetch', get);
  let root!: ReturnType<typeof create>;
  try {
    await act(async () => { root = create(<MemoryRouter initialEntries={['/kb/documents?groupBy=tier']}><DocumentsPage /></MemoryRouter>); });
    const page = () => JSON.stringify(root.toJSON());
    expect(page()).toContain('文档读取失败');
    expect(page()).not.toContain('份可见文档');
    expect(page()).not.toContain('当前条件下没有文档');
    expect(root.root.findAllByType('summary').some(e => e.children.includes('更多筛选'))).toBe(true);
    await act(async () => { root.root.findAllByType('button').find(e => e.children.includes('重试'))!.props.onClick(); });
    expect(page()).toContain('份可见文档');
    expect(page()).not.toContain('文档读取失败');
  } finally {
    act(() => root?.unmount());
    vi.unstubAllGlobals();
  }
});
