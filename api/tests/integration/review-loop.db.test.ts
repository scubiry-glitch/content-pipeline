// 真库端到端：花名册命不中 → 入队(带候选) → 列表(带片段) → 绑定写回别名 → 新花名册能直接识别；忽略 → 不再入队。
// 全程事务内，最后 ROLLBACK。
import 'dotenv/config';
import { describe, it, expect } from 'vitest';
import { getClient } from '../../src/db/connection.js';
import { PersonRoster } from '../../src/modules/meeting-notes/runs/personRoster.js';
import {
  listUnresolvedMentions, bindUnresolvedMention, ignoreUnresolvedMention,
} from '../../src/modules/meeting-notes/review/unresolvedReviewService.js';
import { listPeopleMergeCandidates, listMergeLog } from '../../src/modules/meeting-notes/review/peopleMergeService.js';

let client: any = null;
try { client = await getClient(); } catch { client = null; }

describe.skipIf(!client)('复核闭环（真库，事务回滚）', () => {
  it('入队 → 绑定写回别名 → 再识别；忽略 → 不再入队', async () => {
    const c = client;
    const db = { query: (sql: string, params?: any[]) => c.query(sql, params) };
    await c.query('BEGIN');
    try {
      // 选一个有发言人、且工作区里有真人的会议
      const meetingId = (await c.query(`
        SELECT s.meeting_id::text AS m FROM mn_speech_quality s
          JOIN mn_people p ON p.id = s.person_id AND p.metadata->>'person_kind' = 'person'
         GROUP BY 1 ORDER BY count(*) DESC LIMIT 1`)).rows[0].m;
      const roster = await PersonRoster.build({ db } as any, meetingId);
      const person = (await c.query(`
        SELECT p.id::text, p.canonical_name FROM mn_people p JOIN mn_speech_quality s ON s.person_id = p.id
         WHERE s.meeting_id::text = $1 AND p.metadata->>'person_kind' = 'person' AND length(p.canonical_name) = 3 LIMIT 1`, [meetingId])).rows[0];
      expect(person).toBeTruthy();

      const nick = `${person.canonical_name}测`; // 一个花名册里不存在的称呼
      expect(roster.resolve(nick)).toBeNull();
      expect(roster.resolve('某某顾问方')).toBeNull();
      await roster.flushUnresolved({ db } as any, meetingId);

      const pending = await listUnresolvedMentions(db, { status: 'pending', limit: 500 });
      const row = pending.find((r) => r.normalizedName === nick)!;
      expect(row).toBeTruthy();
      expect(row.workspaceId).toBeTruthy();
      expect(row.candidates!.some((x) => x.id === person.id)).toBe(true); // 近形候选里有正确的人

      const r = await bindUnresolvedMention(db, row.id, person.id);
      expect(r.scope).toBe('workspace');
      expect(r.aliasAdded).toBe(nick);
      const again = await PersonRoster.build({ db } as any, meetingId);
      expect(again.resolve(nick)).toBe(person.id); // 学会了

      const junk = (await listUnresolvedMentions(db, { status: 'pending', limit: 500 })).find((x) => x.normalizedName === '某某顾问方')!;
      await ignoreUnresolvedMention(db, junk.id, 'test');
      const third = await PersonRoster.build({ db } as any, meetingId);
      expect(third.resolve('某某顾问方')).toBeNull();
      expect(third.unresolved.find((u) => u.normalized === '某某顾问方')).toBeUndefined();

      // 列表接口 SQL 在真库可跑
      expect(Array.isArray(await listPeopleMergeCandidates(db, { limit: 5 }))).toBe(true);
      expect(Array.isArray(await listMergeLog(db, 5))).toBe(true);
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  }, 60_000);
});
