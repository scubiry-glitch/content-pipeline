import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { workspaceTestDatabase } from '../../helpers/workspaceTestDatabase.js';
import { loadMomentSources } from '../../../src/modules/content-library/moments/sources.js';
import { listMomentArchive, listMoments, readMomentImage, saveMoment } from '../../../src/modules/content-library/moments/repository.js';
import type { MomentDraft } from '../../../src/modules/content-library/moments/types.js';
import { runMomentBatch, type MomentTransaction } from '../../../src/modules/content-library/moments/worker.js';
import { writeNextMoment, momentWritingDigest } from '../../../src/modules/content-library/moments/writing.js';

const ws = randomUUID(), other = randomUUID(), late = randomUUID(), documents = randomUUID(), batch = randomUUID();
const draft: MomentDraft = {
  kind: 'echo', title: '再读一遍', quote: '先看看他们愿不愿意再来一次。', body: '这句提醒，留到下次讨论时再读一遍。', turn: 4,
};
vi.mock('../../../src/modules/meeting-notes/index.js', () => ({
  getMeetingTopicBriefs: async () => ({ topics: [{ sourceEvidence: [{ turn: 4, quote: draft.quote }] }] }),
}));
let fixture: Awaited<ReturnType<typeof workspaceTestDatabase>>;
beforeAll(async () => {
  fixture = await workspaceTestDatabase([ws, other, late, documents, batch]);
  const db = fixture.pool;
  await db.query(`CREATE TABLE assets (
    id varchar(50), workspace_id uuid, title text, content text, metadata jsonb DEFAULT '{}',
    source_kind text, confidentiality text, document_sha256 char(64), is_deleted boolean, is_hidden boolean,
    created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(), published_at timestamptz);
    CREATE UNIQUE INDEX assets_ws_id_for_knowledge ON assets(workspace_id, id);
    CREATE TABLE mn_runs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid, scope_kind text DEFAULT 'meeting',
      scope_id uuid, module text DEFAULT 'mn', state text DEFAULT 'succeeded', finished_at timestamptz DEFAULT now(),
      metadata jsonb DEFAULT '{}');
    CREATE TABLE content_document_candidates(workspace_id uuid, asset_id text, document_sha256 char(64), facts_state text);
    CREATE VIEW v_mn_meeting AS SELECT id, workspace_id, created_at AS meeting_date FROM assets WHERE source_kind='meeting';`);
  const audit = readFileSync('src/db/migrations/049-confidentiality-and-egress-audit.sql', 'utf8');
  await db.query(audit.slice(audit.indexOf('CREATE TABLE IF NOT EXISTS kernel_egress_audit')));
  for (const file of ['037-moments.sql', '038-moment-writing.sql', '044-moment-art-scene.sql']) {
    const migration = readFileSync('src/modules/content-library/migrations/' + file, 'utf8');
    await db.query(migration);
    await db.query(migration);
  }
});
afterAll(async () => { await fixture?.close(); });

it('目录按微秒和相同时间的 ID 续页，首屏之外的文体可查，撤下卡片和其他工作区始终不可见', async () => {
  const db = fixture.pool, workspace = randomUUID();
  await db.query('INSERT INTO workspaces(id) VALUES ($1)', [workspace]);
  await db.query(`INSERT INTO assets(workspace_id,id,title,content,source_kind,confidentiality)
    SELECT $1, 'archive-' || i, '会议', $2, 'meeting', 'internal' FROM generate_series(1,29) AS i`,
    [workspace, draft.quote]);
  const sources = await loadMomentSources(db, workspace, 29);
  for (const source of sources) {
    await saveMoment(db, workspace, source, { ...draft, kind: source.sourceId === 'archive-29' ? 'letter' : 'echo' });
  }
  await db.query(`UPDATE cl_moments SET created_at = '2026-12-10 10:30:00.123999+00'::timestamptz
     - CASE WHEN source_id IN ('archive-28','archive-29') THEN interval '1 microsecond' ELSE interval '0' END
     WHERE workspace_id=$1`, [workspace]);
  const first = await listMomentArchive(db, workspace, {});
  expect(first.items).toEqual(await listMoments(db, workspace));
  expect(first.items).toHaveLength(24);
  expect(first.cursor?.at).toBe('2026-12-10T10:30:00.123999Z');
  expect(first.items.every(item => item.kind === 'echo')).toBe(true);
  await db.query("UPDATE assets SET is_hidden=true WHERE workspace_id=$1 AND id='archive-28'", [workspace]);
  const second = await listMomentArchive(db, workspace, { cursor: first.cursor! });
  expect(second.items).toHaveLength(4);
  expect(second.cursor).toBeNull();
  expect(new Set([...first.items, ...second.items].map(item => item.id)).size).toBe(28);
  expect(second.items.at(-1)?.sourceId).toBe('archive-29');
  const letters = await listMomentArchive(db, workspace, { kind: 'letter' });
  expect(letters.items).toEqual([second.items.at(-1)]);
  expect((await listMomentArchive(db, other, {})).items).toHaveLength(0);
});

it('处理四篇含可核验细节的文档，首页和原页共用同一条记录，第二轮不会再写', async () => {
  const db = fixture.pool;
  const tx: MomentTransaction = async (workspaceId, fn) => {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.workspace_id',$1,true)", [workspaceId]);
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  };
  const quotes = {
    glimmer: '下午三点，光刚好落在长桌中央。',
    letter: '两周后，记得回来看看这根树枝。',
    echo: '先看孩子愿不愿意来第二次，再去租第二间教室。',
    highlight: '把最后二十分钟留给家长和孩子。',
  };
  for (const [id, text] of Object.entries(quotes)) {
    const metadata = { documentL1: { points: [{ unit:'paragraph', index: 1, text }] } };
    await db.query(`INSERT INTO assets(workspace_id,id,title,content,metadata,source_kind,confidentiality,document_sha256)
      VALUES ($1,$2,'合成样本',$3,$4,'document','public',repeat('a',64))`, [batch, id, text, metadata]);
    await db.query("INSERT INTO content_document_candidates VALUES ($1,$2,repeat('a',64),'cited')",[batch,id]);
  }
  expect(await runMomentBatch(tx,batch)).toBe(4);
  const cards = await listMoments(db,batch);
  expect(cards).toHaveLength(4);
  for (const card of cards) {
    expect(card).toMatchObject({ sourceId: card.kind, quote: quotes[card.kind], hasImage: false });
    expect(await listMoments(db,batch,card)).toEqual([card]);
  }
  expect(await runMomentBatch(tx,batch)).toBe(0);
  expect(await listMoments(db,batch)).toEqual(cards);
});

it('云端只选公开文档，GLM 排队去重并在写回时再次核验原句和权限', async () => {
  const db = fixture.pool, id = randomUUID();
  const tx: MomentTransaction = async (ws,fn) => {
    const c = await db.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.workspace_id',$1,true)",[ws]);
      const result = await fn(c);
      await c.query('COMMIT');
      return result;
    } catch(e) { await c.query('ROLLBACK'); throw e; }
    finally { c.release(); }
  };
  await db.query('INSERT INTO workspaces(id) VALUES ($1)',[id]);
  const text = '林老师说，下午三点，光刚好落在长桌中央。';
  const meta = { documentL1: { points: [{ unit:'page', index:1, text }] } };
  await db.query(`INSERT INTO assets(workspace_id,id,title,content,source_kind,confidentiality,metadata,document_sha256)
    VALUES ($1,'a','手记',$2,'document','public',$3,repeat('f',64)),
           ($1,'b','内部',$2,'meeting','internal',$3,NULL),
           ($1,'c','保密',$2,'meeting','secret',$3,NULL)`,[id,text,meta]);
  await db.query("INSERT INTO content_document_candidates VALUES ($1,'a',repeat('f',64),'cited')",[id]);
  expect(await loadMomentSources(db,id,8,true)).toMatchObject([{sourceId:'a',sourceTitle:''}]);
  expect(await runMomentBatch(tx,id,true)).toBe(1);
  const rest = await loadMomentSources(db,id,8);
  expect(rest).toHaveLength(2);
  for(const candidate of rest) await saveMoment(db,id,candidate,draft);
  const env = { MOMENTS_WRITING_APPROVAL:momentWritingDigest, MOMENTS_WRITING_CONFIRMED_BY:'owner' };
  const writer = { destination:'https://bella-openapi.ke.com/v1/messages',model:'glm-5.3-flash',
    write:vi.fn(async (_system:string,input:string)=>{
      expect(input).toBe('有人说，下午三点，光刚好落在长桌中央。');
      const audit=await db.query("SELECT * FROM kernel_egress_audit WHERE workspace_id=$1 AND channel='moment_writing'",[id]);
      expect(audit.rows[0]).toMatchObject({human_confirmed:true,decision:'allowed'});
      return '{"title":"一束光","body":"目光在长桌中央停了一会儿。"}';
    }) };
  const run = () => writeNextMoment(tx,id,writer,env);
  expect((await Promise.all([run(),run()])).sort()).toEqual(['idle','written']);
  expect(await run()).toBe('idle');
  expect(writer.write).toHaveBeenCalledTimes(1);
  const filter = { sourceType:'document' as const,sourceId:'a' };
  expect(await listMoments(db,id,filter)).toMatchObject([{title:'一束光', quote:text}]);
  await db.query("UPDATE assets SET updated_at=now() WHERE workspace_id=$1 AND id='a'",[id]);
  expect(await runMomentBatch(tx,id,true)).toBe(1);
  writer.write.mockImplementationOnce(async()=>{
    await db.query("UPDATE assets SET confidentiality='internal' WHERE workspace_id=$1 AND id='a'",[id]);
    return '{"title":"已撤销","body":"目光在长桌中央停了一会儿。"}';
  });
  expect(await run()).toBe('stale');
  expect(await listMoments(db,id,filter)).toEqual([]);
});

it('同编号的其他工作区不可见，原文改变、隐藏或软删除后列表和图片立即失效', async () => {
  const db = fixture.pool;
  await db.query(`INSERT INTO assets(workspace_id,id,title,content,source_kind,confidentiality)
    SELECT unnest($1::uuid[]), 'm1', '周会', $2, 'meeting', 'internal'`, [[ws, other], draft.quote]);
  const [source] = await loadMomentSources(db, ws, 1);
  expect(source.passages).toEqual([{ text: draft.quote, turn: 4 }]);
  await saveMoment(db, ws, source, draft);
  await saveMoment(db, ws, source, null);
  expect(await loadMomentSources(db, ws, 1)).toEqual([]);
  await db.query("INSERT INTO cl_moment_art(workspace_id,kind) VALUES ($1,'echo'),($2,'echo')", [ws, other]);
  await db.query("UPDATE cl_moment_art SET image_data=$2,mime_type='image/png' WHERE workspace_id=$1", [other, Buffer.from('abc')]);
  const [card] = await listMoments(db, ws);
  expect(card).toMatchObject({ ...draft, hasImage: false, sourceTitle: '周会' });
  expect(await listMoments(db, other)).toEqual([]);
  expect(await readMomentImage(db, other, card.id)).toBeNull();
  expect(await readMomentImage(db, ws, card.id)).toBeNull();
  await db.query("UPDATE cl_moment_art SET image_data=$2,mime_type='image/jpeg' WHERE workspace_id=$1", [ws, Buffer.from('xyz')]);
  expect(await readMomentImage(db, ws, card.id)).toMatchObject({ image: { mimeType: 'image/jpeg', data: 'eHl6' } });
  for (const edit of ["is_hidden=true", "is_hidden=false, is_deleted=true", "is_deleted=false, metadata='{\"archived\":true}'",
    "metadata='{}', content=content || '还有一句。'"]) {
    await db.query('UPDATE assets SET ' + edit + ' WHERE workspace_id=$1', [ws]);
    expect(await listMoments(db, ws)).toEqual([]);
    expect(await readMomentImage(db, ws, card.id)).toBeNull();
  }
  const [revised] = await loadMomentSources(db, ws, 1);
  expect(revised.sourceRevision).not.toEqual(source.sourceRevision);
  await saveMoment(db, ws, revised, null);
  await saveMoment(db, ws, source, draft);
  expect(await loadMomentSources(db, ws, 1)).toEqual([]);
  expect(await listMoments(db, ws)).toEqual([]);
});

it('会议分析晚到时，资产即使没有更新也能重试，不会被别的工作区的分析唤醒', async () => {
  const db = fixture.pool, meeting = randomUUID(), ws = late;
  await db.query(`INSERT INTO assets(workspace_id,id,title,content,source_kind,confidentiality)
    VALUES ($1,$2,'分析延迟',$3,'meeting','internal')`, [ws, meeting, draft.quote]);
  const [first] = await loadMomentSources(db, ws, 1);
  expect(first.sourceId).toBe(meeting);
  await saveMoment(db, ws, first, null);
  await db.query("INSERT INTO mn_runs(workspace_id,scope_id,state) VALUES ($1,$3,'running'), ($2,$3,'succeeded')", [ws, other, meeting]);
  expect(await loadMomentSources(db, ws, 1)).toEqual([]);
  await db.query("UPDATE mn_runs SET state='succeeded', finished_at=now() WHERE workspace_id=$1", [ws]);
  const [second] = await loadMomentSources(db, ws, 1);
  expect(second.sourceRevision).not.toEqual(first.sourceRevision);
  await saveMoment(db, ws, second, draft);
  expect(await listMoments(db, ws)).toHaveLength(1);
});

it('只读公开可引文档，摘录必须在原文中，取消引用后撤下卡片', async () => {
  const db = fixture.pool, ws = documents;
  const points = [{ unit: 'page', index: 1, text: '不存在的句子' }, { unit: 'page', index: 2, text: draft.quote }];
  await db.query(`INSERT INTO assets(workspace_id,id,title,content,metadata,source_kind,confidentiality,document_sha256)
    VALUES ($1,'d1','报告',$2,$3,'document','public',repeat('a',64))`, [ws, draft.quote, { documentL1: { points } }]);
  await db.query("INSERT INTO content_document_candidates VALUES ($1,'d1',repeat('a',64),'cited')", [ws]);
  const [doc] = await loadMomentSources(db, ws, 1);
  expect(doc.passages).toEqual([{ text: draft.quote, turn: null }]);
  await saveMoment(db, ws, doc, { ...draft, turn: null });
  expect(await listMoments(db, ws, { sourceType: 'document', sourceId: 'd1' })).toHaveLength(1);
  expect(await listMoments(db, ws, { sourceType: 'meeting', sourceId: 'd1' })).toEqual([]);
  await db.query("UPDATE content_document_candidates SET facts_state='deferred' WHERE workspace_id=$1", [ws]);
  expect(await listMoments(db, ws)).toEqual([]);
});
