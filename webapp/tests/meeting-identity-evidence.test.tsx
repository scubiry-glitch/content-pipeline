import React from 'react';
import { create } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { it, expect } from 'vitest';
import { IdentityEvidence } from '../src/apps/meeting/person/IdentityEvidence';

it('人物档案列出可打开的原稿及行号，并单列换版待复核和名册确认', () => {
  const root = create(<MemoryRouter><IdentityEvidence evidence={{
    facts: [
      { field: '单位', value: '春风公司', state: 'verified', sources: [{ meetingId: 'source', title: '项目会',
        date: '2026-01-02', excerpts: [{line: 12, text: '我来自春风公司。'}] }] },
      { field: '岗位', value: '顾问', state: 'needs_review', sources: [] },
    ],
    attendance: [{meetingId:'roster', title:'会前名单', labels:['许澜'], sources:[]}],
  }} /></MemoryRouter>);
  expect(root.root.findAllByType('a').map(a => a.props.href)).toEqual(['/meeting/source/c?tab=transcript','/meeting/roster/a']);
  const rendered = JSON.stringify(root.toJSON());
  for (const label of ['原文第 ', '12', '我来自春风公司。', '依据已变化，待复核', '名册确认']) expect(rendered).toContain(label);
  root.unmount();
});
