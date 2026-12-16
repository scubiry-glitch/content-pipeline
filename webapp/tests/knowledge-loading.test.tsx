import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { act, create } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { DocumentsPage } from '../src/apps/knowledge/DocumentsPage';
import { PivotMatrixPage } from '../src/apps/knowledge/PivotMatrixPage';
import { StorylineWorkspace } from '../src/apps/knowledge/StorylineWorkspace';

vi.mock('../src/shared/workspaceContext', () => ({ useWorkspaceContext: () => ({ workspaceId: 'one' }) }));

it.each([
  ['/kb/documents', DocumentsPage],
  ['/kb/pivot', PivotMatrixPage],
  ['/kb/pivot?view=custom', PivotMatrixPage],
  ['/kb/pivot?preset=capability-matrix', PivotMatrixPage],
  ['/kb/storylines', StorylineWorkspace],
] as const)('%s 等待数据期间渲染骨架和进度条', async (path, Page) => {
  vi.stubGlobal('fetch', () => new Promise(() => {}));
  let root!: ReturnType<typeof create>;
  try {
    await act(async () => { root = create(<MemoryRouter initialEntries={[path]}><Page /></MemoryRouter>); });
    expect(root.root.findAllByProps({'aria-busy':'true'}).length).toBeGreaterThan(0);
    expect(root.root.findAllByProps({className:'mf-progress-bar'})).toHaveLength(1);
  } finally {
    act(() => root?.unmount());
    vi.unstubAllGlobals();
  }
});
