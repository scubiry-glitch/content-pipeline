import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { PoolClient } from 'pg';
import { getClient } from '../../../src/db/connection.js';
import { ingestTopicLineage } from '../../../src/modules/content-library/storylines/repository.js';
import { semanticGroupTopics, type SemanticQuestion } from '../../../src/modules/content-library/storylines/semanticMerge.js';
import type { TopicLineageInput } from '../../../src/modules/content-library/storylines/engine.js';

let tx: PoolClient;
// 故事线相关 DB 测试串行：有的会重放迁移（DDL），并行时会交叉加锁死锁
beforeEach(async () => { tx = await getClient(); await tx.query('BEGIN'); await tx.query('SELECT pg_advisory_xact_lock(7006)'); });
afterEach(async () => { await tx.query('ROLLBACK'); tx.release(); });

async function setup() {
  const ws = randomUUID();
  await tx.query(`INSERT INTO workspaces(id, name, slug, owner_id) SELECT $1, 'sem-test', $2, owner_id FROM workspaces WHERE owner_id IS NOT NULL LIMIT 1`, [ws, `sem-${ws.slice(0, 8)}`]);
  const scope = (await tx.query(`INSERT INTO mn_scopes(kind, slug, name, workspace_id) VALUES ('project', $1, '语义测试', $2) RETURNING id::text`, [`sem-${ws.slice(0, 8)}`, ws])).rows[0].id as string;
  return { ws, scope };
}

const m1 = randomUUID();
const m2 = randomUUID();
const t = (qid: string, text: string, meeting: string, at: string): TopicLineageInput => ({
  topic: text, sourceQuestionId: qid, birthMeetingId: meeting, healthState: 'alive', lastActiveAt: at,
  chain: [{ meeting_id: meeting, role: 'birth', at }], mentionCount: 1,
});

it('合并线吸收旧的单条线：视图只剩合并线；组解散后锚点线重新出现、合并线收起', async () => {
  const { ws, scope } = await setup();
  const a = t('qa', '上线亮点选哪个', m1, '2026-11-13T00:00:00Z');
  const b = t('qb', '发布会讲什么亮点', m2, '2026-11-26T00:00:00Z');
  await ingestTopicLineage(tx, { workspaceId: ws, scopeId: scope, topics: [a, b] });

  const llm = { calls: 0, async completeWithSystem() { this.calls++; return JSON.stringify({ groups: [{ label: '上线亮点', question_ids: ['q1', 'q2'] }] }); }, async complete() { return ''; } };
  const qs: SemanticQuestion[] = [
    { id: 'qa', text: a.topic, meetingId: m1, at: a.lastActiveAt }, { id: 'qb', text: b.topic, meetingId: m2, at: b.lastActiveAt },
  ];
  const grouped = await semanticGroupTopics(tx, { workspaceId: ws, scopeId: scope, topics: [a, b], questions: qs, llm: llm as any });
  expect(llm.calls).toBe(1);
  expect(grouped.llmCalls).toBe(1);
  await ingestTopicLineage(tx, { workspaceId: ws, scopeId: scope, topics: grouped.topics });

  const visible = await tx.query(`SELECT topic, jsonb_array_length(lineage_chain) n FROM v_content_storyline_lineage WHERE workspace_id = $1`, [ws]);
  expect(visible.rows).toEqual([{ topic: '上线亮点', n: 2 }]);
  const all = await tx.query(`SELECT count(*)::int n, count(merged_into)::int merged FROM content_storylines WHERE workspace_id = $1`, [ws]);
  expect(all.rows[0]).toEqual({ n: 3, merged: 2 });

  // 同一问题集合再跑：命中缓存，0 次 LLM
  const again = await semanticGroupTopics(tx, { workspaceId: ws, scopeId: scope, topics: [a, b], questions: qs, llm: llm as any });
  expect(llm.calls).toBe(1);
  expect(again.llmCalls).toBe(0);
  // 不给 LLM（会议运行时的路径）：沿用最近一次分组
  const noLlm = await semanticGroupTopics(tx, { workspaceId: ws, scopeId: scope, topics: [a, b], questions: qs });
  expect(noLlm.topics).toHaveLength(1);

  // 组解散（锚点问题重新单独写入）→ 锚点线重新出现，旧合并线被它收起
  await ingestTopicLineage(tx, { workspaceId: ws, scopeId: scope, topics: [a] });
  const after = await tx.query(`SELECT topic FROM v_content_storyline_lineage WHERE workspace_id = $1 ORDER BY topic`, [ws]);
  expect(after.rows.map((r) => r.topic)).toEqual(['上线亮点选哪个']);
});

it('同一场会议映射：成员改写为规范会议、重复合并、mention_count 重算；语义组解散后旧合并线被锚点收起', async () => {
  const { ws, scope } = await setup();
  const { remapStorylineMeetings } = await import('../../../src/modules/content-library/storylines/repository.js');
  const tx1 = randomUUID();  // 逐字稿（规范会议）
  const min1 = randomUUID(); // 同一场会议的纪要
  const a = t('qa', '商机承接角色怎么设', tx1, '2026-11-26T00:00:00Z');
  const b = t('qb', '线下收口人放平台还是门店', min1, '2026-11-26T01:00:00Z');
  // 当时两份文档被当成两场会议：语义合并成一条“2 场”的线
  await ingestTopicLineage(tx, { workspaceId: ws, scopeId: scope, topics: [
    { ...b, chain: [...b.chain, { meeting_id: tx1, role: 'mention', at: '2026-11-26T00:00:00Z' }] },
  ] });
  const merged = await semanticGroupTopics(tx, { workspaceId: ws, scopeId: scope, topics: [a, b], questions: [
    { id: 'qa', text: a.topic, meetingId: tx1, at: a.lastActiveAt }, { id: 'qb', text: b.topic, meetingId: min1, at: b.lastActiveAt },
  ], llm: { async completeWithSystem() { return JSON.stringify({ groups: [{ label: '商机承接', question_ids: ['q1', 'q2'] }] }); }, async complete() { return ''; } } as any });
  await ingestTopicLineage(tx, { workspaceId: ws, scopeId: scope, topics: merged.topics });
  expect((await tx.query(`SELECT topic, mention_count FROM v_content_storyline_lineage WHERE workspace_id = $1`, [ws])).rows)
    .toEqual([{ topic: '商机承接', mention_count: 2 }]);

  // 建立映射：纪要 → 逐字稿
  const sameAs = new Map([[min1, tx1]]);
  const r = await remapStorylineMeetings(tx, ws, scope, sameAs);
  expect(r.updated).toBeGreaterThan(0);
  const lines = await tx.query(
    `SELECT s.label, s.mention_count, array_agg(DISTINCT m.source_id) ms FROM content_storylines s JOIN content_storyline_members m ON m.storyline_id = s.id
      WHERE s.workspace_id = $1 GROUP BY s.label, s.mention_count ORDER BY s.label`, [ws]);
  for (const row of lines.rows) {
    expect(row.ms).toEqual([tx1]);
    expect(row.mention_count).toBe(1);
  }

  // 重算：两个问题都映射到同一场会议 → 组不再成立，单独成线，旧合并线被锚点 qa 收起
  const a2 = { ...a };
  const b2 = { ...b, birthMeetingId: tx1, chain: [{ meeting_id: tx1, role: 'birth', at: '2026-11-26T00:00:00Z' }] };
  const again = await semanticGroupTopics(tx, { workspaceId: ws, scopeId: scope, topics: [a2, b2], questions: [
    { id: 'qa', text: a.topic, meetingId: tx1, at: a.lastActiveAt }, { id: 'qb', text: b.topic, meetingId: tx1, at: b.lastActiveAt },
  ] });
  expect(again.topics).toHaveLength(2);
  await ingestTopicLineage(tx, { workspaceId: ws, scopeId: scope, topics: again.topics });
  const visible = await tx.query(`SELECT topic, mention_count FROM v_content_storyline_lineage WHERE workspace_id = $1 ORDER BY topic`, [ws]);
  expect(visible.rows).toEqual([
    { topic: '商机承接角色怎么设', mention_count: 1 },
    { topic: '线下收口人放平台还是门店', mention_count: 1 },
  ]);
});

it('LLM 输出无法解析（被截断）时不写缓存，下次重新调用', async () => {
  const { ws, scope } = await setup();
  const a = t('qa', '甲问题', m1, '2026-11-13T00:00:00Z');
  const b = t('qb', '乙问题', m2, '2026-11-26T00:00:00Z');
  const qs: SemanticQuestion[] = [{ id: 'qa', text: a.topic, meetingId: m1, at: a.lastActiveAt }, { id: 'qb', text: b.topic, meetingId: m2, at: b.lastActiveAt }];
  let calls = 0;
  const llm = { async completeWithSystem() { calls++; return '{"groups":[{"label":"x","question_ids":["q1",'; }, async complete() { return ''; } };
  const r1 = await semanticGroupTopics(tx, { workspaceId: ws, scopeId: scope, topics: [a, b], questions: qs, llm: llm as any });
  expect(r1).toMatchObject({ llmCalls: 1, source: 'none' });
  expect(r1.topics).toHaveLength(2);
  expect((await tx.query(`SELECT count(*)::int n FROM content_storyline_groupings WHERE workspace_id = $1`, [ws])).rows[0].n).toBe(0);
  await semanticGroupTopics(tx, { workspaceId: ws, scopeId: scope, topics: [a, b], questions: qs, llm: llm as any });
  expect(calls).toBe(2);
});
