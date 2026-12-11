import React from 'react';
import { expect, it, vi } from 'vitest';
import { act, create } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { TopicBriefsView } from '../src/apps/meeting/topics/TopicBriefsView';
import { meetingV1Api, type TopicBriefsResponse } from '../src/apps/meeting/v1Api';

function result(id: string): TopicBriefsResponse {
  const meta = {source: 'staged', display_state: 'ok', freshness: null, proposed_relation_count: 0} as const;
  return {targetKind: 'meeting', targetId: id, title: id, topics: [{
    id: 'same-card-id', title: id + '的议题', sourceEvidence: [{node: 'risk:r', turn: 1, quote: id + '的原文引句'}],
    anchors: [1], summary: '', tags: [], hasTension: false, needsReview: false, hasChronicQuestion: false,
    backgroundFacts: [], decisions: [], openQuestions: [], risks: [], stances: [], proposedRelationCount: 0, unownedCount: 0, meta,
  }], pendingProposedCount: 0, pendingUnownedCount: 0, meta};
}
it('分享议题只读使用已授权的内嵌数据，不调用成员接口或显示编辑入口', async () => {
  const get = vi.spyOn(meetingV1Api, 'getMeetingTopics');
  let root!: ReturnType<typeof create>;
  try {
    await act(async () => { root = create(<MemoryRouter><TopicBriefsView targetKind="meeting" targetId="分享会议" readOnly sharedData={result('分享会议')} /></MemoryRouter>); });
    expect(JSON.stringify(root.toJSON())).toContain('分享会议的议题');
    expect(get).not.toHaveBeenCalled();
    expect(root.root.findAllByType('button').map(b => b.children.join('')).filter(t => /打开复核|绑定|下钻|回到原话/.test(t))).toEqual([]);
  } finally { if (root) act(() => root.unmount()); get.mockRestore(); }
});
it('切换会议立即移除旧卡片和引文，先发后到的响应不覆盖当前会议', async () => {
  const pending = new Map<string, (response: TopicBriefsResponse) => void>();
  const request = vi.spyOn(meetingV1Api, 'getMeetingTopics').mockImplementation(id => new Promise(resolve => pending.set(id, resolve)));
  const view = (id: string) => <MemoryRouter><TopicBriefsView targetKind="meeting" targetId={id}/></MemoryRouter>;
  let root!: ReturnType<typeof create>;
  try {
    await act(async () => { root = create(view('初始会议')); });
    await act(async () => pending.get('初始会议')!(result('初始会议')));
    act(() => root.root.findByProps({title: '查看原话锚点 #T1'}).props.onClick());
    expect(JSON.stringify(root.toJSON())).toContain('初始会议的原文引句');
    await act(async () => root.update(view('途中会议')));
    expect(JSON.stringify(root.toJSON())).not.toContain('初始会议的议题');
    await act(async () => root.update(view('当前会议')));
    await act(async () => pending.get('当前会议')!(result('当前会议')));
    await act(async () => pending.get('途中会议')!(result('途中会议')));
    expect(JSON.stringify(root.toJSON())).toContain('当前会议的议题');
    expect(JSON.stringify(root.toJSON())).not.toContain('途中会议的议题');
  } finally {
    if (root) act(() => root.unmount());
    request.mockRestore();
  }
});
