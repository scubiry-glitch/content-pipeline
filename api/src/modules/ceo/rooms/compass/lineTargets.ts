import { randomUUID } from 'node:crypto';
import type { DatabaseAdapter } from '../../types.js';

export async function readLineTargets(db: DatabaseAdapter, workspaceId: string) {
  const { rows } = await db.query(
    "SELECT settings->'ceoLineTargets' AS plan FROM workspaces WHERE id = $1::uuid", [workspaceId],
  );
  return rows.length ? rows[0].plan ?? { revision: null, targets: {} } : null;
}

export async function saveLineTargets(db: DatabaseAdapter, workspaceId: string, body: {
  revision?: unknown; targets?: unknown;
}) {
  const { revision, targets } = body;
  if ((revision !== null && typeof revision !== 'string') || !targets || typeof targets !== 'object' || Array.isArray(targets)) {
    return { ok: false, status: 400, error: '缺少有效的目标分配或版本。' };
  }
  const entries = Object.entries(targets);
  let total = 0;
  for (const [, pct] of entries) {
    if (typeof pct !== 'number' || !Number.isInteger(pct) || pct < 0 || pct > 100) {
      return { ok: false, status: 400, error: '每条主线的目标须为 0 至 100 的整数。' };
    }
    total += pct;
  }
  if (total > 100) return { ok: false, status: 400, error: '各主线合计不能超过 100%。' };

  const plan = { revision: randomUUID(), targets };
  const res = await db.query(
    `UPDATE workspaces w
        SET settings = jsonb_set(COALESCE(w.settings, '{}'::jsonb), '{ceoLineTargets}', $2::jsonb, true)
      WHERE w.id = $1::uuid
        AND (w.settings->'ceoLineTargets'->>'revision') IS NOT DISTINCT FROM $3::text
        AND NOT EXISTS (
          SELECT 1 FROM jsonb_object_keys($2::jsonb->'targets') AS t(id)
           WHERE NOT EXISTS (SELECT 1 FROM ceo_strategic_lines l
             WHERE l.workspace_id = w.id AND l.id::text = t.id AND l.kind = 'main' AND l.status = 'active')
        )
      RETURNING id`, [workspaceId, JSON.stringify(plan), revision],
  );
  return res.rows.length ? { ok: true, plan } : { ok: false, status: 409, error: '主线或目标已更新，请重新读取后再保存。' };
}
