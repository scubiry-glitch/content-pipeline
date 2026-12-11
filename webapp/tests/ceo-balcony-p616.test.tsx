import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { act, create } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { ThreeQuestions } from '../src/apps/ceo/rooms/Balcony/ThreeQuestions';

// ADR-006 P6.16：阳台清净——回答框就地展开在所选问题下；事实锚点与每周事实提示收进「依据」折叠
const audit = {
  headline: '你在 12 场会上有发言', ownerName: '赵一濛', ownerSource: 'configured', windowDays: 30,
  questions: [
    { label: '反复重提', question: '第 7 次还没答案，问题出在哪？', anchor: '重提 6 次' },
    { label: '沉默', question: '这次不说话，是在等答案吗？', anchor: '异常分 80' },
  ],
  observations: [{ kind: 'chronic_re_raised', text: '21 个问题被反复重提', evidence: [], key: 'k1' }],
  totals: { meetingsSpoken: 12, silenceEvents: 2, chronicQuestions: 21, selfOpen: 42, selfLate: 2 },
  generatedAt: '2026-12-09T03:44:00Z', degraded: false,
};
afterEach(() => { vi.unstubAllGlobals(); });

it('回答框出现在所选问题卡片里，依据默认折叠', async () => {
  const pulse = { rooms: {}, savedSourceKeys: [], doneSourceKeys: [], prismComputedAt: null, plannedCount: 0 };
  vi.stubGlobal('fetch', vi.fn(async (url: string) =>
    new Response(JSON.stringify(String(url).includes('three-questions') ? { audit } : String(url).includes('pulse') ? pulse : { items: [], states: [] }))));
  let r: ReturnType<typeof create> | undefined;
  await act(async () => {
    r = create(
      <MemoryRouter>
        <ThreeQuestions selectedIndex={1} onSelectQuestion={() => {}} composer={<textarea data-testid="composer" />} basisExtra={<p>本周事实提示</p>} />
      </MemoryRouter>,
    );
  });
  const root = r!.root;
  const composer = root.findByProps({ 'data-testid': 'composer' });
  // 回答框的祖先卡片里含第 2 个问题，不含第 1 个
  type Node = typeof composer | null;
  const cardText = (n: Node): string => (n ? n.children.map((c) => (typeof c === 'string' ? c : cardText(c as Node))).join('') : '');
  let node = composer.parent;
  while (node && !cardText(node).includes('这次不说话')) node = node.parent;
  expect(node && cardText(node)).not.toContain('第 7 次');
  const details = root.findByType('details');
  expect(details.props.open).toBeUndefined();
  expect(cardText(details)).toContain('21 个问题被反复重提');
  expect(cardText(details)).toContain('本周事实提示');
});
