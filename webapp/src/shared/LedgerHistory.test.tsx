import { act, create } from 'react-test-renderer';
import { it, expect, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { LedgerHistory } from './LedgerHistory';
import { knowledgeRequest } from '../apps/knowledge/knowledgeApi';
vi.mock('../apps/knowledge/knowledgeApi', () => ({ knowledgeRequest: vi.fn() }));

it('按需展开，保留范围，待核不能显示为正式变化，换项清空旧结果', async () => {
  const read = vi.mocked(knowledgeRequest);
  read.mockResolvedValueOnce({
    data: {
      item: { meetingId: 'old', text: '南区报告', anchors: [2], state: 'done' },
      events: [
        {
          meetingId: 'later',
          turn: 3,
          status: 'proposed',
          rel: 'cancels',
          effectiveAt: '2026-01-02',
          knownAt: '2026-01-04',
          related: { kind: 'decision', id: 'd', text: '决定' },
        },
      ],
      references: [],
      more: false,
    },
  });
  const view = (id: string) => (
    <MemoryRouter initialEntries={['/meeting/axes/people?scopeId=s']}>
      <LedgerHistory id={id} kind="commitment" />
    </MemoryRouter>
  );
  const r = create(view('c'));
  expect(read).not.toHaveBeenCalled();
  await act(async () => {
    r.root.findByType('button').props.onClick();
  });
  expect(read.mock.calls[0][0]).toContain('/ledger/commitments/c/history?scopeId=s');
  const out = JSON.stringify(r.toJSON());
  expect(out).toContain('待核验');
  expect(out).toContain('南区报告');
  expect(out).toContain('tab=provenance');
  expect(out).toContain('ledger=decision%3Ad');
  expect(out).toContain('scopeId=s');
  await act(async () => {
    r.update(view('next'));
  });
  expect(JSON.stringify(r.toJSON())).not.toContain('南区报告');
  expect(read).toHaveBeenCalledTimes(1);
});

it('撤销的交接仍可核验，不能重复撤回', async () => {
  vi.mocked(knowledgeRequest).mockResolvedValueOnce({
    data: {
      item: { meetingId: 'a', text: '交付' },
      events: [],
      transfers: [
        {
          id: 'event',
          meetingId: 'report',
          turn: 3,
          status: 'retracted',
          effectiveAt: '2026-01-02',
          knownAt: '2026-01-03',
          owner: '乙',
          previous: '甲',
        },
      ],
      references: [],
      writable: true,
    },
  });
  let r: ReturnType<typeof create>;
  await act(async () => {
    r = create(
      <MemoryRouter>
        <LedgerHistory kind="commitment" id="old" expanded />
      </MemoryRouter>,
    );
  });
  const out = JSON.stringify(r!.toJSON());
  expect(out).toContain('已撤回');
  expect(out).toContain('乙');
  expect(out).not.toContain('撤销移交');
});

it('从承诺履历预览再确认，保留 Scope 和原文链接，复核请求不回传发言', async () => {
  const read = vi.mocked(knowledgeRequest);
  read.mockClear();
  const focus = { turn: 4, quote: '我来给你答复' };
  read.mockResolvedValueOnce({ data: { item: { meetingId: 'm', text: '给答复' }, events: [], references: [] } })
    .mockResolvedValueOnce({ data: { meetingId: 'm', sourceVersion: 'v2', focus,
      lines: [{ kind: 'source', turn: 4, text: focus.quote, speaker: 'p1' }] } })
    .mockResolvedValueOnce({ data: { state: 'accepted', basis: { state: 'accepted', source: focus } } });
  const r = create(<MemoryRouter><LedgerHistory id="c2" kind="commitment" scopeId="s" /></MemoryRouter>);
  const click = async (word: string) => {
    await act(async () => {
      await r.root.findAllByType('button').find(b => b.children.join('').includes(word))!.props.onClick();
    });
  };
  await click('查看历次变化');
  expect(read).toHaveBeenCalledTimes(1);
  await click('核对原话');
  const path = '/meeting-notes/commitments/c2/evidence?scopeId=s';
  expect(read.mock.calls[1]).toEqual([path]);
  expect(r.root.findAllByType('a').some(a => a.props.href.includes('tab=transcript&turn=4'))).toBe(true);
  await click('确认发送');
  expect(read.mock.calls[2]).toEqual([path, 'POST', undefined, { sourceVersion: 'v2', confirmed: true }]);
  expect(JSON.stringify(r.toJSON())).toContain('已承接');
});
