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
