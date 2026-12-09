import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { AxisPeople } from '../src/prototype/meeting/AxisPeople';

const scopeId = '00000000-0000-4000-8000-000000000001';
vi.mock('../src/prototype/meeting/_axisShared', async importOriginal => ({
  ...await importOriginal<typeof import('../src/prototype/meeting/_axisShared')>(),
  DimShell: ({ children }: React.PropsWithChildren) => children,
}));
vi.mock('../src/prototype/_useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('../src/prototype/meeting/_scopeContext', () => ({
  useMeetingScope: () => ({ effectiveScopeId: scopeId, kinds: [], kindId: 'project' }),
}));
vi.mock('../src/api/meetingNotes', () => ({
  meetingNotesApi: {
    listScopeMeetings: async () => ({ meetingIds: [] }),
    getMeetingAxes: async () => ({}),
    listScopeCommitments: async () => ({
      items: [
        { id: 'aaaaaa', meeting_id: scopeId, person_id: null, person_name: null, text: '整理清单', state: 'on_track' },
        { id: 'bbbbbb', meeting_id: scopeId, person_id: null, person_name: null, text: '补充附件', state: 'slipped' },
        { id: 'cccccc', meeting_id: scopeId, person_id: 'person-1', person_name: '小林', text: '复核材料', state: 'done' },
      ],
    }),
  },
}));

it('keeps unassigned commitments together and named owners in their own groups', async () => {
  let root!: ReactTestRenderer;
  await act(async () => {
    root = create(<MemoryRouter initialEntries={['/?tab=commitments&scopeId=' + scopeId]}><AxisPeople /></MemoryRouter>);
  });
  function groupTexts(label: string) {
    const card = root.root.find(node => node.type === 'section' && node.props['aria-label'] === label);
    return card.findAllByType('div').flatMap(div => div.children.filter(child => typeof child === 'string'));
  }
  expect(groupTexts('负责人待确认')).toEqual(expect.arrayContaining(['整理清单', '补充附件']));
  expect(groupTexts('负责人待确认')).not.toContain('复核材料');
  expect(groupTexts('小林')).toContain('复核材料');
  act(() => root.unmount());
});
