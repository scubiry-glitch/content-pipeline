import React from 'react';
import { act, create } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { AskButton, MeetingAskContext, respondentKey, turnsFromText } from '../src/apps/meeting/ask/askContext';
import { historyFor, type AskMessage } from '../src/apps/meeting/ask/useAskStream';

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
