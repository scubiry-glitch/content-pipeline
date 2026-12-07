/**
 * ADR-006 P2.5 · 内联复核 sticky 集成测试（真实 Postgres）：
 *  1. 对 proposed 关系一键 confirm / reject → status 变为 active / rejected，created_by = 'human'
 *  2. 模拟重跑 staged（replaceRelationsForSource + upsertRelation createdBy='llm'）
 *  3. 验证人工确认与驳回结果完全保留，不被 LLM 覆盖或撤回
 *  4. 验证无主承诺 bindUnownedCommitment 后 v_commitment_ledger.unowned=false 且 raw_name 写入 mn_people.aliases
 */
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { describe, it, expect, afterAll } from 'vitest';
import { query } from '../../../src/db/connection.js';
import { confirmRelation, rejectRelation } from '../../../src/modules/meeting-notes/review/relationReviewService.js';
import { bindUnownedCommitment } from '../../../src/modules/meeting-notes/review/inlineReviewService.js';
import { replaceRelationsForSource, upsertRelation } from '../../../src/modules/meeting-notes/relations/relationStore.js';

const db = { query };

describe('P2.5 · 内联复核 sticky 集成测试（复核后重跑 staged 保留人工结果）', () => {
  const wsId = randomUUID();
  const meetingId = randomUUID();
  const d1 = randomUUID();
  const d2 = randomUUID();
  const a1 = randomUUID();
  const personId = randomUUID();
  const cmtId = randomUUID();

  afterAll(async () => {
    // 清理本次隔离 workspace 的全部测试数据
    await query(`DELETE FROM mn_relations WHERE workspace_id = $1::uuid`, [wsId]).catch(() => {});
    await query(`DELETE FROM mn_commitments WHERE workspace_id = $1::uuid`, [wsId]).catch(() => {});
    await query(`DELETE FROM mn_assumptions WHERE workspace_id = $1::uuid`, [wsId]).catch(() => {});
    await query(`DELETE FROM mn_decisions WHERE workspace_id = $1::uuid`, [wsId]).catch(() => {});
    await query(`DELETE FROM mn_people WHERE workspace_id = $1::uuid`, [wsId]).catch(() => {});
    await query(`DELETE FROM assets WHERE workspace_id = $1::uuid`, [wsId]).catch(() => {});
    await query(`DELETE FROM workspaces WHERE id = $1::uuid`, [wsId]).catch(() => {});
  });

  it('confirm/reject 关系在 staged 重跑后仍保持 human sticky，unowned 承诺绑定后写回别名', async () => {
    // 0. 准备隔离工作区 + 节点 + 两条 proposed L2 关系 + 一条无主承诺
    const uRes = await query(`SELECT id FROM users LIMIT 1`);
    const ownerId = uRes.rows[0]?.id ?? randomUUID();
    await query(
      `INSERT INTO workspaces (id, name, slug, owner_id) VALUES ($1::uuid, 'P2.5 Sticky Test WS', $2, $3::uuid)`,
      [wsId, `p25-sticky-${wsId.slice(0, 8)}`, ownerId],
    );
    await query(
      `INSERT INTO assets (id, title, content, content_type, workspace_id, type)
       VALUES ($1, 'P2.5 Sticky Test Meeting', 'test transcript', 'text/plain', $2::uuid, 'meeting_note')`,
      [meetingId, wsId],
    );

    await query(
      `INSERT INTO mn_people (id, canonical_name, aliases, workspace_id)
       VALUES ($1::uuid, '周岚', '{}'::text[], $2::uuid)`,
      [personId, wsId],
    );
    await query(
      `INSERT INTO mn_decisions (id, meeting_id, title, source, workspace_id, node_status)
       VALUES ($1::uuid, $2::uuid, '旧方案 4000 万', 'staged', $3::uuid, 'active'),
              ($4::uuid, $2::uuid, '新方案 6000 万', 'staged', $3::uuid, 'active')`,
      [d1, meetingId, wsId, d2],
    );
    await query(
      `INSERT INTO mn_assumptions (id, meeting_id, text, evidence_grade, verification_state, source, workspace_id, node_status)
       VALUES ($1::uuid, $2::uuid, '推理算力需求持续增长', 'B', 'unverified', 'staged', $3::uuid, 'active')`,
      [a1, meetingId, wsId],
    );
    await query(
      `INSERT INTO mn_commitments (id, meeting_id, person_id, raw_name, text, state, source, workspace_id, node_status)
       VALUES ($1::uuid, $2::uuid, NULL, '老周', '提交退出路径对比', 'on_track', 'staged', $3::uuid, 'active')`,
      [cmtId, meetingId, wsId],
    );

    const relConfirmId = await upsertRelation(db, {
      workspaceId: wsId,
      srcType: 'mn.decision',
      srcId: d2,
      dstType: 'mn.decision',
      dstId: d1,
      rel: 'supersedes',
      layer: 'L2',
      meetingId,
      confidence: 0.72,
      createdBy: 'llm',
      status: 'proposed',
      promptVersion: 'stage2@v1',
    });
    const relRejectId = await upsertRelation(db, {
      workspaceId: wsId,
      srcType: 'mn.meeting',
      srcId: meetingId,
      dstType: 'mn.assumption',
      dstId: a1,
      rel: 'confirms',
      layer: 'L2',
      meetingId,
      confidence: 0.68,
      createdBy: 'llm',
      status: 'proposed',
      promptVersion: 'stage2@v1',
    });
    expect(relConfirmId).toBeTruthy();
    expect(relRejectId).toBeTruthy();

    // 1. 人工内联复核：确认 rel1、驳回 rel2、绑定无主承诺到周岚
    const confirmed = await confirmRelation(db, relConfirmId!, { workspaceId: wsId, userId: 'tester' });
    expect(confirmed).toMatchObject({ status: 'active', createdBy: 'human' });

    const rejected = await rejectRelation(db, relRejectId!, { workspaceId: wsId, userId: 'tester', reason: '误匹配' });
    expect(rejected).toMatchObject({ status: 'rejected', createdBy: 'human' });

    const bound = await bindUnownedCommitment(db, cmtId, personId, { workspaceId: wsId });
    expect(bound).toMatchObject({ ok: true, ownerName: '周岚', addedAlias: '老周' });

    // 2. 模拟 staged 重跑（Stage 2 试图替换/重写同一会议同一 stage 的所有 L2 边）
    const rerunRes = await replaceRelationsForSource(db, {
      workspaceId: wsId,
      meetingId,
      layer: 'L2',
      promptVersion: 'stage2@v2',
      relations: [
        // LLM 再次试图以低置信度把已驳回的 confirms 写回 proposed
        {
          workspaceId: wsId,
          srcType: 'mn.meeting',
          srcId: meetingId,
          dstType: 'mn.assumption',
          dstId: a1,
          rel: 'confirms',
          layer: 'L2',
          meetingId,
          confidence: 0.95,
          createdBy: 'llm',
          status: 'active',
          promptVersion: 'stage2@v2',
        },
        // 并且 LLM 本次漏掉了已人工确认的 supersedes
      ],
    });
    expect(rerunRes.skippedHuman + rerunRes.skippedRejected).toBeGreaterThanOrEqual(1);

    // 再单独测试直接 upsertRelation(createdBy='llm') 试图覆盖 human 确认边
    await upsertRelation(db, {
      workspaceId: wsId,
      srcType: 'mn.decision',
      srcId: d2,
      dstType: 'mn.decision',
      dstId: d1,
      rel: 'supersedes',
      layer: 'L2',
      meetingId,
      confidence: 0.51,
      createdBy: 'llm',
      status: 'proposed',
      promptVersion: 'stage2@v2',
    });

    // 3. 验证两条人工复核边在 Postgres 中原封不动
    const afterRels = await query(
      `SELECT id::text AS id, rel, status, created_by, confidence
         FROM mn_relations
        WHERE id IN ($1::uuid, $2::uuid)`,
      [relConfirmId, relRejectId],
    );
    const byId = new Map(afterRels.rows.map((r: any) => [r.id, r]));
    expect(byId.get(relConfirmId)).toMatchObject({ status: 'active', created_by: 'human' });
    expect(byId.get(relRejectId)).toMatchObject({ status: 'rejected', created_by: 'human' });

    // 4. 验证 v_commitment_ledger.unowned=false 且 mn_people.aliases 含 '老周'
    const cmtView = await query(
      `SELECT owner_name, unowned FROM v_commitment_ledger WHERE id = $1::uuid`,
      [cmtId],
    );
    expect(cmtView.rows[0]).toMatchObject({ owner_name: '周岚', unowned: false });

    const personRow = await query(`SELECT aliases FROM mn_people WHERE id = $1::uuid`, [personId]);
    expect(personRow.rows[0].aliases).toContain('老周');
  });
});
