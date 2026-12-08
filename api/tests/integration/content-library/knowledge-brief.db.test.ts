import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { PoolClient } from 'pg';
import { getClient } from '../../../src/db/connection.js';
import { getCeoKnowledgeBrief } from '../../../src/modules/content-library/ceoBridge/knowledgeBrief.js';

let tx: PoolClient;
beforeEach(async () => { tx = await getClient(); await tx.query('BEGIN'); });
afterEach(async () => { await tx.query('ROLLBACK'); tx.release(); });

it('CEO 知识简报：外部佐证只取本工作区非会议文档；专家闭环按工作区统计心智模型命中率', async () => {
  const { rows } = await tx.query('SELECT id FROM workspaces WHERE is_shared IS NOT TRUE ORDER BY id LIMIT 2');
  const [wsA, wsB] = [rows[0].id, rows[1].id];
  const token = `佐证${randomUUID().slice(0, 6)}`;
  const asset = async (ws: string) => {
    const id = randomUUID();
    await tx.query(`INSERT INTO assets(id, title, content, content_type, workspace_id, signal_tier) VALUES ($1,$2,'x','txt',$3,'high')`, [id, `研报-${id.slice(0, 4)}`, ws]);
    await tx.query(`INSERT INTO content_facts(asset_id, subject, predicate, object, confidence, is_current) VALUES ($1,$2,'同比','+12%',0.9,true)`, [id, token]);
    return id;
  };
  const docA = await asset(wsA);
  await asset(wsB);

  const model = `模型${randomUUID().slice(0, 6)}`;
  const expertId = `T-${randomUUID().slice(0, 8)}`;
  await tx.query(`INSERT INTO expert_profiles(expert_id, name, workspace_id, method) VALUES ($1,'测试专家',$2,$3::jsonb)`,
    [expertId, wsA, JSON.stringify({ frameworks: [`${model}：用于判断瓶颈`] })]);
  const scopeA = randomUUID();
  const scopeB = randomUUID();
  await tx.query(`INSERT INTO mn_scopes(id, kind, slug, name, workspace_id) VALUES ($1,'project',$2,'A 项目',$3), ($4,'project',$5,'B 项目',$6)`,
    [scopeA, `a-${scopeA.slice(0, 8)}`, wsA, scopeB, `b-${scopeB.slice(0, 8)}`, wsB]);
  await tx.query(`INSERT INTO mn_model_hitrates(scope_id, model_name, total_invocations, correct_count) VALUES
    ($1, $2, 4, 3), ($3, $4, 100, 0)`, [scopeA, `${model}（bottleneck）`, scopeB, model]);

  const brief = await getCeoKnowledgeBrief(tx, wsA, { terms: [token] });
  expect(brief.evidence.map((e) => e.assetId)).toEqual([docA]);
  expect(brief.evidence[0]).toMatchObject({ signalTier: 'high', statement: `${token} · 同比 · +12%` });
  const loop = brief.expertLoop.find((r) => r.expertId === expertId)!;
  expect(loop.models).toEqual([{ model, invocations: 4, hitRate: 0.75 }]);
  expect(loop.modelHitRate).toBe(0.75);

  const briefB = await getCeoKnowledgeBrief(tx, wsB, { terms: [token] });
  expect(briefB.evidence.every((e) => e.assetId !== docA)).toBe(true);
  expect(briefB.expertLoop.some((r) => r.expertId === expertId)).toBe(false);
});
