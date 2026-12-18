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
it('主体类型只按可见事实的实体 ID 校验，不返回全局主体名或别名', async () => {
  const { readTypedMeetingSubjects } = await import(
    '../../../src/modules/content-library/facts/meetingSubjectFacts.js'
  );
  const db = { query: vi.fn().mockResolvedValue({ rows: [] }) };
  await readTypedMeetingSubjects(db, 'w', ['m']);
  const [sql, args] = db.query.mock.calls[0];
  expect(args).toEqual(['w', ['m']]);
  for (const condition of [
    'a.workspace_id=$1',
    'a.id=f.asset_id',
    'a.id=ANY($2',
    'a.is_hidden IS NOT TRUE',
    'f.is_current IS TRUE',
    "f.context->>'meetingId'=a.id",
    "f.context->>'subjectEntityId'",
    'e.canonical_name=f.subject',
    "f.created_at AT TIME ZONE 'UTC'",
    'AS "createdAt"',
    "e.entity_type IN ('company','organization','project')",
  ])
    expect(sql).toContain(condition);
  expect(sql.split('FROM content_facts')[0]).not.toMatch(/e\.(aliases|canonical_name)/);
});

it('checks both Stage endpoints against the local fact and keeps the evidence clock', async () => {
  const { readStageEndpoints } = await import(
    '../../../src/modules/content-library/facts/meetingSubjectFacts.js'
  );
  const db = { query: vi.fn().mockResolvedValue({ rows: [] }) };
  await readStageEndpoints(db, 'w', []);
  expect(db.query).not.toHaveBeenCalled();
  await readStageEndpoints(db, 'w', ['m']);
  const [sql, args] = db.query.mock.calls[0];
  expect(args).toEqual(['w', ['m']]);
  for (const x of [
    'a.workspace_id=$1',
    'a.id=ANY($2',
    'a.is_deleted IS NOT TRUE',
    'a.is_hidden IS NOT TRUE',
    "a.metadata->>'archived' IS DISTINCT FROM 'true'",
    "a.confidentiality IN ('public','internal')",
    'f.is_current IS TRUE',
    'f.superseded_by IS NULL',
    "f.context->>'meetingId'=a.id",
    "f.context->>'source'='staged'",
    "f.context->>'subjectEntityId'",
    "f.context->>'objectEntityId'",
    "f.context->'anchorTurns'",
    "f.created_at AT TIME ZONE 'UTC'",
    'e.canonical_name=p.name',
    'p.name=ANY(e.aliases)',
    'e.id::text=p.entity',
  ])
    expect(sql).toContain(x);
  expect(sql.split('FROM content_facts')[0]).not.toMatch(/e\.(aliases|canonical_name)/);
});

it('keeps the local object ID for checking typed targets without projecting global names', async () => {
  const { readStageRelations } = await import(
    '../../../src/modules/content-library/facts/meetingSubjectFacts.js'
  );
  const db = { query: vi.fn().mockResolvedValue({ rows: [] }) };
  await readStageRelations(db, 'w', ['m']);
  const [sql, args] = db.query.mock.calls[0];
  expect(args).toEqual(['w', ['m']]);
  expect(sql).toContain("f.context->>'objectEntityId'");
  expect(sql).not.toContain('content_entities');
});
