import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { getClient } from '../../../src/db/connection.js';
import { addAlias, attachTopic, createEntry, decideEntry, listMounts, listReviewQueue, matchEntries, mergeEntries, renameEntry, undoMerge } from '../../../src/kernel/registry/index.js';

it('同一事务验证三轴、候选复核、同名分域、规范名与私有别名、合并及撤销', async () => {
  const db = await getClient();
  await db.query('BEGIN');
  try {
    const schema = readFileSync('src/db/migrations/050-kernel-registry.sql','utf8');
    await db.query(schema);
    await db.query(schema);
    const ids = [randomUUID(),randomUUID(),randomUUID()];
    for (const [i, id] of ids.entries()) {
      await db.query('INSERT INTO workspaces(id,slug,name,is_shared,owner_id) VALUES ($1,$2,$2,$3,(SELECT owner_id FROM workspaces LIMIT 1))',[id,'reg-'+id,i===2]);
    }
    const [ws, other, shared] = ids;
    const fixture = (kind: 'axis'|'topic'|'entity', name: string) => ({kind,name});
    const root = await createEntry(db,shared,{...fixture('axis','分析'),axis:'knowledge',state:'confirmed'});
    const privateNode = await createEntry(db,ws,{...fixture('axis','成本'),axis:'knowledge',parentId:root.id,state:'confirmed'});
    const people = await createEntry(db,ws,{...fixture('axis','团队'),axis:'people',state:'confirmed'});
    const topic = await createEntry(db,ws,fixture('topic','预算执行'));
    expect((await listReviewQueue(db,ws)).map(x=>x.id)).toContain(topic.id);
    await decideEntry(db,ws,topic.id,'confirmed');
    await addAlias(db,ws,root.id,'本地框架');
    expect((await matchEntries(db,ws,{kind:'axis',name:'本地框架'})).map(x=>x.id)).toEqual([root.id]);
    expect(await matchEntries(db,other,{kind:'axis',name:'本地框架'})).toEqual([]);
    expect(await matchEntries(db,other,{kind:'axis',name:'成本'})).toEqual([]);
    await renameEntry(db,ws,topic.id,'投资预算');
    expect((await matchEntries(db,ws,fixture('topic','预算执行')))[0].id).toBe(topic.id);
    await attachTopic(db,ws,topic.id,privateNode.id,'active');
    await attachTopic(db,ws,topic.id,people.id,'rejected');
    await attachTopic(db,ws,topic.id,people.id,'proposed');
    expect((await db.query('SELECT state FROM kernel_registry_mounts WHERE node_id=$1',[people.id])).rows[0].state).toBe('rejected');
    const alt = await createEntry(db,ws,{...fixture('topic','旧预算名'),state:'confirmed'});
    await attachTopic(db,ws,alt.id,people.id,'active');
    const merged = await mergeEntries(db,ws,alt.id,topic.id);
    expect((await matchEntries(db,ws,fixture('topic','旧预算名'))).map(n=>n.id)).toEqual([topic.id]);
    expect((await listMounts(db,ws,topic.id)).some(row=>row.original_topic_id===alt.id && row.node_id===people.id)).toBe(true);
    await undoMerge(db,ws,merged.id);
    expect((await listMounts(db,ws,topic.id)).some(row=>row.original_topic_id===alt.id)).toBe(false);
    expect((await matchEntries(db,ws,fixture('topic','旧预算名'))).map(n=>n.id)).toEqual([alt.id]);
    const reject = await createEntry(db,ws,fixture('entity','待审机构'));
    await decideEntry(db,ws,reject.id,'rejected');
    expect(await matchEntries(db,ws,fixture('entity','待审机构'))).toEqual([]);
    expect(await listReviewQueue(db,ws)).toEqual([]);
    expect(await renameEntry(db,other,topic.id,'越权改名')).toBeUndefined();
  } finally { await db.query('ROLLBACK'); db.release(); }
});

it('旧分类、别名、能力关联保留 UUID，迁移重跑不回退改名', async () => {
  const db = await getClient();
  await db.query('BEGIN');
  try {
    const ws = (await db.query('SELECT id FROM workspaces LIMIT 1')).rows[0].id;
    const id = randomUUID();
    await db.query("INSERT INTO content_taxonomy_nodes(id,workspace_id,kind,name,aliases) VALUES ($1,$2,'domain',$3,'{旧名}')",
      [id,ws,'原分类'+id]);
    await db.query(readFileSync('src/db/migrations/050-kernel-registry.sql','utf8'));
    const bridge = readFileSync('src/modules/content-library/migrations/020-registry-taxonomy.sql','utf8');
    await db.query(bridge);
    const {createNode,renameNode} = await import('../../../src/modules/content-library/taxonomy/nodes.js');
    expect((await matchEntries(db,ws,{kind:'axis',name:'旧名'})).some(n=>n.id===id)).toBe(true);
    const child = await createNode(db,ws,{kind:'capability',name:'子类',parentId:id});
    expect(child.parent_id).toBe(id);
    await renameNode(db,ws,id,'新名称'+id);
    await db.query(bridge);
    expect((await db.query('SELECT name FROM v_content_registry_taxonomy WHERE id=$1',[id])).rows[0].name).toBe('新名称'+id);
    const ct = (await db.query("SELECT confrelid::regclass::text AS target FROM pg_constraint WHERE conrelid='content_document_capabilities'::regclass AND conname='content_document_capabilities_node_fk'")).rows[0];
    expect(ct.target).toBe('kernel_registry_entries');
  } finally {await db.query('ROLLBACK');db.release();}
});
