import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { PoolClient } from 'pg';
import { getClient } from '../../../src/db/connection.js';
import { runRosterInventory, previewRoster } from '../../../src/modules/meeting-notes/hygiene/rosterInventory.js';
import {
  bindUnresolvedMention,
  listUnresolvedMentions,
  rejectMentionCandidate,
} from '../../../src/modules/meeting-notes/review/unresolvedReviewService.js';
import type { DatabaseAdapter } from '../../../src/modules/meeting-notes/types.js';

let tx: PoolClient;
let ws: string, other: string;
const db: DatabaseAdapter = {
  query: (sql, params) => tx.query(sql, params),
  withWorkspace: async (workspace, fn) => {
    expect(workspace).toBe(ws);
    return fn(tx);
  },
};
beforeEach(async () => {
  tx = await getClient();
  await tx.query('BEGIN');
  ws = randomUUID();
  other = randomUUID();
  const user = randomUUID();
  await tx.query("INSERT INTO users(id, email, name) VALUES ($1,$2,'测试')", [user, user + '@example.test']);
  for (const id of [ws, other])
    await tx.query(
      `INSERT INTO workspaces(id,name,slug,owner_id,settings) VALUES ($1,'test',$2,$3,'{"meetingRosterAuto":true}')`,
      [id, id, user],
    );
});
afterEach(async () => {
  await tx.query('ROLLBACK');
  tx.release();
});

async function meeting(content: string, workspace = ws) {
  const id = randomUUID();
  await tx.query(
    `INSERT INTO assets(id,title,content,type,content_type,workspace_id,metadata)
    VALUES ($1,'测试',$2,'meeting_minutes','txt',$3,'{"analysis":{"_generated":{"by":"staged"}}}')`,
    [id, content, workspace],
  );
  return id;
}
async function mention(id: string, name: string, workspace = ws) {
  await tx.query(
    'INSERT INTO mn_unresolved_mentions(workspace_id,meeting_id,raw_name,normalized_name) VALUES ($1,$2,$3,$3)',
    [workspace, id, name],
  );
}

it('只写本区，一次确认，补齐历史五种引用，保留撤回和人工归属，重跑无增量', async () => {
  const name = '陈清禾';
  const a = await meeting(name + '(00:01:00): 先定范围'),
    b = await meeting(name + '(00:02:10): 本周交付');
  const c = await meeting('请陈清禾跟进');
  const d = await meeting(name + '(00:03:10): 其他工作区', other);
  await mention(a, name);
  await mention(c, name);
  await mention(d, name, other);
  const p = randomUUID();
  await tx.query("INSERT INTO mn_people(id,canonical_name,workspace_id) VALUES ($1,'原负责人',$2)", [p, ws]);
  await tx.query(
    `INSERT INTO mn_commitments(workspace_id,meeting_id,raw_name,text,source,person_id,node_status)
    VALUES ($1,$2,$3,'test','staged',null,'active'),($1,$2,$3,'test','staged',$4,'active'),($1,$2,$3,'test','staged',null,'retracted')`,
    [ws, c, name, p],
  );
  await tx.query(
    "INSERT INTO mn_decisions(workspace_id,meeting_id,proposer_raw_name,title,source) VALUES($1,$2,$3,'test','staged')",
    [ws, a, name],
  );
  await tx.query(
    "INSERT INTO mn_open_questions(workspace_id,first_raised_meeting_id,owner_raw_name,text,source) VALUES($1,$2,$3,'test','staged')",
    [ws, b, name],
  );
  await tx.query(
    "INSERT INTO mn_claims(workspace_id,meeting_id,speaker_raw_name,text,source) VALUES($1,$2,$3,'test','staged')",
    [ws, b, name],
  );
  await tx.query(
    "INSERT INTO mn_stances(workspace_id,meeting_id,raw_name,text,stance,source) VALUES($1,$2,$3,'test','support','staged')",
    [ws, b, name],
  );
  expect((await previewRoster(tx, ws)).filter((p) => p.action === 'create')).toHaveLength(1);
  expect((await tx.query('SELECT id FROM mn_people WHERE workspace_id=$1', [ws])).rows).toHaveLength(1);
  expect(await runRosterInventory(db, ws)).toMatchObject({ created: 1, confirmed: 2, resolved: 2, backfilled: 5 });
  const people = (await tx.query('SELECT * FROM mn_people WHERE workspace_id=$1 AND canonical_name=$2', [ws, name]))
    .rows;
  expect(people).toHaveLength(1);
  const person = people[0];
  expect(person.metadata.person_kind).toBe('person');
  expect(person.content_entity_id).toBeTruthy();
  expect(
    (await tx.query('SELECT person_id FROM mn_commitments WHERE workspace_id=$1', [ws])).rows.map((r) => r.person_id),
  ).toEqual(expect.arrayContaining([person.id, p, null]));
  expect(
    (await tx.query('SELECT metadata FROM assets WHERE id=$1', [a])).rows[0].metadata.participants[0].confirmedPersonId,
  ).toBe(person.id);
  expect(
    (await tx.query('SELECT * FROM mn_meeting_participants WHERE meeting_id=ANY($1::text[])', [[c, d]])).rows,
  ).toHaveLength(0);
  expect(
    (await tx.query('SELECT status FROM mn_unresolved_mentions WHERE workspace_id=$1', [other])).rows[0].status,
  ).toBe('pending');
  expect(await runRosterInventory(db, ws)).toMatchObject({ created: 0, confirmed: 0, resolved: 0, backfilled: 0 });
});

it('单场集中复核，同场副本不升级，忽略和驳回受保护，新增独立证据再绑定', async () => {
  const name = '孙辰星';
  const a = await meeting(name + '(00:01:00): 开会\n王俊安(00:03:00): 进度');
  const b = await meeting(name + '(00:01:00): 摘录\n王俊安(00:04:00): 预算');
  await tx.query(
    "INSERT INTO mn_meeting_same_as(workspace_id,meeting_id,canonical_meeting_id,reason,source) VALUES($1,$2,$3,'manual','manual')",
    [ws, b, a],
  );
  await tx.query("INSERT INTO mn_name_ignore(workspace_id,normalized_name) VALUES($1,'王俊安')", [ws]);
  await mention(await meeting('另一工作区', other), name, other);
  await runRosterInventory(db, ws);
  const results = await listUnresolvedMentions(tx, { workspaceId: ws, status: 'pending' });
  expect(results.length).toBeGreaterThan(0);
  expect(
    results.every((r) => r.workspaceId === ws && r.normalizedName === name && r.rosterReview?.meetings === 1),
  ).toBe(true);
  await runRosterInventory(db, ws);
  expect(await listUnresolvedMentions(tx, { workspaceId: ws })).toHaveLength(results.length);
  const c = await meeting(name + '(00:03:00): 继续\n吴和安(00:03:05): 好');
  await tx.query(
    "INSERT INTO mn_meeting_participants(meeting_id,raw_label,normalized_label,status) VALUES($1,'吴和安','吴和安','rejected')",
    [c],
  );
  expect(await runRosterInventory(db, ws)).toMatchObject({ created: 1, confirmed: 3 });
  expect((await tx.query('SELECT canonical_name FROM mn_people WHERE workspace_id=$1', [ws])).rows).toEqual([
    { canonical_name: name },
  ]);
  expect(
    (
      await tx.query("SELECT status FROM mn_meeting_participants WHERE meeting_id=$1 AND normalized_label='吴和安'", [
        c,
      ])
    ).rows[0].status,
  ).toBe('rejected');
});

it('已知别名显示花名册正名，保留原始标签、既有角色和旧版列表的其他人', async () => {
  const id = await meeting('Yuki(00:00:12): 跟进一下');
  const person = randomUUID();
  await tx.query(
    `INSERT INTO mn_people(workspace_id,id,canonical_name,aliases,metadata)
    VALUES ($1,$2,'王秋宁','{Yuki}','{"person_kind":"person"}')`,
    [ws, person],
  );
  await tx.query(`UPDATE assets SET metadata=jsonb_set(metadata,'{analysis,participants}',$2::jsonb) WHERE id=$1`, [
    id,
    JSON.stringify([null, '张小新', { id: 'local:user', name: 'Yuki', role: '主持人' }]),
  ]);
  expect(await runRosterInventory(db, ws)).toMatchObject({ created: 0, confirmed: 1 });
  const { rows } = await tx.query(
    "SELECT metadata->'participants' AS list FROM assets WHERE workspace_id=$1 AND id=$2",
    [ws, id],
  );
  expect(rows[0].list).toEqual([
    null,
    '张小新',
    { id: person, confirmedPersonId: person, rawLabel: 'Yuki', name: '王秋宁', role: '主持人' },
  ]);
});

it('有冲突时只排未确认项，绝不重开已确认的实名发言', async () => {
  const id = await meeting('王秋宁(00:00:12): 进度');
  const pending = await meeting('王秋宁@乙公司(00:00:12): 继续');
  const person = randomUUID();
  await tx.query(
    `INSERT INTO mn_people(workspace_id,id,canonical_name,org,metadata)
    VALUES ($1,$2,'王秋宁','甲公司','{"person_kind":"person"}')`,
    [ws, person],
  );
  await tx.query(
    `INSERT INTO mn_meeting_participants(meeting_id,raw_label,normalized_label,status,confirmed_person_id)
    VALUES ($1,'王秋宁','王秋宁','confirmed',$2)`,
    [id, person],
  );
  expect(await runRosterInventory(db, ws)).toMatchObject({ review: 1, confirmed: 0 });
  expect((await listUnresolvedMentions(tx, { workspaceId: ws })).map((r) => r.meetingId)).toEqual([pending]);
});

it('迟到的历史引用也能回填，缺少原文、已驳回及人工写入的任务保持原样', async () => {
  const name = '陈清禾';
  const first = await meeting(name + '(00:00:12): 进度');
  await mention(first, name);
  await meeting(name + '(00:00:23): 明天答复');
  expect(await runRosterInventory(db, ws)).toMatchObject({ created: 1, confirmed: 2 });
  const later = await meeting('请陈清禾跟进');
  const unrelated = await meeting('请会后跟进');
  const rejected = await meeting('请陈清禾安排');
  await mention(rejected, name);
  await tx.query(
    `UPDATE mn_unresolved_mentions SET metadata='{"rejected_ids":["no"]}' WHERE workspace_id=$1 AND meeting_id=$2`,
    [ws, rejected],
  );
  for (const id of [first, later, unrelated, rejected]) {
    await tx.query(
      `INSERT INTO mn_commitments(workspace_id,meeting_id,raw_name,text,source) VALUES($1,$2,$3,'test','staged')`,
      [ws, id, name],
    );
  }
  await tx.query(
    `INSERT INTO mn_commitments(workspace_id,meeting_id,raw_name,text,source) VALUES($1,$2,$3,'test','human_edit')`,
    [ws, later, name],
  );
  expect(await runRosterInventory(db, ws)).toMatchObject({ created: 0, confirmed: 0, backfilled: 2 });
  expect(
    (await tx.query("SELECT person_id FROM mn_commitments WHERE workspace_id=$1 AND source='human_edit'", [ws])).rows[0]
      .person_id,
  ).toBeNull();
  const { rows } = await tx.query(
    'SELECT meeting_id FROM mn_commitments WHERE workspace_id=$1 AND person_id IS NOT NULL',
    [ws],
  );
  expect(new Set(rows.map((r) => r.meeting_id))).toEqual(new Set([first, later]));
  expect(await runRosterInventory(db, ws)).toMatchObject({ backfilled: 0 });
});

it('保留会议内仍被行动项引用的本地标识，补齐实名和全局 ID', async () => {
  const id = await meeting('王秋宁(00:00:12): 跟进一下');
  const person = randomUUID();
  await tx.query(
    `INSERT INTO mn_people(workspace_id,id,canonical_name,metadata)
    VALUES ($1,$2,'王秋宁','{"person_kind":"person"}')`,
    [ws, person],
  );
  await tx.query(
    `UPDATE assets SET metadata=jsonb_set(jsonb_set(metadata,'{participants}',
    '[{"id":"local:action","name":"王秋宁","role":"仅本场，身份待核"}]'),'{analysis,summary}',
    '{"actionItems":[{"assignee":"local:action"}]}') WHERE id=$1`,
    [id],
  );
  expect(await runRosterInventory(db, ws)).toMatchObject({ created: 0, confirmed: 1 });
  const { rows } = await tx.query(
    "SELECT metadata->'participants' AS list FROM assets WHERE workspace_id=$1 AND id=$2",
    [ws, id],
  );
  expect(rows[0].list).toEqual([{ id: 'local:action', confirmedPersonId: person, rawLabel: '王秋宁', name: '王秋宁' }]);
});

it('未启用、隐藏、人工稿、处理中会议都不贡献自动建档证据', async () => {
  await meeting('罗欣悦(00:00:01): 第一场');
  const hidden = await meeting('罗欣悦(00:00:01): 隐藏稿');
  const manual = await meeting('罗欣悦(00:00:02): 人工稿');
  const running = await meeting('罗欣悦(00:00:03): 分析中');
  await tx.query('UPDATE assets SET is_hidden=true WHERE id=$1', [hidden]);
  await tx.query("UPDATE assets SET metadata=jsonb_set(metadata,'{analysis,manualOverride}','true') WHERE id=$1", [
    manual,
  ]);
  await tx.query(
    `INSERT INTO mn_runs (workspace_id,scope_id,scope_kind,state,axis,triggered_by)
    VALUES($1,$2,'meeting','running','all','auto')`,
    [ws, running],
  );
  await tx.query(`UPDATE workspaces SET settings='{}' WHERE id=$1`, [ws]);
  expect(await runRosterInventory(db, ws)).toBeUndefined();
  expect(await listUnresolvedMentions(tx, { workspaceId: ws })).toHaveLength(0);
  await tx.query(`UPDATE workspaces SET settings='{"meetingRosterAuto":true}' WHERE id=$1`, [ws]);
  expect(await runRosterInventory(db, ws)).toMatchObject({ created: 0, confirmed: 0, review: 1 });
  expect(await listUnresolvedMentions(tx, { workspaceId: ws })).toHaveLength(1);
});

it('旧复核页无法覆盖盘点结果，切换工作区后无法操作旧工作区的候选', async () => {
  const a = await meeting('陈清禾(00:00:12): 方案');
  await meeting('陈清禾(00:00:20): 进度');
  await mention(a, '陈清禾');
  const [row] = await listUnresolvedMentions(tx, { workspaceId: ws });
  const wrong = randomUUID();
  await tx.query("INSERT INTO mn_people(id,workspace_id,canonical_name) VALUES ($1,$2,'陈玉明')", [wrong, ws]);
  await expect(bindUnresolvedMention(tx, row.id, wrong, { workspaceId: other })).rejects.toMatchObject({
    code: 'NOT_FOUND',
  });
  expect(await rejectMentionCandidate(tx, row.id, wrong, other)).toBe(false);
  await runRosterInventory(db, ws);
  await expect(bindUnresolvedMention(tx, row.id, wrong, { workspaceId: ws })).rejects.toMatchObject({
    code: 'NOT_FOUND',
  });
  expect(await rejectMentionCandidate(tx, row.id, wrong, ws)).toBe(false);
  expect((await tx.query('SELECT aliases FROM mn_people WHERE id=$1', [wrong])).rows[0].aliases).toEqual([]);
});

it('只展示本工作区仍有效的候选，历史缓存不能把外区姓名带回来', async () => {
  const id = await meeting('讨论安排');
  await mention(id, '李老师');
  const here = randomUUID(), there = randomUUID();
  await tx.query(`INSERT INTO mn_people(id,workspace_id,canonical_name)
    VALUES ($1,$2,'本区成员'), ($3,$4,'其他区成员')`, [here,ws,there,other]);
  const candidates = [
    { id: there, name: '其他区成员', tier: 'ambiguous', score: .6 },
    { id: here, name: '本区成员', tier: 'ambiguous', score: .5 },
    { id: 'invalid', name: '未知', tier: 'ambiguous', score: .4 },
  ];
  await tx.query('UPDATE mn_unresolved_mentions SET candidates=$2 WHERE workspace_id=$1', [ws,JSON.stringify(candidates)]);
  const [row] = await listUnresolvedMentions(tx, {workspaceId:ws});
  expect(row.candidates).toEqual([candidates[1]]);
  await expect(bindUnresolvedMention(tx,row.id,there,{workspaceId:ws})).rejects.toMatchObject({code:'PERSON_NOT_FOUND'});
});
