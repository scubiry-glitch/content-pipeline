import React from 'react';
import { afterEach, expect, it } from 'vitest';
import { act, create } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { TopicBriefCard } from '../src/apps/meeting/topics/TopicBriefCard';
import type { TopicBrief, TopicDecisionItem } from '../src/apps/meeting/v1Api';

function decision(id: string, title: string, current: boolean, amount: string): TopicDecisionItem {
  return {
    id, title, isCurrent: current, rationale: null, proposerName: null, proposerPersonId: null,
    needsReview: false, reviewReason: null, weakestAssumptionGrade: null,
    displayState: current ? 'active' : 'superseded', proposedRelationCount: 0, anchors: [], meetingId: null,
    commitments: [{ id: id + '-cost', text: amount, ownerName: null, rawName: null, personId: null,
      state: 'on_track', progress: null, dueAt: null, overdueDays: null, unowned: false,
      proposedRelationCount: 0, anchors: [], meetingId: null }],
  };
}

const old = decision('old', '沿用原方案', false, '原报价');
const permit = decision('permit', '场地许可', true, '许可费两千元');
const design = decision('design', '展台设计', true, '设计费六千元');
let root: ReturnType<typeof create>;
afterEach(() => { if (root) act(() => root.unmount()); });

function mount(decisions: TopicDecisionItem[], title = decisions[0].title) {
  const topic = { id: 'topic', title, summary: '原有说明', decisions, backgroundFacts: [], stances: [],
    openQuestions: [], risks: [], tags: [], anchors: [], proposedRelationCount: 0, unownedCount: 0,
    meta: {}, hasTension: false, hasChronicQuestion: false, needsReview: false } as TopicBrief;
  act(() => { root = create(<MemoryRouter><TopicBriefCard topic={topic} /></MemoryRouter>); });
}

it('展开前就把两项在行决议的金额分别显示在各自标题下', () => {
  mount([old, permit, design]);
  const preview = root.root.findByProps({ 'aria-label': '当前决议' });
  const items = preview.findAllByType('li');
  expect(items.map(li => li.findByType('h3').children)).toEqual([[permit.title], [design.title]]);
  expect(items.map(li => li.findByType('p').children)).toEqual([[permit.commitments[0].text], [design.commitments[0].text]]);
  expect(JSON.stringify(root.toJSON())).not.toContain(old.title);
});

it('单项决议保留标题和摘要，多项决议仍可展开查看全部', () => {
  mount([permit]);
  expect(root.root.findByType('h3').children).toEqual([permit.title]);
  expect(root.root.findAllByProps({ 'aria-label': '当前决议' })).toHaveLength(0);
  expect(JSON.stringify(root.toJSON())).toContain('原有说明');
  act(() => root.unmount());
  const more = [decision('third', '配套服务', true, '服务成本'), decision('fourth', '撤展', true, '撤展成本')];
  mount([permit, design, ...more]);
  expect(root.root.findByProps({ 'aria-label': '当前决议' }).findAllByType('li')).toHaveLength(3);
  expect(JSON.stringify(root.toJSON())).toContain('另有 1 项当前决议');
  act(() => root.root.findByProps({ role: 'button' }).props.onClick());
  expect(JSON.stringify(root.toJSON())).toContain(more[1].commitments[0].text);
});

it('仅一项决议仍有效时，用它替换过时的决议抬头', () => {
  mount([old, permit]);
  expect(root.root.findByType('h3').children).toEqual([permit.title]);
  expect(JSON.stringify(root.toJSON())).toContain(permit.commitments[0].text);
  expect(JSON.stringify(root.toJSON())).not.toContain(old.title);
});

it('保留独立的议题标题与摘要，已取消的承诺不再作为执行预览', () => {
  const withdrawn = { ...permit, rationale: '等待核准', commitments: [{ ...permit.commitments[0], state: 'cancelled' }] };
  mount([withdrawn, design], '会场安排');
  const text = JSON.stringify(root.toJSON());
  expect(text).toContain('会场安排');
  expect(text).toContain('原有说明');
  expect(text).toContain('等待核准');
  expect(text).not.toContain(permit.commitments[0].text);
});
