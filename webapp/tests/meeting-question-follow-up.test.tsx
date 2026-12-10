import React from 'react';
import { afterEach, expect, it } from 'vitest';
import { act, create } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { TopicBriefCard } from '../src/apps/meeting/topics/TopicBriefCard';
import type { TopicBrief } from '../src/apps/meeting/v1Api';

const origin = '11111111-1111-4111-8111-111111111111';
const later = '22222222-2222-4222-8222-222222222222';
const quote = '在本次会上提出延期至周五。';
const topic = {
  id: 'topic', title: '交付安排', summary: '', tags: [], decisions: [], stances: [], backgroundFacts: [],
  risks: [], anchors: [2], unownedCount: 0, proposedRelationCount: 0, meta: {}, hasTension: false,
  needsReview: false, hasChronicQuestion: false,
  openQuestions: [{id: 'q', text: '确定交付安排', status: 'open', timesRaised: 2, chronic: false,
    ownerName: null, ownerPersonId: null, proposedRelationCount: 0, meetingId: origin, anchors: [2],
    followUp: {meetingId: later, evidence: [{turn: 2, quote}]}}],
} as TopicBrief;

let root: ReturnType<typeof create>;
afterEach(() => { if (root) act(() => root.unmount()); });
it('同一轮次出现在两个会场时，从本场续议按钮打开其已核原话', () => {
  act(() => { root = create(<MemoryRouter><TopicBriefCard topic={topic} meetingId={later}
    defaultExpanded sourceExcerpts={{2: '该发言中还讨论了另一个问题。'}} /></MemoryRouter>); });
  const local = root.root.findByProps({'aria-label': '本场续议依据'});
  act(() => local.findByType('button').props.onClick());
  expect(JSON.stringify(root.toJSON())).toContain(quote);
  const original = root.root.findAllByProps({title: '查看原话锚点 #T2'})[1];
  act(() => original.props.onClick());
  expect(JSON.stringify(root.toJSON())).not.toContain(quote);
});

it('点击风险只显示该风险的逐字引文，缺引文时标明发言上下文', () => {
  const localQuote = '提供本次交付的实际凭证。';
  const context = '先说明当日议程。';
  const unrelated = '同一轮的另一个议题。';
  const risk = {id: 'r1', text: '交付风险', anchors: [2], proposedRelationCount: 0, severity: null, heat: null, trend: null, hasAction: false};
  const multiple: TopicBrief = {...topic, openQuestions: [], risks: [risk, {...risk, id: 'r2', text: '费用风险'}],
    sourceEvidence: [{node: 'risk:r1', turn: 2, quote: localQuote}]};
  act(() => { root = create(<MemoryRouter><TopicBriefCard topic={multiple} meetingId={later} defaultExpanded
    sourceExcerpts={{2: unrelated}} sourceTurnPreviews={{2: context}} /></MemoryRouter>); });
  const buttons = root.root.findAllByProps({title: '查看原话锚点 #T2'});
  act(() => buttons[1].props.onClick());
  expect(JSON.stringify(root.toJSON())).toContain(localQuote);
  act(() => buttons[2].props.onClick());
  const result = JSON.stringify(root.toJSON());
  expect(result).toContain(context);
  expect(result).toContain('发言段落（定位上下文）');
  expect(result).not.toContain(localQuote);
  expect(result).not.toContain(unrelated);
  act(() => buttons[0].props.onClick());
  expect(JSON.stringify(root.toJSON())).toContain(localQuote);
});

it('打开引文后刷新同一会议，改用该节点当前版本的引文', () => {
  const previous = '提供口头评估意见。', current = '提供书面的验收意见。';
  const view = (text: string) => <MemoryRouter><TopicBriefCard meetingId={later} defaultExpanded
    topic={{...topic, openQuestions: [], sourceEvidence: [{node: 'judgment:j', turn: 2, quote: text}]}} /></MemoryRouter>;
  act(() => { root = create(view(previous)); });
  act(() => root.root.findByProps({title: '查看原话锚点 #T2'}).props.onClick());
  expect(JSON.stringify(root.toJSON())).toContain(previous);
  act(() => root.update(view(current)));
  expect(JSON.stringify(root.toJSON())).toContain(current);
  expect(JSON.stringify(root.toJSON())).not.toContain(previous);
});
