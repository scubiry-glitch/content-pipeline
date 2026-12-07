// api/src/modules/meeting-notes/review/inlineReviewService.ts
// 内联复核辅助服务：直接绑定无主承诺到人物并把 raw_name 写回 aliases（sticky，ADR-006 P2.5）

import type { DatabaseAdapter } from '../types.js';

export class InlineReviewError extends Error {
  constructor(
    public code: 'NOT_FOUND' | 'PERSON_NOT_FOUND' | 'WS_MISMATCH',
    message: string,
  ) {
    super(message);
  }
}

export interface BindUnownedCommitmentResult {
  ok: true;
  commitmentId: string;
  personId: string;
  ownerName: string;
  addedAlias: string | null;
}

/**
 * 将无主承诺（unowned: person_id IS NULL）绑定到目标人物：
 *  1. 更新 mn_commitments.person_id = personId
 *  2. 若存在 raw_name，则幂等追加到 mn_people.aliases，确保后续 staged 重跑能自动解析到该人物（sticky）
 *  3. 将同会议、同 raw_name 的 mn_unresolved_mentions 标记为 resolved
 */
export async function bindUnownedCommitment(
  db: DatabaseAdapter,
  commitmentId: string,
  personId: string,
  opts: { workspaceId?: string | null } = {},
): Promise<BindUnownedCommitmentResult> {
  const cRes = await db.query(
    `SELECT id::text AS id, workspace_id::text AS workspace_id, meeting_id::text AS meeting_id, raw_name
       FROM mn_commitments
      WHERE id = $1::uuid AND node_status = 'active'
      LIMIT 1`,
    [commitmentId],
  );
  const cRow = cRes.rows?.[0];
  if (!cRow) {
    throw new InlineReviewError('NOT_FOUND', `commitment ${commitmentId} not found`);
  }
  if (opts.workspaceId && cRow.workspace_id && String(cRow.workspace_id) !== opts.workspaceId) {
    throw new InlineReviewError('WS_MISMATCH', 'commitment 不属于当前 workspace');
  }

  const pRes = await db.query(
    `SELECT id::text AS id, workspace_id::text AS workspace_id, canonical_name, aliases
       FROM mn_people
      WHERE id = $1::uuid
      LIMIT 1`,
    [personId],
  );
  const pRow = pRes.rows?.[0];
  if (!pRow) {
    throw new InlineReviewError('PERSON_NOT_FOUND', `person ${personId} not found`);
  }
  if (cRow.workspace_id && pRow.workspace_id && String(pRow.workspace_id) !== String(cRow.workspace_id)) {
    throw new InlineReviewError('WS_MISMATCH', 'person 不属于同一 workspace');
  }

  await db.query(
    `UPDATE mn_commitments
        SET person_id = $2::uuid, updated_at = NOW()
      WHERE id = $1::uuid`,
    [commitmentId, personId],
  );

  const rawName = typeof cRow.raw_name === 'string' ? cRow.raw_name.trim() : '';
  const canonicalName = String(pRow.canonical_name ?? '');
  const existingAliases: string[] = Array.isArray(pRow.aliases) ? pRow.aliases.map(String) : [];
  let addedAlias: string | null = null;

  if (rawName && rawName !== canonicalName && !existingAliases.includes(rawName)) {
    const nextAliases = [...existingAliases, rawName];
    await db.query(
      `UPDATE mn_people
          SET aliases = $2::text[], updated_at = NOW()
        WHERE id = $1::uuid`,
      [personId, nextAliases],
    );
    addedAlias = rawName;
  }

  if (rawName && cRow.meeting_id) {
    await db.query(
      `UPDATE mn_unresolved_mentions
          SET status = 'resolved', resolved_person_id = $3::uuid, resolution = 'bound_inline', resolved_at = NOW()
        WHERE meeting_id = $1::uuid
          AND raw_name = $2
          AND status = 'pending'`,
      [cRow.meeting_id, rawName, personId],
    ).catch(() => { /* best effort */ });
  }

  return {
    ok: true,
    commitmentId,
    personId,
    ownerName: canonicalName,
    addedAlias,
  };
}
