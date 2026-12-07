import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { PoolClient } from 'pg';
import { getClient } from '../../../src/db/connection.js';
import { ingestTopicLineage } from '../../../src/modules/content-library/storylines/repository.js';
import { semanticGroupTopics, type SemanticQuestion } from '../../../src/modules/content-library/storylines/semanticMerge.js';
import type { TopicLineageInput } from '../../../src/modules/content-library/storylines/engine.js';

let tx: PoolClient;
beforeEach(async () => { tx = await getClient(); await tx.query('BEGIN'); });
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

it('合并线吸收旧的单条线：视图只剩合并线；组解散后单条线重新出现', async () => {
  const { ws, scope } = await setup();
  const a = t('qa', '上线亮点选哪个', m1, '2026-11-13T00:00:00Z');
  const b = t('qb', '发布会讲什么亮点', m2, '2026-11-26T00:00:00Z');
  await ingestTopicLineage(tx, { workspaceId: ws, scopeId: scope, topics: [a, b] });

  const llm = { calls: 0, async completeWithSystem() { this.calls++; return JSON.stringify({ groups: [{ label: '上线亮点', question_ids: ['qa', 'qb'] }] }); }, async complete() { return ''; } };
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

  // 组解散（单条线被重新写入）→ 取消吸收
  await ingestTopicLineage(tx, { workspaceId: ws, scopeId: scope, topics: [a] });
  const after = await tx.query(`SELECT topic FROM v_content_storyline_lineage WHERE workspace_id = $1 ORDER BY topic`, [ws]);
  expect(after.rows.map((r) => r.topic)).toEqual(['上线亮点', '上线亮点选哪个']);
});
