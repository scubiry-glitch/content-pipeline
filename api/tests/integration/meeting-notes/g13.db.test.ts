import { auditContinuity } from '../../../src/modules/meeting-notes/memory/continuityReplay.js';
import { randomUUID as id } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { routingTestDatabase } from '../../helpers/routingTestDatabase.js';
import { installReplaySchema } from '../../helpers/storylineReplayDatabase.js';
import { meetingMemory, readFrames } from '../../../src/modules/meeting-notes/memory/read.js';
import { memoryPacket } from '../../../src/modules/meeting-notes/memory/change.js';

it('在既有表读取跨会背景。拒绝跨范围、撤回、密级变化及事后补录，来源改变后重算', async () => {
  const ws = id(),
    other = id(),
    scope = id(),
    a = id(),
    b = id(),
    c = id(),
    d = id(),
    old = id(),
    later = id(),
    first = id(),
    second = id(),
    entity = id();
  const fixture = await routingTestDatabase([ws, other]);
  const db = fixture.pool;
  try {
    await installReplaySchema(db);
    await db.query(readFileSync('src/modules/meeting-notes/migrations/047-meeting-same-as.sql', 'utf8'));
    await db.query(
      'ALTER TABLE mn_meeting_participants ADD COLUMN status text,ADD COLUMN confirmed_at timestamptz',
    );
    const text = '向展馆提交灯光安装图纸',
      next = '照明需求已调整为波纹七号',
      again = '波纹七号样品已经收到';
    for (const [index, mid] of [a, b, c, d].entries()) {
      await db.query(
        "INSERT INTO assets(id,workspace_id,type,content,metadata) VALUES($1,$2,'meeting_note',$3,$4)",
        [
          mid,
          ws,
          '小周：' + [text, next, again, text + '，这周先审。'][index],
          JSON.stringify({ meeting_date: '2026-12-0' + (index + 1) }),
        ],
      );
    }
    await db.query("INSERT INTO mn_scopes(id,workspace_id,kind,name) VALUES($1,$2,'project','北区')", [
      scope,
      ws,
    ]);
    for (const mid of [a, d])
      await db.query('INSERT INTO mn_scope_members(workspace_id,scope_id,meeting_id) VALUES($1,$2,$3)', [
        ws,
        scope,
        mid,
      ]);
    for (const [mid, ticket, quote] of [
      [a, old, text],
      [b, later, next],
    ]) {
      await db.query(
        "INSERT INTO mn_commitments(id,workspace_id,meeting_id,text,source,state,anchor_turns,evidence_refs) VALUES($1,$2,$3,$4,'staged','on_track','{1}',$5)",
        [ticket, ws, mid, quote, JSON.stringify([{ turn: 1, quote }])],
      );
    }
    for (const [mid, decision] of [
      [a, first],
      [b, second],
    ])
      await db.query(
        "INSERT INTO mn_decisions(workspace_id,id,meeting_id,title,source) VALUES($1,$2,$3,'调整方案','staged')",
        [ws, decision, mid],
      );
    async function edge(
      mid: string,
      from: string,
      src: string,
      to: string,
      dst: string,
      kind: string,
      quote: string,
    ) {
      await db.query(
        "INSERT INTO mn_relations(workspace_id,src_type,src_id,dst_type,dst_id,rel,meeting_id,evidence,layer,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'llm')",
        [
          ws,
          from,
          src,
          to,
          dst,
          kind,
          mid,
          JSON.stringify([{ turn: 1, quote }]),
          ['implements', 'about'].includes(kind) ? 'L1' : 'L2',
        ],
      );
    }
    await edge(a, 'mn.commitment', old, 'mn.decision', first, 'implements', text);
    await edge(a, 'mn.decision', first, 'content.entity', entity, 'about', text);
    await edge(b, 'mn.commitment', later, 'mn.commitment', old, 'same_as', next);
    await edge(c, 'mn.meeting', c, 'mn.commitment', later, 'progresses', again);
    const load = async (range: string | null = null) =>
      (await meetingMemory(db, ws, d, range))?.items.find((x) => x.id === old);
    expect((await load())?.context?.map((x) => x.kind)).toEqual(['same_as', 'related_report']);
    expect((await load(scope))?.context).toEqual([]);
    expect((await meetingMemory(db, ws, d, scope))?.projects).toMatchObject([
      { name: '北区', sourceId: a, turn: 1 },
    ]);
    const counts = await auditContinuity(db, ws);
    expect(counts.chronological.after).toMatchObject({ traceFailures: 0 });
    expect(counts.chronological.after.relatedReports).toBeGreaterThan(0);
    expect(JSON.stringify(counts)).not.toMatch(/北区|波纹七号/);
    expect(await meetingMemory(db, other, d)).toBeUndefined();
    const view = await readFrames(db, ws, d);
    expect(view?.snapshot().find((x) => x.id === a)?.actions[0].decisionEntities).toContain(entity);
    expect(view?.snapshot(0)).toHaveLength(0);
    await db.query("UPDATE mn_relations SET status='retracted' WHERE workspace_id=$1 AND rel='same_as'", [
      ws,
    ]);
    expect((await load())?.context).toEqual([]);
    await edge(b, 'mn.decision', second, 'mn.decision', first, 'reaffirms', next);
    const item = (await load())!;
    expect(item.context).toMatchObject([{ kind: 'reaffirms', quote: next }]);
    expect(JSON.stringify(memoryPacket(item, true))).toContain(next);
    expect(JSON.stringify(memoryPacket(item, false))).not.toContain(next);
    await db.query("UPDATE mn_decisions SET confidentiality='secret' WHERE workspace_id=$1 AND id=$2", [
      ws,
      second,
    ]);
    expect((await load())?.context).toEqual([]);
    await db.query("UPDATE mn_relations SET status='active' WHERE workspace_id=$1 AND rel='same_as'", [ws]);
    await db.query('UPDATE assets SET is_hidden=true WHERE workspace_id=$1 AND id=$2', [ws, b]);
    expect((await load())?.context).toEqual([]);
  } finally {
    await fixture.close();
  }
});
