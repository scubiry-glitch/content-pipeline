// CEO 个人身份绑定（"我是谁"）
// 存在 workspaces.settings->'ceoIdentity'，避免靠"近 60 天发言最多的人"盲猜。
// 未配置时平滑回退到近 60 天最高频具名发言人，并在 source 字段如实标出 'inferred'。

import type { DatabaseAdapter } from '../types.js';

export interface CeoIdentity {
  selfPersonId: string | null;
  selfPersonName: string | null;
  source: 'configured' | 'inferred' | 'none';
}

export interface IdentityCandidate {
  id: string;
  name: string;
  meetings: number;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * 读取工作区"我是谁"设置；若未显式设置，回退到近 60 天发言场次最多的具名人物。
 */
export async function getCeoIdentity(
  db: Pick<DatabaseAdapter, 'query'>,
  workspaceId: string | null,
  opts: { nowIso?: string } = {},
): Promise<CeoIdentity> {
  if (workspaceId) {
    try {
      const wsRes = await db.query(
        `SELECT settings->'ceoIdentity' AS identity FROM workspaces WHERE id = $1::uuid`,
        [workspaceId],
      );
      const saved = wsRes.rows[0]?.identity;
      const savedId = typeof saved?.selfPersonId === 'string' && UUID_RE.test(saved.selfPersonId)
        ? saved.selfPersonId
        : null;
      if (savedId) {
        // 以 mn_people 最新规范名为准；若人名查询失败退回保存的 name
        try {
          const pRes = await db.query(
            `SELECT id::text AS id, canonical_name AS name FROM mn_people WHERE id = $1::uuid LIMIT 1`,
            [savedId],
          );
          if (pRes.rows[0]) {
            return {
              selfPersonId: String(pRes.rows[0].id),
              selfPersonName: String(pRes.rows[0].name),
              source: 'configured',
            };
          }
        } catch {
          /* ignore and fallback to saved name */
        }
        if (typeof saved?.selfPersonName === 'string' && saved.selfPersonName.trim()) {
          return {
            selfPersonId: savedId,
            selfPersonName: saved.selfPersonName.trim(),
            source: 'configured',
          };
        }
      }
    } catch {
      /* workspaces.settings 不可读时走回退 */
    }
  }

  // 回退：近 60 天发言场次最多的具名人物（过滤说话人占位）
  const nowIso = opts.nowIso ?? new Date().toISOString();
  try {
    const whoRes = await db.query(
      `SELECT p.id::text AS person_id, p.canonical_name AS name, COUNT(DISTINCT sq.meeting_id)::int AS n
         FROM mn_speech_quality sq
         JOIN mn_people p ON p.id = sq.person_id
         JOIN v_mn_meeting m ON m.id::text = sq.meeting_id::text
        WHERE ($1::uuid IS NULL OR sq.workspace_id = $1::uuid)
          AND m.meeting_date > $2::timestamptz - INTERVAL '60 days'
          AND p.canonical_name !~ '^(说话人|Speaker|未知)'
        GROUP BY p.id, p.canonical_name
        ORDER BY n DESC
        LIMIT 1`,
      [workspaceId, nowIso],
    );
    if (whoRes.rows[0]?.person_id) {
      return {
        selfPersonId: String(whoRes.rows[0].person_id),
        selfPersonName: String(whoRes.rows[0].name),
        source: 'inferred',
      };
    }
  } catch {
    /* ignore */
  }

  return { selfPersonId: null, selfPersonName: null, source: 'none' };
}

/**
 * 列出近 90 天工作区内最活跃的具名人物，供设置页选择"我是谁"。
 */
export async function listIdentityCandidates(
  db: Pick<DatabaseAdapter, 'query'>,
  workspaceId: string | null,
  limit = 25,
): Promise<IdentityCandidate[]> {
  if (!workspaceId) return [];
  try {
    const r = await db.query(
      `SELECT p.id::text AS id, p.canonical_name AS name, COUNT(DISTINCT sq.meeting_id)::int AS meetings
         FROM mn_people p
         LEFT JOIN mn_speech_quality sq ON sq.person_id = p.id AND sq.workspace_id = $1::uuid
         LEFT JOIN v_mn_meeting m ON m.id::text = sq.meeting_id::text AND m.meeting_date > NOW() - INTERVAL '90 days'
        WHERE p.workspace_id = $1::uuid
          AND p.canonical_name !~ '^(说话人|Speaker|未知)'
          AND trim(p.canonical_name) <> ''
        GROUP BY p.id, p.canonical_name
        ORDER BY COUNT(DISTINCT m.id) DESC, p.canonical_name ASC
        LIMIT $2`,
      [workspaceId, limit],
    );
    return r.rows.map((row: any) => ({
      id: String(row.id),
      name: String(row.name),
      meetings: Number(row.meetings ?? 0),
    }));
  } catch {
    return [];
  }
}

/**
 * 保存工作区的"我是谁"设置（传 null 表示清除显式绑定，恢复自动推断）。
 */
export async function saveCeoIdentity(
  db: Pick<DatabaseAdapter, 'query'>,
  workspaceId: string,
  selfPersonId: string | null,
): Promise<{ ok: boolean; identity?: CeoIdentity; error?: string }> {
  let payload: { selfPersonId: string | null; selfPersonName: string | null };
  if (selfPersonId === null || selfPersonId === '') {
    payload = { selfPersonId: null, selfPersonName: null };
  } else {
    if (!UUID_RE.test(selfPersonId)) {
      return { ok: false, error: '无效的人物 ID' };
    }
    const p = await db.query(
      `SELECT id::text AS id, canonical_name AS name
         FROM mn_people
        WHERE id = $1::uuid AND (workspace_id = $2::uuid OR workspace_id IN (SELECT id FROM workspaces WHERE is_shared))
        LIMIT 1`,
      [selfPersonId, workspaceId],
    );
    if (!p.rows[0]) {
      return { ok: false, error: '当前工作区未找到该人物' };
    }
    payload = {
      selfPersonId: String(p.rows[0].id),
      selfPersonName: String(p.rows[0].name),
    };
  }

  await db.query(
    `UPDATE workspaces
        SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{ceoIdentity}', $2::jsonb, true)
      WHERE id = $1::uuid`,
    [workspaceId, JSON.stringify(payload)],
  );

  const identity = await getCeoIdentity(db, workspaceId);
  return { ok: true, identity };
}
