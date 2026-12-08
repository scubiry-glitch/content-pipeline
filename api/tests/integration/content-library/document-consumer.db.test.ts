import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { getClient } from '../../../src/db/connection.js';
import { claimAndProcessOnce } from '../../../src/kernel/events/index.js';
import { DOCUMENT_CONSUMER, consumeDocument } from '../../../src/modules/content-library/documents/consumer.js';

it('消费和回执同事务，按工作区处理，重复通知只产生一次业务结果', async () => {
  const db = await getClient();
  const ws = randomUUID();
  const other = randomUUID();
  const pub = randomUUID();
  const secret = randomUUID();
  const elsewhere = randomUUID();
  try {
    for (const table of ['assets','kernel_outbox','kernel_outbox_consumed','content_facts']) {
      await db.query(`CREATE TEMP TABLE ${table} (LIKE public.${table} INCLUDING ALL)`);
    }
    await db.query('SET search_path TO pg_temp,public');
    const migration = readFileSync('src/modules/content-library/migrations/019-document-candidates.sql','utf8');
    await db.query(migration.replaceAll('content_revoke_document_citations()', 'pg_temp.content_revoke_document_citations()'));
    await db.query(migration.replaceAll('content_revoke_document_citations()', 'pg_temp.content_revoke_document_citations()'));
    const points = [{unit:'paragraph', index:1, text:'本月交付了 42 单。'}];
    for (const [id,workspace,level] of [[pub,ws,'public'],[secret,ws,'secret'],[elsewhere,other,'public']]) {
      await db.query(`INSERT INTO assets(id,workspace_id,title,content,content_type,document_sha256,metadata,confidentiality)
        VALUES ($1,$2,'月报','本月交付了 42 单。','txt',$3,$4,$5)`,[id,workspace,id.padEnd(64,'0'),JSON.stringify({ documentL1:{points} }),level]);
      await db.query(`INSERT INTO kernel_outbox(workspace_id,type,payload) VALUES ($1,'doc.ingested',$2)`,[workspace,JSON.stringify({workspaceId:workspace,assetId:id})]);
    }
    // 每次 claim 自己开事务，固定在同一连接的临时表上。
    const pool = { connect: async () => ({query: db.query.bind(db), release() {} }) };
    const once = () => claimAndProcessOnce(pool,DOCUMENT_CONSUMER,'doc.ingested',consumeDocument,{workspaceId:ws,baseBackoffMs:0});
    // 强制事实写失败，候选和消费回执都应回滚。
    await db.query("ALTER TABLE content_facts ADD CHECK (object <> '本月交付了 42 单。')");
    expect(await once()).toBe(true);
    expect((await db.query('SELECT * FROM kernel_outbox_consumed')).rows).toHaveLength(0);
    expect((await db.query('SELECT * FROM content_document_candidates')).rows).toHaveLength(0);
    await db.query('ALTER TABLE content_facts DROP CONSTRAINT content_facts_object_check');
    await db.query(`INSERT INTO kernel_outbox(workspace_id,type,payload) VALUES ($1,'doc.ingested',$2)`,[ws,JSON.stringify({workspaceId:ws,assetId:pub})]);
    for (let i=0;i<3;i++) expect(await once()).toBe(true);
    expect(await once()).toBe(false);
    const rows = (await db.query('SELECT asset_id,object,context FROM content_facts')).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({asset_id:pub,object:points[0].text,context:{citation:{unit:'paragraph',index:1}}});
    expect((await db.query('SELECT COUNT(*)::int AS n FROM content_document_candidates WHERE workspace_id=$1',[ws])).rows[0].n).toBe(2);
    expect((await db.query('SELECT * FROM kernel_outbox_consumed')).rows).toHaveLength(3);
    await db.query("UPDATE assets SET confidentiality='internal' WHERE id=$1",[pub]);
    expect((await db.query('SELECT * FROM content_facts')).rows).toHaveLength(0);
    expect((await db.query('SELECT facts_state FROM content_document_candidates WHERE asset_id=$1',[pub])).rows[0].facts_state).toBe('deferred');
    await db.query("UPDATE assets SET confidentiality='public' WHERE id=$1",[pub]);
    expect(await once()).toBe(true);
    expect((await db.query('SELECT asset_id FROM content_facts')).rows).toEqual([{asset_id:pub}]);
  } finally {
    // 关闭 session，包含临时表的连接不能复用。
    db.release(true);
  }
});
