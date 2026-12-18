import { randomUUID as uid } from 'node:crypto';
import { it, expect, beforeAll, afterAll } from 'vitest';
import { routingTestDatabase } from '../../helpers/routingTestDatabase.js';
import { installReplaySchema } from '../../helpers/storylineReplayDatabase.js';
import { refreshDerived } from '../../../src/modules/meeting-notes/l3/derivedRefresher.js';
import { setCommitmentStatus } from '../../../src/modules/meeting-notes/review/commitmentStatusService.js';
import { rewriteInsertWithIdentity } from '../../../src/modules/meeting-notes/runs/nodeIdentity.js';
import {
  ledgerHistory,
  reportedItems,
  scopeCommitments,
  responsibility,
} from '../../../src/modules/meeting-notes/l3/continuity.js';
import { saveHandover, handoverTimeline } from '../../../src/modules/meeting-notes/l3/handover.js';
import Fastify from 'fastify';
import { readBusinessRelations } from '../../../src/modules/meeting-notes/l3/businessRelations.js';
import { registerLedgerHistory } from '../../../src/modules/meeting-notes/routes/continuity.js';
import { buildStage0 } from '../../../src/modules/meeting-notes/runs/staged/stage0.js';
import { runStage2 } from '../../../src/modules/meeting-notes/runs/staged/stage2.js';
import { recallCandidates } from '../../../src/modules/meeting-notes/runs/staged/stage2Recall.js';

const ws = uid(),
  other = uid();
let f: Awaited<ReturnType<typeof routingTestDatabase>>;
beforeAll(async () => {
  f = await routingTestDatabase([ws, other]);
  await installReplaySchema(f.pool);
});
afterAll(async () => {
  await f?.close();
});
async function sample() {
  const db = f.pool,
    id = uid(),
    first = uid(),
    report = uid(),
    late = uid(),
    person = uid(),
    project = uid();
  await db.query(
    `INSERT INTO assets(workspace_id,id,type,metadata,title) SELECT $1,id,'meeting_note',
 jsonb_build_object('meeting_date','2025-01-0'||i),'虚构例会' FROM unnest($2::text[]) WITH ORDINALITY t(id,i)`,
    [ws, [first, report, late]],
  );
  await db.query("INSERT INTO mn_people(id,workspace_id,canonical_name) VALUES($1,$2,'甲')", [person, ws]);
  await db.query(
    "INSERT INTO mn_commitments(id,workspace_id,meeting_id,person_id,text,state,progress,due_at,source,anchor_turns) VALUES($1,$2,$3,$4,'北区报告','on_track',0,'2025-02-01Z','staged','{2}')",
    [id, ws, first, person],
  );
  const read = async () => {
    await refreshDerived(db, [{ type: 'mn.commitment', id }]);
    return (await db.query('SELECT * FROM mn_commitments WHERE id=$1', [id])).rows[0];
  };
  const add = async (meeting: string, rel: string, attrs = {}) => {
    await db.query(
      `INSERT INTO mn_relations(workspace_id,src_type,src_id,dst_type,dst_id,rel,layer,meeting_id,meeting_date,evidence,attrs,created_by)
   SELECT $1,'mn.meeting',$2,'mn.commitment',$3,$4,'L2',$2,meeting_date,'[{"turn":3}]',$5,'llm' FROM v_mn_meeting WHERE id=$2::uuid::text AND workspace_id=$1`,
      [ws, meeting, id, rel, attrs],
    );
    return read();
  };
  return { db, first, report, late, person, project, read, add, id };
}
it('普通汇报不重开终态，明确人工恢复仍生效', async () => {
  for (const [rel, state] of [
    ['completes', 'done'],
    ['cancels', 'cancelled'],
  ]) {
    const { add, db, id, report, late, read } = await sample();
    await add(report, rel);
    const closed = await add(late, 'progresses', { new_due: '2025-03-01T12:00:00Z' });
    expect(closed.state).toBe(state);
    expect(closed.due_at.toISOString()).toContain('2025-02-01');
    await setCommitmentStatus(db, id, { status: 'on_track' }, { workspaceId: ws });
    expect((await read()).state).toBe('on_track');
    await setCommitmentStatus(db, id, { status: 'slipped' }, { workspaceId: ws });
    expect((await read()).state).toBe('slipped');
    await setCommitmentStatus(db, id, { status: 'cancelled' }, { workspaceId: ws });
    expect((await read()).state).toBe('cancelled');
  }
});
it('撤回延期还原旧期限，顺序和重放不改变结果', async () => {
  const { id, add, db, report, read } = await sample();
  expect(
    (await add(report, 'progresses', { new_due: '2025-03-01T12:00:00Z', progress: 1 })).due_at.toISOString(),
  ).toContain('2025-03-01');
  await db.query("UPDATE mn_relations SET status='retracted' WHERE dst_id=$1", [id]);
  for (let i = 0; i < 2; i++) {
    const item = await read();
    expect(item.due_at.toISOString()).toContain('2025-02-01');
    expect(item.progress).toBe(0);
  }
});
it('从纯汇报会反查旧承诺，旧承诺可看本次原话，失权和跨区不可回查', async () => {
  const { db, report, first, add, id } = await sample();
  await add(report, 'completes');
  expect(await reportedItems(db, ws, report, null)).toMatchObject([
    { id, meetingId: first, rel: 'completes', turn: 3 },
  ]);
  const result = await ledgerHistory(db, ws, 'commitment', id, {});
  expect(result?.events).toMatchObject([{ meetingId: report, turn: 3, status: 'active' }]);
  expect(await ledgerHistory(db, other, 'commitment', id, {})).toBeUndefined();
  expect(await ledgerHistory(db, ws, 'commitment', id, { scopeId: uid() })).toBeUndefined();
  await db.query('UPDATE assets SET is_hidden=true WHERE id=$1', [report]);
  expect((await ledgerHistory(db, ws, 'commitment', id, {}))?.events).toEqual([]);
  expect(await reportedItems(db, ws, report, null)).toEqual([]);
  await db.query('UPDATE assets SET is_hidden=true WHERE id=$1', [first]);
  expect(await ledgerHistory(db, ws, 'commitment', id, {})).toBeUndefined();
});
it('责任盘点、无主和按人下钻只使用本区有效可见承诺，未知范围无结果', async () => {
  const { db, person, project, first, report, id } = await sample();
  await db.query("INSERT INTO mn_scopes(workspace_id,id,name,kind,slug) VALUES ($1,$2,'北区','project',$3)", [
    ws,
    project,
    uid(),
  ]);
  await db.query(
    'INSERT INTO mn_scope_members(workspace_id,scope_id,meeting_id) VALUES ($1,$2,$3),($1,$2,$4)',
    [ws, project, first, report],
  );
  await db.query(
    "INSERT INTO mn_commitments(workspace_id,meeting_id,node_status,text,state) VALUES($1,$2,'active','无主','on_track'),($1,$2,'retracted','过期','done'),($1,$3,'active','不可见','done')",
    [ws, first, report],
  );
  await db.query('UPDATE assets SET is_hidden=true WHERE id=$1', [report]);
  const rows = await scopeCommitments(db, ws, project, {});
  expect(rows).toHaveLength(2);
  expect(responsibility(rows)).toMatchObject({
    unowned: 1,
    items: [{ personId: person, total: 1, open: 1 }],
  });
  expect(await scopeCommitments(db, ws, project, { personId: person })).toMatchObject([{ id }]);
  expect(await scopeCommitments(db, other, project, {})).toEqual([]);
  expect(await scopeCommitments(db, ws, 'unknown', {})).toEqual([]);
});
it('按具体承诺移交，区分获知日和生效日，重复提交与撤销安全，不能越区或转给不在场者', async () => {
  const { db, first, report, person, add, id, read } = await sample();
  const next = uid(),
    actor = uid(),
    key = uid(),
    late = uid();
  await db.query(
    'ALTER TABLE mn_people ADD COLUMN IF NOT EXISTS metadata jsonb; ALTER TABLE mn_meeting_participants ADD COLUMN IF NOT EXISTS status text; CREATE TABLE IF NOT EXISTS workspace_members(workspace_id uuid,user_id uuid)',
  );
  await db.query('INSERT INTO workspace_members VALUES($1,$2)', [ws, actor]);
  await db.query("INSERT INTO mn_people(id,workspace_id,canonical_name) VALUES($1,$2,'乙')", [next, ws]);
  await db.query(
    "INSERT INTO mn_meeting_participants(meeting_id,confirmed_person_id,status) VALUES($1,$2,'confirmed')",
    [report, next],
  );
  await add(report, 'progresses');
  const request = {
    action: 'transfer' as const,
    meetingId: report,
    from: person,
    to: next,
    effective: '2025-01-05T00:00:00Z',
  };
  await expect(saveHandover(db, other, actor, id, key, request)).rejects.toThrow();
  await expect(saveHandover(db, ws, actor, id, late, { ...request, to: uid() })).rejects.toThrow();
  const change = await saveHandover(db, ws, actor, id, key, request);
  await saveHandover(db, ws, actor, id, key, request);
  const replay = rewriteInsertWithIdentity(
    'INSERT INTO mn_commitments(workspace_id,meeting_id,person_id,text,state,progress) VALUES ($1,$2,$3,$4,$5,$6)',
    [ws, first, person, '北区报告', 'on_track', 0],
    { id, anchorTurns: [2] },
  );
  await db.query(replay.sql, replay.params);
  expect((await read()).person_id).toBe(next);
  expect(await handoverTimeline(db, ws, id, null, {})).toMatchObject([{ owner: '乙' }]);
  expect(await handoverTimeline(db, ws, id, null, { asOf: '2025-01-04Z' })).toEqual([]);
  expect(await handoverTimeline(db, ws, id, null, { knownAt: '2025-01-06Z' })).toEqual([]);
  const third = uid();
  await db.query("INSERT INTO mn_people(id,workspace_id,canonical_name) VALUES($1,$2,'丙')", [third, ws]);
  await db.query(
    "INSERT INTO mn_meeting_participants(meeting_id,confirmed_person_id,status) VALUES($1,$2,'confirmed')",
    [report, third],
  );
  await saveHandover(db, ws, actor, id, uid(), {
    ...request,
    from: next,
    to: third,
    effective: '2025-01-07T00:00:00Z',
  });
  expect((await read()).person_id).toBe(third);
  await saveHandover(db, ws, actor, id, uid(), { action: 'withdraw', eventId: change.id });
  expect((await read()).person_id).toBe(person);
  expect((await handoverTimeline(db, ws, id, null, {})).map((t) => t.status)).toEqual([
    'blocked',
    'retracted',
  ]);
  const future = { ...request, effective: '2099-01-01T00:00:00Z' };
  await saveHandover(db, ws, actor, id, uid(), future);
  expect((await read()).person_id).toBe(person);
  expect((await handoverTimeline(db, ws, id, null, {}))[0].status).toBe('scheduled');
  await expect(saveHandover(db, ws, actor, id, uid(), future)).rejects.toThrow();
});
it('假设、决策双向定位，撤销关联即消失，替代决定仍能回看', async () => {
  const { db, first, report } = await sample();
  const old = uid(),
    now = uid(),
    hyp = uid();
  await db.query(
    `INSERT INTO mn_decisions(id,workspace_id,meeting_id,title,is_current) VALUES ($1,$2,$3,'旧',false),($4,$2,$5,'新',true)`,
    [old, ws, first, now, report],
  );
  await db.query("INSERT INTO mn_assumptions(id,workspace_id,meeting_id,text) VALUES ($1,$2,$3,'假设')", [
    hyp,
    ws,
    first,
  ]);
  await db.query(
    `INSERT INTO mn_relations(workspace_id,src_type,src_id,dst_type,dst_id,rel,layer,meeting_id,created_by) VALUES
 ($1,'mn.assumption',$2,'mn.decision',$3,'underpins','L1',$4,'llm'),($1,'mn.decision',$5,'mn.decision',$3,'supersedes','L2',$6,'llm')`,
    [ws, hyp, old, first, now, report],
  );
  expect((await ledgerHistory(db, ws, 'assumption', hyp, {}))?.events[0].related?.id).toBe(old);
  expect((await ledgerHistory(db, ws, 'decision', old, {}))?.events.map((e) => e.related?.id)).toEqual([
    now,
    hyp,
  ]);
  await db.query("UPDATE mn_relations SET status='retracted' WHERE src_id=$1", [hyp]);
  expect((await ledgerHistory(db, ws, 'assumption', hyp, {}))?.events).toEqual([]);
});

it('无分组纯汇报经过真实候选 SQL、Stage 2 落边、派生和版本化历史查询，重投仍只完成一次', async () => {
  const { db, first, report, id, read, project } = await sample();
  const quote = '甲乙丙虚构北区联调测试交付物已验收';
  await db.query('UPDATE mn_commitments SET text=$2 WHERE id=$1', [id, quote.slice(0, -3)]);
  const stage0 = buildStage0({ content: quote });
  const resolved = {
    skeleton: { decisions: [], commitments: [], assumptions: [], openQuestions: [], risks: [], claims: [] },
  } as never;
  const deps = {
    db,
    llm: {
      completeWithSystem: async () =>
        JSON.stringify({
          relations: [{ src: 'M', dst: 'H01', anchorTurns: [1], confidence: 0.99, rel: 'completes', quote }],
        }),
    },
  } as never;
  const args = { meetingId: report, stage0, resolved };
  for (let n = 0; n < 2; n++) {
    const recall = await recallCandidates(deps, args);
    expect(recall.stats.errors.filter((e) => e.startsWith('commitment:'))).toEqual([]);
    expect(recall.candidates.map((c) => c.id)).toEqual([id]);
    const result = await runStage2(deps, { ...args, recall, persistedIds: {}, runId: null });
    expect(result.stats.active).toBe(1);
    expect((await read()).state).toBe('done');
  }
  const app = Fastify();
  let workspace: string | null = ws;
  app.addHook('onRequest', async (req) => {
    req.auth = {
      via: 'session',
      workspace: workspace ? { id: workspace } : null,
      user: { id: uid() },
    } as never;
  });
  registerLedgerHistory(app, async (workspaceId, fn) => {
    const c = await db.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SET LOCAL app.workspace_id = '${workspaceId}'`);
      return await fn(c);
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });
  try {
    const path = '/ledger/commitments/' + id + '/history';
    const res = await app.inject(path);
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({
      snapshot: 'current',
      item: { meetingId: first, state: 'done' },
      events: [{ meetingId: report, turn: 1, rel: 'completes' }],
    });
    expect((await app.inject(path + '?scopeId=' + uid())).statusCode).toBe(404);
    workspace = other;
    expect((await app.inject(path)).statusCode).toBe(404);
    workspace = null;
    expect((await app.inject(path)).statusCode).toBe(403);
  } finally {
    await app.close();
  }
  await db.query("INSERT INTO mn_scopes(workspace_id,id,name,kind,slug) VALUES ($1,$2,'隔离','project',$3)", [
    ws,
    project,
    uid(),
  ]);
  await db.query('INSERT INTO mn_scope_members(workspace_id,scope_id,meeting_id) VALUES ($1,$2,$3)', [
    ws,
    project,
    first,
  ]);
  expect((await recallCandidates(deps, args)).candidates[0].projectConflict).toBe(true);
  expect((await ledgerHistory(db, ws, 'commitment', id, {}))?.events).toHaveLength(1);
  expect((await ledgerHistory(db, ws, 'commitment', id, { scopeId: project }))?.events).toHaveLength(0);
  const points = [{ kind: 'commitment', id, meetingId: first, text: quote }];
  expect(await readBusinessRelations(db, ws, null, points)).toMatchObject([
    { meetingId: report, rel: 'completes' },
  ]);
  expect(await readBusinessRelations(db, ws, project, points)).toHaveLength(0);
  await db.query('INSERT INTO mn_scope_members(workspace_id,scope_id,meeting_id) VALUES ($1,$2,$3)', [
    ws,
    project,
    report,
  ]);
  expect((await ledgerHistory(db, ws, 'commitment', id, { scopeId: project }))?.events).toHaveLength(1);
});
it('旧数据自带终态且没有原始完成边时，普通进展也不能重开', async () => {
  const { db, id, add, report } = await sample();
  await db.query("UPDATE mn_commitments SET state='done',source='oneshot',progress=1 WHERE id=$1", [id]);
  const c = await add(report, 'progresses', { new_due: '2026-01-02T00:00:00Z' });
  expect(c.state).toBe('done');
  expect(c.progress).toBe(1);
  expect(c.due_at.toISOString()).toContain('2025-02-01');
});
it('同场两笔交付各自履约，迟到的旧进度不覆盖关闭，撤回后恢复原进度', async () => {
  const { db, id, report, first, late, add, read } = await sample();
  const second = uid();
  await db.query(
    "INSERT INTO mn_commitments(id,workspace_id,meeting_id,text,state,progress,source) VALUES($1,$2,$3,'南区报告','on_track',0,'staged')",
    [second, ws, first],
  );
  await add(late, 'completes');
  await add(report, 'progresses', { progress: 0, new_due: '2025-02-20' });
  await db.query(
    `INSERT INTO mn_relations(workspace_id,src_type,src_id,dst_type,dst_id,rel,layer,meeting_id,meeting_date,evidence,created_by)
 SELECT $1,'mn.meeting',$2,'mn.commitment',$3,'progresses','L2',$2,meeting_date,'[{"turn":4}]','llm'
 FROM v_mn_meeting WHERE id=$2::uuid::text AND workspace_id=$1`,
    [ws, late, second],
  );
  await refreshDerived(db, [{ type: 'mn.commitment', id: second }]);
  const batch = await reportedItems(db, ws, late, null);
  expect(batch).toHaveLength(2);
  expect(batch).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id, state: 'done' }),
      expect.objectContaining({ id: second, state: 'on_track' }),
    ]),
  );
  expect(
    (await ledgerHistory(db, ws, 'commitment', id, { asOf: '2025-01-02T12:00:00Z' }))?.events,
  ).toHaveLength(1);
  await db.query("UPDATE mn_relations SET status='retracted' WHERE dst_id=$1 AND rel='completes'", [id]);
  const restored = await read();
  expect(restored.state).toBe('on_track');
  expect(new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney' }).format(restored.due_at)).toBe(
    '2025-02-20',
  );
});
