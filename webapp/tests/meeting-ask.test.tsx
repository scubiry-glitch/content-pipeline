import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { act, create } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { linkAskCitations } from '../src/apps/meeting/ask/askCitations';
import { AskButton, MeetingAskContext, respondentKey, turnsFromText } from '../src/apps/meeting/ask/askContext';
import { MeetingAskDrawer } from '../src/apps/meeting/ask/MeetingAskDrawer';
import { historyFor, type AskMessage } from '../src/apps/meeting/ask/useAskStream';

vi.mock('../src/shared/useIsMobile', () => ({ useIsMobile: () => false }));

it('分享页（无 Provider）不渲染「问」按钮；有 Provider 时带着聚焦和回答者打开', () => {
  expect(create(<AskButton focus={{ kind: '议题', title: 'X' }} />).toJSON()).toBeNull();
  const openAsk = vi.fn();
  const r = create(
    <MeetingAskContext.Provider value={openAsk}>
      <AskButton focus={{ kind: '议题', title: 'X', turns: [3] }} respondents={[{ kind: 'participant', id: '说话人4' }]} />
    </MeetingAskContext.Provider>,
  );
  act(() => { r.root.findByType('button').props.onClick({ stopPropagation() {}, preventDefault() {} }); });
  expect(openAsk).toHaveBeenCalledWith({ focus: { kind: '议题', title: 'X', turns: [3] }, respondents: [{ kind: 'participant', id: '说话人4' }] });
});

it('每位回答者只看到用户问题和自己的回答', () => {
  const msgs: AskMessage[] = [
    { id: '1', role: 'user', content: 'Q1' },
    { id: '2', role: 'assistant', content: 'A-meeting', respondentKey: 'meeting' },
    { id: '3', role: 'assistant', content: 'A-p4', respondentKey: 'participant:说话人4' },
    { id: '4', role: 'assistant', content: '失败', respondentKey: 'meeting', error: true },
  ];
  expect(historyFor(msgs, 'meeting')).toEqual([{ role: 'user', content: 'Q1' }, { role: 'assistant', content: 'A-meeting' }]);
  expect(respondentKey({ kind: 'person', personId: 'x' })).toBe('person:x');
});

it('从引文里取段号', () => {
  expect(turnsFromText(['姜斌（#t336）：…', '说话人4 (#T339)', null])).toEqual([336, 339]);
});

it('linkAskCitations 区分单会段号与跨会材料链接并拒绝不安全地址', () => {
  expect(linkAskCitations('见 #T12 与 #t5', { meetingId: 'm/1' }))
    .toBe('见 [#T12](/meeting/m%2F1/c?tab=transcript&turn=12) 与 [#T5](/meeting/m%2F1/c?tab=transcript&turn=5)');
  expect(linkAskCitations('无会议 #T12', { meetingId: '' })).toBe('无会议 #T12');
  const out = linkAskCitations('对比 材料 #1、[材料 #2]、证据 #3、材料 #99、材料 #4、材料 #5 与 [材料 #1](/already)', {
    citations: {
      1: { to: '/meeting/m1/c?tab=transcript&turn=8' },
      2: { to: '/meeting/m2/c?tab=transcript&turn=2' },
      3: { to: '/kb/nodes/doc1?kind=document' },
      4: { to: 'https://evil.com/x' },
      5: { to: '//evil.com/x' },
    },
  });
  expect(out).toBe(
    '对比 [材料 #1](/meeting/m1/c?tab=transcript&turn=8)、[材料 #2](/meeting/m2/c?tab=transcript&turn=2)、[证据 #3](/kb/nodes/doc1?kind=document)、材料 #99、材料 #4、材料 #5 与 [材料 #1](/already)',
  );
});

it('MeetingAskDrawer 访谈模式渲染可点击引用链接且在无 onPreview 时隐藏预览按钮', () => {
  const tree = create(
    <MemoryRouter>
      <MeetingAskDrawer
        open
        onClose={() => {}}
        meetingId=""
        meetingTitle="测试线"
        focus={null}
        onClearFocus={() => {}}
        respondents={[{ kind: 'meeting', name: '助手' }]}
        onToggleRespondent={() => {}}
        data={null}
        dataLoading={false}
        dataError={null}
        citations={{
          1: { to: '/meeting/m1/c?tab=transcript&turn=4' },
          2: { to: '/kb/nodes/d1?kind=document' },
        }}
        messages={[
          { id: 'u1', role: 'user', content: '现状？' },
          { id: 'a1', role: 'assistant', respondentName: '助手', content: '见 材料 #1 和 证据 #2，以及 #T9' },
        ]}
        loading={false}
        onSend={() => {}}
        onStop={() => {}}
        onClear={() => {}}
        onSave={async () => ''}
        interview={{ title: '问 · 故事线', tools: null, hint: '提示', limit: false }}
      />
    </MemoryRouter>,
  );
  const hrefs = tree.root.findAllByType('a').map((a) => a.props.href);
  expect(hrefs).toEqual(['/meeting/m1/c?tab=transcript&turn=4', '/kb/nodes/d1?kind=document']);
  expect(tree.root.findByProps({ role: 'dialog' }).props['aria-label']).toBe('问 · 故事线');
  expect(tree.root.findAllByType('button').some((b) => String(b.children[0]).includes('预览'))).toBe(false);
  act(() => tree.unmount());
});
