import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PoolClient } from 'pg';
import { getClient } from '../../../src/db/connection.js';
import { ingestTopicLineage } from '../../../src/modules/content-library/storylines/repository.js';
import { topicKey, type TopicLineageInput } from '../../../src/modules/content-library/storylines/engine.js';
import { copyLegacyLineage, isClean, preflight, reconcile } from '../../../src/modules/content-library/storylines/lineageBackfill.js';

let tx: PoolClient;
beforeEach(async () => {
  tx = await getClient();
  await tx.query('BEGIN');
  // 故事线相关 DB 测试串行：重放迁移是 DDL，并行时会交叉加锁死锁
  await tx.query('SELECT pg_advisory_xact_lock(7006)');
  await tx.query(readFileSync('src/modules/content-library/migrations/013-storylines.sql', 'utf8'));
  await tx.query(readFileSync('src/modules/content-library/migrations/017-storyline-semantic.sql', 'utf8'));
});
afterEach(async () => {
  await tx.query('ROLLBACK');
  tx.release();
});

const M1 = randomUUID();
const M2 = randomUUID();
const topic = (t: string, chain: TopicLineageInput['chain']): TopicLineageInput => ({
  topic: t, birthMeetingId: chain[0]?.meeting_id ?? null, healthState: 'alive',
  lastActiveAt: chain.at(-1)?.at ?? null, chain, mentionCount: chain.length,
});

describe('content_storylines 写入接口（真实本地库）', () => {
  it('幂等、只增不减、人工命名受保护、按工作区隔离', async () => {
    const [wsA, wsB] = [randomUUID(), randomUUID()];
    const t = `议题-${randomUUID()}`;
    const birth = { meeting_id: M1, role: 'birth', at: '2026-10-01T00:00:00.000Z' };
    const mention = { meeting_id: M2, role: 'mention', at: '2026-11-01T00:00:00.000Z' };
    await ingestTopicLineage(tx, { workspaceId: wsA, scopeId: null, topics: [topic(t, [birth, mention])] });
    await ingestTopicLineage(tx, { workspaceId: wsA, scopeId: null, topics: [topic(t, [birth])] });
    await ingestTopicLineage(tx, { workspaceId: wsB, scopeId: null, topics: [topic(t, [birth])] });

    const a = await tx.query(`SELECT * FROM v_content_storyline_lineage WHERE workspace_id = $1`, [wsA]);
    expect(a.rows).toHaveLength(1);
    expect(a.rows[0].lineage_chain).toEqual([birth, mention]);
    expect(a.rows[0].mention_count).toBe(2);
    const b = await tx.query(`SELECT * FROM v_content_storyline_lineage WHERE workspace_id = $1`, [wsB]);
    expect(b.rows).toHaveLength(1);
    expect(b.rows[0].id).not.toBe(a.rows[0].id);

    await tx.query(`UPDATE content_storylines SET label = '人工命名', label_source = 'manual' WHERE id = $1`, [a.rows[0].id]);
    await ingestTopicLineage(tx, { workspaceId: wsA, scopeId: null, topics: [topic(` ${t} `, [birth])] });
    const after = await tx.query(`SELECT topic FROM v_content_storyline_lineage WHERE workspace_id = $1`, [wsA]);
    expect(after.rows.map((r) => r.topic)).toEqual(['人工命名']);

    // RLS：设置为 B 时看不到 A（FORCE RLS 对表 owner 生效；超级用户仍会绕过，见租户隔离线 T4）
    const { rows: [role] } = await tx.query(`SELECT rolsuper FROM pg_roles WHERE rolname = current_user`);
    if (!role.rolsuper) {
      await tx.query(`SELECT set_config('app.workspace_id', $1, true)`, [wsB]);
      const seen = await tx.query(`SELECT count(*)::int AS n FROM content_storylines WHERE workspace_id = $1`, [wsA]);
      expect(seen.rows[0].n).toBe(0);
    }
  });

  it('旧表回填后逐行对账无差异，且 SQL 身份键与 topicKey 一致', async () => {
    // 切换（12-06）后旧表冻结、新表继续演进（语义合并 / 同场会议映射），
    // 对账只在“切换时刻”成立：事务内清空新表再回填（ROLLBACK 后不影响真实数据）
    await tx.query('DELETE FROM content_storyline_members WHERE storyline_id IN (SELECT id FROM mn_topic_lineage)');
    await tx.query('DELETE FROM content_storylines WHERE id IN (SELECT id FROM mn_topic_lineage)');
    const p = await preflight(tx);
    const copied = await copyLegacyLineage(tx);
    const r = await reconcile(tx);
    expect(copied.storylines).toBe(p.attributable);
    expect(isClean(p, r)).toBe(true);
    // 重复回填幂等
    await copyLegacyLineage(tx);
    expect(isClean(p, await reconcile(tx))).toBe(true);
    const keys = await tx.query(`SELECT label, topic_key FROM content_storylines WHERE id IN (SELECT id FROM mn_topic_lineage)`);
    const mismatched = keys.rows.filter((k) => topicKey(k.label) !== k.topic_key);
    expect(mismatched).toEqual([]);
  });
});
