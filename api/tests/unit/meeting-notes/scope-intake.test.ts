import { it, expect, vi } from 'vitest';
import { MeetingNoteChannelService } from '../../../src/modules/meeting-notes/ingest/meetingNoteChannelService.js';
import { classifyIntake, intakeTags } from '../../../src/modules/meeting-notes/scope/intakeScope.js';
import { intakeStudy } from '../../../scripts/knowledge/meeting-intake.js';
const ws = '11111111-1111-4111-8111-111111111111';
const id = '22222222-2222-4222-8222-222222222222';
const scope = '33333333-3333-4333-8333-333333333333';
const raw = {
  id,
  ingestedAt: '2',
  title: '星河项目周会',
  text: '合作方：北岭工坊',
  names: [{ kind: 'client' as const, name: '错误名称' }],
  date: null,
};
const project = { id: scope, kind: 'project' as const, name: '星河项目', status: 'active', createdAt: '1' };
const client = { ...project, id: 'c', kind: 'client' as const, name: '北岭工坊' };
it('uses only raw text and an existing unambiguous directory as of arrival', () => {
  expect(intakeTags(raw, [client, project], [])).toEqual(
    expect.arrayContaining([
      { meeting: id, scope, kind: 'project' },
      { meeting: id, scope: 'c', kind: 'client' },
    ]),
  );
  expect(
    intakeTags({ ...raw, title: '例会', text: '错误名称' }, [{ ...client, name: '错误名称' }], []),
  ).toEqual([]);
  expect(
    intakeTags(raw, [{ ...project, createdAt: '2' }, client], [{ name: client.name, role: 'client' }]),
  ).toEqual([]);
  expect(intakeTags(raw, [project, { ...project, id: 'p2' }], [])).toEqual([]);
  expect(intakeTags(raw, [{ ...project, status: 'archived' }], [])).toEqual([]);
});
function database(policy: object) {
  const query = vi.fn(async (sql: string, _params?: unknown[]) => {
    if (sql.includes('FROM workspaces')) return { rows: [policy] };
    if (sql.includes('FROM v_mn_meeting v JOIN assets')) return { rows: [raw] };
    if (sql.includes('FROM mn_scopes') && sql.includes('description')) return { rows: [project] };
    return { rows: [] };
  });
  return {
    query,
    tx: vi.fn(async (_ws: string, fn: (db: { query: typeof query }) => Promise<unknown>) => fn({ query })),
  };
}
it('skips paused, disabled, unready and pilot workspaces without loading documents', async () => {
  for (const p of [{ paused: true }, { automatic: false }, { ready: false }, { limited: true }]) {
    const h = database({ automatic: true, intake:true, ready: true, ...p });
    await classifyIntake(ws, [id], h.tx as never);
    expect(h.query).toHaveBeenCalledTimes(1);
  }
});
it('never reconciles other meetings or withdraws tags when an import event is redelivered', async () => {
  const h = database({ automatic: true, intake:true, ready: true });
  await classifyIntake(ws, ['invalid', id, id], h.tx as never);
  const calls = h.query.mock.calls;
  const read = calls.find(([sql]) => sql.includes('FROM v_mn_meeting v JOIN assets'))!;
  expect(read[1]).toEqual([ws, [id]]);
  expect(read[0]).toContain('a.is_hidden IS NOT TRUE');
  expect(read[0]).toContain("a.metadata->>'titleSource' IS DISTINCT FROM 'summary'");
  const [sql, params] = calls.find(([s]) => s.includes('INSERT INTO mn_scope_members'))!;
  expect(sql).toContain('mn_scope_tag_events');
  expect(sql).toContain("state='rejected'");
  expect(sql).toContain('w.meeting=ANY($5');
  expect(sql).toContain("r.state='succeeded'");
  expect(params?.[4]).toEqual([id]);
  expect(JSON.parse(String(params?.[1]))).toEqual([{ meeting: id, scope, kind: 'project' }]);
  expect(calls.map(([s]) => s).join(' ')).not.toMatch(/DELETE FROM|INSERT INTO mn_scopes\(/);
});
it('runs once for newly imported assets, never duplicates, and keeps import success if classification fails', async () => {
  const classify = vi.fn().mockRejectedValue(new Error('private'));
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const query = vi.fn(async (sql: string, params?: unknown[]) => {
      if (sql.includes('SELECT * FROM meeting_note_sources'))
        return { rows: [{ workspace_id: ws, id: 's', kind: 'manual', name: 'test' }] };
      if (sql.includes('INSERT INTO meeting_note_imports')) return { rows: [{ id: 'job' }] };
      if (sql.includes('SELECT id FROM assets') && params?.[1] === 'old') return { rows: [{ id: 'old' }] };
      return { rows: [] };
    });
    const svc = new MeetingNoteChannelService({
      query: query as never,
      createAsset: vi.fn().mockResolvedValue({ id }),
      classify,
    });
    const adapter = {
      fetchDrafts: async () =>
        ['old', 'new'].map((externalId) => ({ externalId, title: '例会', content: '发言内容' })),
    };
    expect((await svc.runImport('s', 'scheduled', adapter)).status).toBe('succeeded');
    expect(classify).toHaveBeenCalledWith(ws, [id]);
    expect(JSON.stringify(warning.mock.calls)).not.toContain('private');
    await svc.runImport('s', 'upload', adapter, { manualScopes: true });
    expect(classify).toHaveBeenCalledTimes(1);
  } finally {
    warning.mockRestore();
  }
});

it('reports the first opportunity, fallback after no success and corrections separately, without using later titles', () => {
  const inputs = [raw, { ...raw, id: 'm2' }, { ...raw, id: 'm3' }, { ...raw, id: 'm4' }];
  const cohort = {
    workspace: ws,
    input: inputs,
    catalog: [project],
    deny: new Set<string>(),
    refs: [{ meetingId: id, scopeId: scope, kind: 'project' }],
    receipts: new Map([
      [id, raw.title],
      ['m2', '未改名前'],
      ['m3', raw.title],
    ]),
    finished: new Map([['m3', '3']]),
    base: { first: [], back: [] },
  };
  const r = intakeStudy(cohort);
  expect(r.total).toBe(4);
  expect(r.ingress.covered).toBe(2);
  expect(r.ingress.project).toMatchObject({ hit: 1, unknown: 1 });
  expect(r.reconciled.covered).toBe(1);
  expect(r.missingRun.added.covered).toBe(1);
  const audit = intakeStudy({
    ...cohort,
    sources: new Map([
      [id, 'failed'],
      ['m2', 'share'],
      ['m3', 'channel'],
    ]),
  });
  expect(audit.missingRun).toMatchObject({ imported: 1, failed: 1 });
  expect(r.reconsidered).toBe(1);
  expect(intakeStudy({ ...cohort, deny: new Set([id + ':' + scope]) }).reconciled.covered).toBe(0);
  expect(JSON.stringify(r)).not.toContain(raw.title);
});
it('does not let a subsequent Stage title or a missing success alter the independently scored ingest decision', async () => {
  const { arrivalCatalog } = await import('../../../scripts/knowledge/meeting-arrival.js');
  const result = arrivalCatalog(
    ws,
    [raw],
    [project],
    [],
    new Map(),
    new Set(),
    [],
    () => false,
    undefined,
    undefined,
    {
      finished: new Map([[id, '3']]),
      namesAt: new Map(),
      agendas: [],
      initialTitles: new Map([[id, '旧标题']]),
    },
  );
  expect(result.covered).toBe(0);
});

it('does not attribute a project at import from a directory description without the project itself', () => {
  const m = { ...raw, title: '船舶调度周会', text: '本周船舶调度增加一班。' };
  const s = { ...project, name: '海岛配送', description: '海岛运费、船舶调度' };
  expect(intakeTags(m, [s], [])).toEqual([]);
});

it('keeps simultaneous arrivals, missing triggers and duplicate versions out of the measurable upper bound', () => {
  const input = [
    { ...raw, family: 'f', ingestedAt: '1' },
    { ...raw, id: '2', family: 'f' },
    { ...raw, id: '3', ingestedAt: '2', family: 'g' },
    { ...raw, id: '4', ingestedAt: '3' },
  ];
  const r = intakeStudy({
    workspace: ws,
    input,
    catalog: [],
    deny: new Set(),
    refs: [],
    finished: new Map([
      [id, '1b'],
      ['2', '2b'],
      ['3', '2b'],
    ]),
    receipts: new Map([['4', raw.title]]),
    base: { first: [], back: [] },
  });
  expect(r.opportunity).toEqual({ target: 4, noDirectory: 4, needDiscovery: 4, triggered: 4, reachable: 1 });
});

import { registerFailedIntake } from '../../../src/modules/meeting-notes/scope/intakeScope.js';
import { readIntake } from '../../../scripts/knowledge/meeting-intake.js';
it('recovers only a verified meeting failure and ignores claims in the event payload', async () => {
  const classify = vi.fn();
  const query = vi
    .fn()
    .mockResolvedValueOnce({ rows: [] })
    .mockResolvedValueOnce({ rows: [{ ws, meeting: id }] });
  const subscribe = vi.fn(),
    logError = vi.fn();
  registerFailedIntake({ subscribe }, { query }, logError, classify);
  expect(subscribe.mock.calls[0][0]).toBe('mn.run.failed');
  const fire = subscribe.mock.calls[0][1];
  await fire({ error: 'sensitive' });
  await fire({ runId: scope, workspace: 'other' });
  expect(classify).not.toHaveBeenCalled();
  await fire({ runId: scope, workspace: 'other' });
  expect(classify).toHaveBeenCalledWith(ws, [id]);
  const [sql, params] = query.mock.calls[0];
  expect(params).toEqual([scope]);
  for (const check of [
    "r.state='failed'",
    "r.module='mn'",
    "r.scope_kind='meeting'",
    'a.workspace_id=r.workspace_id',
    'mn_scope_members',
    'r.finished_at>=r.started_at',
  ])
    expect(sql).toContain(check);
  query.mockRejectedValueOnce(new Error('private'));
  await fire({ runId: scope });
  expect(logError).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(logError.mock.calls)).not.toContain('private');
});
it('counts an audited share and a failed analysis separately from a channel import and never counts twice', async () => {
  const query = vi.fn().mockResolvedValue({
    rows: [
      { id, title: raw.title, imported: true, failed: true },
      { id: '2', title: raw.title, shared: true, failed: true },
      { id: '3', title: raw.title, failed: true },
      { id: '4', title: raw.title },
    ],
  });
  const r = await readIntake({ query }, ws, [id, '2', '3', '4']);
  expect([...r.receipts.keys()]).toEqual([id, '2', '3']);
  expect([...r.sources.values()]).toEqual(['channel', 'share', 'failed']);
  const sql = query.mock.calls[0][0];
  for (const check of [
    "a.metadata->>'titleSource' IS DISTINCT FROM 'summary'",
    'targetWorkspaceId',
    'newMeetingId',
    'shareId',
    'r.workspace_id=$1',
    "r.state='failed'",
    'a.is_hidden IS NOT TRUE',
  ])
    expect(sql).toContain(check);
});
