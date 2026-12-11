import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ topics: vi.fn(), names: vi.fn() }));
vi.mock('../../../src/modules/meeting-notes/l3/topicBriefService.js', () => ({ getMeetingTopicBriefs: mocks.topics }));
vi.mock('../../../src/modules/meeting-notes/l3/meetingViewRows.js', () => ({ readMeetingPersonNames: mocks.names }));
import { readSharedPresentation } from '../../../src/modules/meeting-notes/views/sharedPresentation.js';
beforeEach(() => { mocks.topics.mockReset().mockResolvedValue({ targetId: 'meeting', topics: [] }); mocks.names.mockReset().mockResolvedValue({ person: '本场参会人' }); });
it('uses the source asset workspace and returns only confirmed/rejected labels, never roster candidates', async () => {
  const db = { query: vi.fn(async (sql: string, params?: unknown[]) => {
    if (sql.includes('SELECT workspace_id FROM assets')) return { rows: [{ workspace_id: 'source-workspace' }] };
    expect(params).toEqual(['meeting', 'source-workspace']);
    expect(sql).toContain("mp.status IN ('confirmed','rejected')");
    expect(sql).toContain('a.workspace_id=$2');
    return { rows: [{ raw_label: '原标签', status: 'confirmed', name: '规范名', id: 'person', candidates: ['private'] }] };
  }) };
  const data = await readSharedPresentation(db, 'meeting');
  expect(mocks.topics).toHaveBeenCalledWith(db, 'source-workspace', 'meeting', 'share');
  expect(data?.participantReview['原标签']).toMatchObject({ canonicalName: '规范名', reviewed: true });
  expect(JSON.stringify(data)).not.toContain('private');
});
it('does not read a deleted/missing asset and keeps aggregation errors explicit', async () => {
  const absent = { query: vi.fn().mockResolvedValue({ rows: [] }) };
  expect(await readSharedPresentation(absent, 'missing')).toBeNull();
  expect(mocks.topics).not.toHaveBeenCalled();
  mocks.topics.mockRejectedValue(Error('sensitive diagnostic'));
  const db = { query: vi.fn().mockResolvedValue({ rows: [{ workspace_id: 'source-workspace' }] }) };
  const data = await readSharedPresentation(db, 'meeting');
  expect(data?.topicError).toBe('本场议题读取暂不可用');
  expect(JSON.stringify(data)).not.toContain('sensitive diagnostic');
});
