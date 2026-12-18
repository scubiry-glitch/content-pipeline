import { auditRelations } from '../../../src/modules/meeting-notes/memory/relationReplay.js';
import { randomUUID as id } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { routingTestDatabase } from '../../helpers/routingTestDatabase.js';
import { installReplaySchema } from '../../helpers/storylineReplayDatabase.js';

it('G14 在只读事务回放，拒绝跨工作区和隐藏资料，不返回原文和主键', async () => {
  const ws = id(),
    other = id(),
    old = id(),
    later = id(),
    ticket = id();
  const fixture = await routingTestDatabase([ws, other]);
  const db = fixture.pool;
  try {
    await installReplaySchema(db);
    await db.query(readFileSync('src/modules/meeting-notes/migrations/047-meeting-same-as.sql', 'utf8'));
    await db.query(
      'ALTER TABLE mn_meeting_participants ADD COLUMN status text,ADD COLUMN confirmed_at timestamptz',
    );
    const quote = '送交美术馆全套展品图录';
    for (const [i, mid] of [old, later].entries())
      await db.query(
        "INSERT INTO assets(id,workspace_id,type,content,metadata) VALUES($1,$2,'meeting_note',$3,$4)",
        [mid, ws, '小周：' + quote, JSON.stringify({ meeting_date: '2026-11-0' + (i + 1) })],
      );
    const ref = JSON.stringify([{ turn: 1, quote }]);
    await db.query(
      "INSERT INTO mn_commitments(id,workspace_id,meeting_id,text,source,state,anchor_turns,evidence_refs) VALUES($1,$2,$3,$4,'staged','on_track','{1}',$5)",
      [ticket, ws, old, quote, ref],
    );
    await db.query(
      "INSERT INTO mn_relations(workspace_id,src_type,src_id,dst_type,dst_id,rel,meeting_id,evidence,layer,created_by) VALUES($1,'mn.meeting',$2,'mn.commitment',$3,'progresses',$2,$4,'L2','llm')",
      [ws, later, ticket, ref],
    );
    const tx = await db.connect();
    try {
      await tx.query('BEGIN READ ONLY');
      const result = await auditRelations(tx, ws);
      expect(result.chronological).toMatchObject({ meetings: 2, refs: 1, after: { hits: 1, paired: 1 } });
      for (const value of [ws, old, later, ticket, quote])
        expect(JSON.stringify(result)).not.toContain(value);
      expect((await auditRelations(tx, other)).chronological.meetings).toBe(0);
    } finally {
      await tx.query('ROLLBACK');
      tx.release();
    }
    await db.query('UPDATE assets SET is_hidden=true WHERE workspace_id=$1 AND id=$2', [ws, old]);
    expect((await auditRelations(db, ws)).chronological).toMatchObject({
      originMissing: 1,
      after: { hits: 0 },
    });
  } finally {
    await fixture.close();
  }
});
