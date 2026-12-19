import {readFileSync} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { routingTestDatabase } from '../../helpers/routingTestDatabase.js';
import { createEntry, addAlias, mergeEntries, undoMerge } from '../../../src/kernel/registry/index.js';
import { assignStorylineTopic, readStorylineEvidence } from '../../../src/modules/content-library/storylines/topics.js';
import { planSubjectRoutes, routeLineInput, type RoutingCandidate, type ConfirmedRoute } from '../../../src/modules/content-library/storylines/ruleRouting.js';
import { ingestTopicLineage } from '../../../src/modules/content-library/storylines/repository.js';
import { loadRoutingInputs, previewRouting } from '../../../src/modules/content-library/storylines/routingInputs.js';

const ws = randomUUID(), other = randomUUID(), scope = randomUUID();
let fixture: Awaited<ReturnType<typeof routingTestDatabase>>;
beforeAll(async () => { fixture = await routingTestDatabase([ws, other]); });
afterAll(async () => { await fixture?.close(); });

it('只加载当前工作区的确认路由和可用证据，禁用、跨域、撤回及未释放的文档不参算，确认议题可合并和撤销', async () => {
  const db = await fixture.pool.connect();
  try {
    await db.query('BEGIN');
    for (const owner of [ws, other]) {
      await db.query("SELECT set_config('app.workspace_id',$1,true)", [owner]);
      const subject = await createEntry(db, owner, { name: '银行', kind: 'entity', role: 'subject', state: 'confirmed' });
      await addAlias(db, owner, subject.id, '银小贝');
      const person = await createEntry(db, owner, { name: '某联系人', kind: 'entity', role: 'person', state: 'confirmed' });
      await addAlias(db, owner, person.id, '银小贝');
      for (const state of ['candidate', 'confirmed'] as const) {
        const topic = await createEntry(db, owner, { name: state, kind: 'topic', role: 'issue', state });
        await db.query("INSERT INTO content_dashboard_config VALUES ($1,'route',$2,$3,$4,$5)", [owner, state, {
          subjectsAny: ['银行'], priority: 10, matchAny: ['增长'], signal: 'high',
        }, topic.id, subject.id]);
      }
      await db.query(`INSERT INTO assets SELECT $1,id,'银小贝增长','{}','public',false,false
          FROM unnest(ARRAY['public','hidden','secret','deferred','removed']) id`, [owner]);
      await db.query(`UPDATE assets SET is_hidden=(id='hidden'),is_deleted=(id='removed'),
        confidentiality=CASE WHEN id='secret' THEN 'secret' ELSE 'public' END WHERE workspace_id=$1`, [owner]);
      await db.query(`INSERT INTO content_document_candidates SELECT workspace_id,id,
        CASE WHEN id='deferred' THEN 'deferred' ELSE 'cited' END FROM assets WHERE workspace_id=$1`, [owner]);
      const meeting = randomUUID();
      await db.query("INSERT INTO assets(workspace_id,id,confidentiality) VALUES ($1,$2,'internal')", [owner,meeting]);
      await db.query("INSERT INTO v_mn_meeting VALUES ($1,$2,'银行集团','2026-01-01T12:00:00+08:00')", [owner,meeting]);
      await db.query("INSERT INTO v_question_ledger VALUES ($1,'q1','银行集团如何增长',$3,ARRAY[$2]::uuid[])", [owner,scope,meeting]);
    }
    await db.query("SELECT set_config('app.workspace_id',$1,true)", [ws]);
    const input = await loadRoutingInputs(db, ws, null);
    expect(input.candidates.map(n => [n.kind, n.id])).toEqual([['document', 'public'], ['meeting_question', 'q1']]);
    expect(input.candidates[1].at).toBe('2026-01-01T04:00:00.000Z');
    await db.query("SET LOCAL TIME ZONE 'Australia/Sydney'");
    expect((await loadRoutingInputs(db, ws, null)).candidates).toEqual(input.candidates);
    expect(previewRouting(input.rules, input.candidates)).toMatchObject({ rules: 1, examined: 2, matched: 2, memberships: 2 });
    expect((await loadRoutingInputs(db, ws, scope)).candidates.map(n => n.id)).toEqual(['q1']);
    expect((await loadRoutingInputs(db, ws, randomUUID())).candidates).toEqual([]);
    for (const [id, metadata] of [
      ['group', { scopeId: scope, discussion: { subjects: ['过时主体'], summary: '银行增长' }, qualityReview: { needsResplit: true } }],
      ['dm', { discussion: { isDM: true } }],
      ['archived', { qualityReview: { archivedBySelfHeal: true } }],
    ] as const) {
      await db.query(`INSERT INTO assets(workspace_id,id,title,metadata,confidentiality,source_kind)
        VALUES ($1,$2,'群讨论',$3,'public','discussion')`, [ws,id,metadata]);
    }
    const groups = await loadRoutingInputs(db, ws, scope, ['discussion']);
    expect(groups.candidates.map(n => [n.id,n.subjects])).toEqual([['group',['银行']]]);
    expect(previewRouting(groups.rules, groups.candidates)).toMatchObject({ matched: 1 });
    const original = input.rules[0].topicId;
    const target = await createEntry(db, ws, { name: '合并议题', kind: 'topic', role: 'issue', state: 'confirmed' });
    const merge = await mergeEntries(db, ws, original, target.id);
    expect((await loadRoutingInputs(db, ws, null)).rules[0].topicId).toBe(target.id);
    await undoMerge(db, ws, merge.id);
    expect((await loadRoutingInputs(db, ws, null)).rules[0].topicId).toBe(original);
  } finally {
    await db.query('ROLLBACK');
    db.release();
  }
});

it('规则更新挂接已确认议题、同步自动名称，保留人工命名、人工清空、固定成员与既有合并', async () => {
  const db = await fixture.pool.connect();
  try {
    await db.query('BEGIN');
    await db.query("SELECT set_config('app.workspace_id',$1,true)", [ws]);
    const original = await createEntry(db, ws, { name: '早期议题', kind: 'topic', state: 'confirmed' });
    const route: ConfirmedRoute = { id: 'stable', subjectId: randomUUID(), topicId: original.id, label: 'A',
      subjectsAny: ['银行'], priority: 10, matchAny: ['调整'], signal: 'high' };
    const doc: RoutingCandidate = { id: 'doc', kind: 'document', title: '调整', at: '2026-01-01', subjects: ['银行'] };
    const save = (r: ConfirmedRoute, nodes: RoutingCandidate[]) => ingestTopicLineage(db, {
      workspaceId: ws, scopeId: scope, topics: [routeLineInput({ route: r, nodes })],
    });
    await save(route, [doc]);
    const id = (await db.query('SELECT id FROM content_storylines WHERE workspace_id=$1 AND scope_id=$2', [ws, scope])).rows[0].id;
    expect((await readStorylineEvidence(db, ws, id))?.topicId).toBe(original.id);
    await db.query("UPDATE content_storyline_members SET pinned=true, event=$1 WHERE storyline_id=$2", [{ manual: true }, id]);
    await save({ ...route, label: 'Z' }, [{ ...doc, id: 'second' }]);
    const line = async () => (await db.query('SELECT id,label,topic_assignment,topic_id,mention_count,merged_into FROM content_storylines WHERE id=$1', [id])).rows[0];
    expect(await line()).toMatchObject({ id, label: 'Z', mention_count: 2 });
    expect((await readStorylineEvidence(db, ws, id))?.members.find(m => m.sourceId === 'doc')?.event).toEqual({ manual: true });
    await db.query("UPDATE content_storylines SET label='人工命名',label_source='manual' WHERE id=$1", [id]);
    await assignStorylineTopic(db, ws, id, null, 'manual');
    await save(route, [{ ...doc, kind: 'discussion' }]);
    expect(await line()).toMatchObject({ label: '人工命名', topic_assignment: 'manual', topic_id: null, mention_count: 3 });
    const target = (await db.query(`INSERT INTO content_storylines(workspace_id,scope_id,topic_key,label)
      VALUES ($1,$2,'manual-target','人工合并') RETURNING id`, [ws, scope])).rows[0].id;
    await db.query('UPDATE content_storylines SET merged_into=$2 WHERE id=$1', [id, target]);
    expect(await save(route, [{ ...doc, id: 'after-merge' }])).toMatchObject({ upserted: 0, membersWritten: 0, skipped: 1 });
    expect(await line()).toMatchObject({ merged_into: target, mention_count: 3 });
  } finally {
    await db.query('ROLLBACK');
    db.release();
  }
});

it('两个主体增量只写一个，重放零写入，强制全量与增量的整线、全部成员和物理 ID 一致', async () => {
  const db = await fixture.pool.connect();
  try {
    await db.query('BEGIN');
    await db.query("SELECT set_config('app.workspace_id',$1,true)", [ws]);
    const routes: ConfirmedRoute[] = [];
    for (const label of ['甲方', '乙方']) {
      const subject = await createEntry(db, ws, { name: label, kind: 'entity', role: 'subject', state: 'confirmed' });
      const topic = await createEntry(db, ws, { name: label + '议题', kind: 'topic', state: 'confirmed' });
      routes.push({ id: label, subjectId: subject.id, topicId: topic.id, label: topic.name,
        subjectsAny: [label], priority: 10, matchAny: ['调整'], signal: 'high' });
    }
    const nodes: RoutingCandidate[] = routes.map(r => ({
      id: r.id, kind: 'document', subjects: r.subjectsAny, title: '调整', at: '2025-08-01',
    }));
    const snapshot = async () => (await db.query(`SELECT s.id,s.scope_id,s.topic_key,s.label,s.label_source,s.topic_id,s.topic_assignment,
        s.health_state,s.last_active_at,s.mention_count,s.merged_into,m.id AS member_id,m.ordinal,m.source_kind,m.source_id,m.role,m.at,m.event,m.pinned
      FROM content_storylines s JOIN content_storyline_members m ON m.storyline_id=s.id AND m.workspace_id=s.workspace_id
      WHERE s.workspace_id=$1 AND s.scope_id=$2 ORDER BY s.topic_key,m.ordinal`, [ws, scope])).rows;
    const apply = async (candidates: RoutingCandidate[], previous?: Map<string, string>) => {
      const plan = planSubjectRoutes(routes, candidates, previous);
      const counts = await ingestTopicLineage(db, { workspaceId: ws, scopeId: scope,
        topics: plan.changed.flatMap(subject => subject.lines.map(routeLineInput)) });
      return { ...counts, changed: plan.changed };
    };
    const first = await apply(nodes);
    const hashes = new Map(first.changed.map(s => [s.subjectId, s.hash]));
    const additions: RoutingCandidate[] = [{ ...nodes[0], kind: 'discussion' }, { ...nodes[0], kind: 'meeting_question', at: null }];
    const next = [...additions, ...nodes];
    const delta = await apply(next, hashes);
    expect(delta).toMatchObject({ upserted: 1, membersWritten: 3 });
    delta.changed.forEach(s => hashes.set(s.subjectId, s.hash));
    const incremental = await snapshot();
    expect(incremental).toHaveLength(4);
    expect(await apply([...next].reverse(), hashes)).toMatchObject({ upserted: 0, membersWritten: 0, changed: [] });
    expect(await apply([...next].reverse())).toMatchObject({ upserted: 2, membersWritten: 4 });
    expect(await snapshot()).toEqual(incremental);
  } finally {
    await db.query('ROLLBACK');
    db.release();
  }
});

it('独立进程可复用指纹，范围和工作区独立，写入失败整体回滚，并发重建只提交一次增量', async () => {
  const db = fixture.pool;
  for (const [owner, slug] of [[ws, 'sample-a'], [other, 'sample-b']]) {
    await db.query('UPDATE workspaces SET slug=$2 WHERE id=$1', [owner,slug]);
    for (const name of ['甲方','乙方']) {
      const subject = await createEntry(db, owner, { name, kind: 'entity', role: 'subject', state: 'confirmed' });
      const topic = await createEntry(db, owner, { name: name + '议题', kind: 'topic', state: 'confirmed' });
      await db.query("INSERT INTO content_dashboard_config VALUES ($1,'route',$2,$3,$4,$5)", [owner,name,{
        subjectsAny: [name], priority: 10, matchAny: ['增长'], signal: 'high',
      },topic.id,subject.id]);
      await db.query('INSERT INTO v_question_ledger VALUES ($1,$2,$3,NULL,ARRAY[$4]::uuid[])', [owner,name,name+'增长',scope]);
    }
  }
  const snapshot = async (table: string) => (await db.query(
    'SELECT to_jsonb(t) AS data,xmin::text AS version FROM ' + table + ' t ORDER BY to_jsonb(t)::text')).rows;
  const state = () => Promise.all(['content_storylines','content_storyline_members','content_storyline_subject_hashes'].map(snapshot));
  await db.query(readFileSync('src/modules/content-library/migrations/028-content-pipeline-runs.sql','utf8'));
  const preview = await fixture.runCli('sample-a');
  expect((await db.query('SELECT * FROM content_pipeline_runs')).rows).toHaveLength(0);
  expect(preview).toMatchObject({ preview: true, matched: 2 });
  expect(await state()).toEqual([[],[],[]]);
  const first = await fixture.runCli('sample-a','--apply');
  expect(first).toMatchObject({ changedSubjects: 2, skippedSubjects: 0, linesWritten: 2, membersWritten: 2, hashesWritten: 2 });
  const baseline = await state();
  expect(await fixture.runCli('sample-a','--apply')).toMatchObject({ changedSubjects: 0, skippedSubjects: 2, linesWritten: 0, membersWritten: 0, hashesWritten: 0 });
  expect(await state()).toEqual(baseline);
  await expect(fixture.runCli('sample-a','--apply','--source','document')).rejects.toThrow(/source/);

  expect(await fixture.runCli('sample-a','--apply','--scope',scope)).toMatchObject({ changedSubjects: 2, linesWritten: 2 });
  expect(await fixture.runCli('sample-a','--apply','--scope',randomUUID())).toMatchObject({ changedSubjects: 2, linesWritten: 0 });
  expect(await fixture.runCli('sample-b','--apply')).toMatchObject({ changedSubjects: 2, linesWritten: 2 });
  const beforeFailure = await state();
  await db.query("INSERT INTO v_question_ledger VALUES ($1,'new','甲方增长',NULL,'{}')", [ws]);
  await db.query(`CREATE FUNCTION reject_hash() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'fixture rejects fingerprint'; END $$;
    CREATE TRIGGER reject_hash BEFORE INSERT OR UPDATE ON content_storyline_subject_hashes
    FOR EACH ROW EXECUTE FUNCTION reject_hash()`);
  try {
    await expect(fixture.runCli('sample-a','--apply')).rejects.toThrow(/fixture rejects fingerprint/);
    expect(await state()).toEqual(beforeFailure);
    expect((await db.query("SELECT status FROM content_pipeline_runs WHERE workspace_id=$1 AND task='storyline_rebuild' ORDER BY started_at DESC LIMIT 1",[ws])).rows[0].status).toBe('failed');
  } finally {
    await db.query('DROP TRIGGER reject_hash ON content_storyline_subject_hashes');
  }
  const concurrent = await Promise.all([fixture.runCli('sample-a','--apply'),fixture.runCli('sample-a','--apply')]);
  expect(concurrent.map(r => [r.changedSubjects,r.hashesWritten,r.linesWritten,r.membersWritten]).sort())
    .toEqual([[0,0,0,0],[1,1,1,2]]);
  const incremental = await state();
  const unaffected = (rows: typeof incremental[number]) => rows.filter(row => row.data.workspace_id!==ws || row.data.scope_id!==null);
  expect(unaffected(incremental[2])).toEqual(unaffected(beforeFailure[2]));
  const semantic = (state: typeof incremental) => state.map(rows => rows.map(({ data }) => {
    const { updated_at, ...stable } = data;
    return stable;
  }).sort((a,b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
  expect(await fixture.runCli('sample-a','--apply','--full')).toMatchObject({ changedSubjects: 2, linesWritten: 2, hashesWritten: 0 });
  expect(semantic(await state())).toEqual(semantic(incremental));
  // Retiring a rule records the empty input once. Previously linked evidence is retained.
  await db.query("DELETE FROM content_dashboard_config WHERE workspace_id=$1 AND external_id='甲方'", [ws]);
  expect(await fixture.runCli('sample-a','--apply')).toMatchObject({ changedSubjects: 1, skippedSubjects: 1, linesWritten: 0, hashesWritten: 1 });
  expect(await fixture.runCli('sample-a','--apply')).toMatchObject({ changedSubjects: 0, skippedSubjects: 2, hashesWritten: 0 });
  expect(semantic(await state()).slice(0,2)).toEqual(semantic(incremental).slice(0,2));
}, 40000);

it('指纹约束阻止跨区主体、重复全域键和无效摘要，普通角色按工作区读写', async () => {
  const db = await fixture.pool.connect();
  const role = 'fingerprint_' + randomUUID().replaceAll('-', '');
  try {
    await db.query('BEGIN');
    const subjects = [];
    for (const id of [ws, other]) {
      subjects.push((await createEntry(db, id, { name: '隔离验收', kind: 'entity', role: 'subject', state: 'confirmed' })).id);
    }
    const put = (id: string, subject: string, hash = 'a'.repeat(64)) => db.query(
      'INSERT INTO content_storyline_subject_hashes(workspace_id,subject_id,input_hash) VALUES ($1,$2,$3)', [id,subject,hash]);
    const rejected = async (attempt: () => Promise<unknown>, code: string) => {
      await db.query('SAVEPOINT invalid');
      await expect(attempt()).rejects.toMatchObject({ code });
      await db.query('ROLLBACK TO SAVEPOINT invalid');
    };
    await put(ws,subjects[0]);
    await put(other,subjects[1]);
    await rejected(() => put(ws,subjects[0]),'23505');
    await rejected(() => put(ws,subjects[1]),'23503');
    await rejected(() => put(other,subjects[1],'bad'),'23514');
    await db.query('CREATE ROLE ' + role + ' NOLOGIN NOSUPERUSER NOBYPASSRLS');
    await db.query('GRANT USAGE ON SCHEMA '+fixture.schema+' TO '+role);
    await db.query('GRANT SELECT, INSERT ON content_storyline_subject_hashes TO '+role);
    await db.query('SET LOCAL ROLE '+role);
    for (const id of [ws,other,'']) {
      await db.query("SELECT set_config('app.workspace_id',$1,true)", [id]);
      const seen = await db.query('SELECT workspace_id FROM content_storyline_subject_hashes WHERE subject_id=ANY($1::uuid[])', [subjects]);
      expect(seen.rows).toEqual(id ? [{ workspace_id: id }] : []);
    }
    await db.query("SELECT set_config('app.workspace_id',$1,true)",[ws]);
    await rejected(() => put(other,subjects[1]),'42501');
    await db.query('INSERT INTO content_storyline_subject_hashes VALUES ($1,$2,$3,$4)', [ws,scope,subjects[0],'b'.repeat(64)]);
  } finally {
    await db.query('ROLLBACK');
    db.release();
  }
});

it('G10 仅工作区显式回退使用旧词典，合并和撤销会改变目标 ID，规则提示词不会登记成别名', async () => {
  const db = await fixture.pool.connect();
  try {
    await db.query('BEGIN');
    await db.query("SELECT set_config('app.workspace_id',$1,true)",[ws]);
    const source = await createEntry(db,ws,{name:'信远集团',kind:'entity',role:'subject',state:'confirmed'});
    const target = await createEntry(db,ws,{name:'青禾集团',kind:'entity',role:'subject',state:'confirmed'});
    const topic = await createEntry(db,ws,{name:'交付',kind:'topic',role:'issue',state:'confirmed'});
    await addAlias(db,ws,source.id,'信远');
    await db.query("INSERT INTO content_dashboard_config VALUES ($1,'route','g10',$2,$3,$4)",[ws,{
      subjectsAny:['信远','试点渠道'],priority:20,matchAny:['交付'],signal:'high',
    },topic.id,source.id]);
    await db.query(`INSERT INTO assets(workspace_id,id,title,metadata,confidentiality,source_kind)
      VALUES ($1,'g10','试点渠道交付','{}','public','discussion')`,[ws]);
    const snapshot = () => loadRoutingInputs(db,ws,null,['discussion'],'g10');
    const first = await snapshot();
    expect(first.candidates[0].subjects).toEqual([]);
    expect(previewRouting(first.rules,first.candidates)).toMatchObject({matched:1,withSubject:0});
    const merge = await mergeEntries(db,ws,source.id,target.id);
    const next = await snapshot();
    expect(next.subjectOrigins.get(source.id)).toBe(target.id);
    expect(next.rules[0].bindings?.[0]).toMatchObject({kind:'owner',subjectId:target.id});
    await undoMerge(db,ws,merge.id);
    expect((await snapshot()).rules[0].subjectId).toBe(source.id);
    await db.query(`UPDATE workspaces SET settings='{"contentLibraryQuality":{"storylineSubjectMode":"legacy"}}' WHERE id=$1`,[ws]);
    expect((await snapshot()).candidates[0].subjects).toEqual(['试点渠道']);
    await db.query("UPDATE workspaces SET settings='{}' WHERE id=$1",[ws]);
    expect((await snapshot()).candidates).toEqual(first.candidates);
    expect((await db.query("SELECT entry_id FROM kernel_registry_aliases WHERE workspace_id=$1 AND alias='试点渠道'",[ws])).rows).toEqual([]);
  } finally {
    await db.query('ROLLBACK');
    db.release();
  }
});
