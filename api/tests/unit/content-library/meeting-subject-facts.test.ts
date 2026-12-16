import { expect, it, vi } from 'vitest';
import { readMeetingSubjectFacts } from '../../../src/modules/content-library/facts/meetingSubjectFacts.js';

it('按工作区可见的会议读取仍然有效且带原文的结构化事实', async () => {
  const db = { query: vi.fn().mockResolvedValue({ rows: [] }) };
  await readMeetingSubjectFacts(db, 'w', []);
  expect(db.query).not.toHaveBeenCalled();
  await readMeetingSubjectFacts(db, 'w', ['m']);
  const [sql, args] = db.query.mock.calls[0];
  expect(args).toEqual(['w', ['m']]);
  for (const condition of [
    'a.workspace_id=$1',
    'a.id=f.asset_id',
    'a.id=ANY($2',
    'a.is_deleted IS NOT TRUE',
    'a.is_hidden IS NOT TRUE',
    "a.metadata->>'archived' IS DISTINCT FROM 'true'",
    "a.confidentiality IN ('public','internal')",
    "f.context->>'meetingId'=a.id",
    "f.context->>'source' IN ('staged','claude_cli')",
    'f.is_current IS TRUE',
    'f.superseded_by IS NULL',
    "f.context->>'quote'",
  ])
    expect(sql).toContain(condition);
  expect(sql).not.toContain('content_entities');
});
