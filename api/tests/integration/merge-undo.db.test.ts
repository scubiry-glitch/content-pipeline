// 真库往返：合并 → 撤销 → 状态与合并前一致。整段在事务里，最后 ROLLBACK，不留痕。
// 需要可连的 PG（.env）；连不上则跳过。
import 'dotenv/config';
import { describe, it, expect } from 'vitest';
import { getClient } from '../../src/db/connection.js';

const REFS = `SELECT tbl, col FROM mn_person_ref_columns()`;

async function refState(c: any, ids: string[]) {
  const cols = (await c.query(REFS)).rows;
  const out: Record<string, string[]> = {};
  for (const { tbl, col } of cols) {
    const r = await c.query(`SELECT id::text, ${col}::text AS p FROM ${tbl} WHERE ${col} = ANY($1::uuid[]) ORDER BY id`, [ids]);
    out[tbl] = r.rows.map((x: any) => `${x.id}->${x.p}`);
  }
  return out;
}

let client: any = null;
try { client = await getClient(); } catch { client = null; }

describe.skipIf(!client)('mn_merge_people_logged / mn_undo_merge（真库，事务回滚）', () => {
  it('合并后引用全部转移；撤销后完全恢复', async () => {
    const c = client;
    await c.query('BEGIN');
    try {
      // 找一对同工作区、source 有较多引用（含 speech_quality 以覆盖 UNIQUE 冲突路径）的人
      const pair = (await c.query(`
        SELECT s.id::text AS source, t.id::text AS target
          FROM mn_people s JOIN mn_people t ON t.workspace_id = s.workspace_id AND t.id <> s.id
         WHERE EXISTS (SELECT 1 FROM mn_speech_quality q WHERE q.person_id = s.id)
           AND EXISTS (SELECT 1 FROM mn_speech_quality q WHERE q.person_id = t.id)
         LIMIT 1`)).rows[0];
      expect(pair).toBeTruthy();
      const before = await refState(c, [pair.source, pair.target]);
      const tBefore = (await c.query(`SELECT aliases FROM mn_people WHERE id = $1`, [pair.target])).rows[0];

      const logId = (await c.query(`SELECT mn_merge_people_logged($1, $2, 'test') AS id`, [pair.target, pair.source])).rows[0].id;
      expect((await c.query(`SELECT 1 FROM mn_people WHERE id = $1`, [pair.source])).rows.length).toBe(0);
      const mid = await refState(c, [pair.source, pair.target]);
      for (const rows of Object.values(mid)) for (const r of rows) expect(r.endsWith(pair.source)).toBe(false);

      await c.query(`SELECT mn_undo_merge($1)`, [logId]);
      const after = await refState(c, [pair.source, pair.target]);
      expect(after).toEqual(before);
      const tAfter = (await c.query(`SELECT aliases FROM mn_people WHERE id = $1`, [pair.target])).rows[0];
      expect(tAfter.aliases).toEqual(tBefore.aliases);
      expect((await c.query(`SELECT undone_at FROM mn_merge_log WHERE id = $1`, [logId])).rows[0].undone_at).toBeTruthy();
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  }, 60_000);
});
