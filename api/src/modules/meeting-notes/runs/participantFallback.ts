// runs/participantFallback.ts — 没匹配到人的占位说话人，默认给角色标签
//
// 流水线把分析结果写进 assets.metadata.participants 时，没对上人物的说话人名字就是「说话人N」，
// 而且是整组覆盖：上一轮人工确认过的「说话人3 → 品牌宣传片旁白」会被冲掉。
// 这里在写入前补一层，按可靠程度依次取：
//   1. carried：本场已有的角色 / 非与会人员标签（参会人表里记的原文哈希必须与当前文稿一致）
//   2. carried：同稿会议（另一工作区、逐字稿完全相同）上已有的标签
//   3. default：模型这一轮给出的 role →「角色（待实名）」
// 已确认到人的条目不碰；原始的「说话人N」始终保留在 rawLabel 里。这里只改显示名，不造人、不改绑定。

import { isSpeakerPlaceholder } from '../parse/nameNormalize.js';

/** 可以被复用的已知标签：人工核对过的角色标签、非与会人员 */
const CARRIABLE_SQL = `
  SELECT 'self'::text AS origin, p->>'rawLabel' AS label, p->>'name' AS name,
         p->>'role' AS role, p->>'identityStatus' AS identity_status
    FROM assets a
    JOIN LATERAL jsonb_array_elements(COALESCE(a.metadata->'participants', '[]'::jsonb)) p ON true
    JOIN mn_meeting_participants mp ON mp.meeting_id = a.id AND mp.normalized_label = p->>'rawLabel'
   WHERE a.id::text = $1::text
     AND COALESCE(p->>'identityStatus', '') NOT IN ('', 'user_confirmed')
     AND mp.metadata->'evidence'->>'sourceHash' = encode(sha256(convert_to(COALESCE(a.content, ''), 'UTF8')), 'hex')
  UNION ALL
  SELECT 'twin', p->>'rawLabel', p->>'name', p->>'role', p->>'identityStatus'
    FROM assets s
    JOIN assets a ON a.content = s.content AND a.workspace_id <> s.workspace_id
    JOIN LATERAL jsonb_array_elements(COALESCE(a.metadata->'participants', '[]'::jsonb)) p ON true
   WHERE s.id::text = $1::text
     AND COALESCE(s.content, '') <> ''
     AND COALESCE(p->>'identityStatus', '') NOT IN ('', 'user_confirmed')`;

export interface KnownParticipantLabel {
  origin: 'self' | 'twin';
  label: string;
  name: string;
  role: string | null;
  identityStatus: string;
}

interface KnownRow {
  origin: 'self' | 'twin';
  label: string | null;
  name: string | null;
  role: string | null;
  identity_status: string | null;
}

/** 「说话人 12」「说话人12」「Speaker 12」视为同一个标签 */
function placeholderKey(s: unknown): string {
  return typeof s === 'string' ? s.replace(/\s+/g, '').toLowerCase() : '';
}

/** 模型给的 role 是空的、占位的或只有符号时，不能当显示名 */
function usableRole(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const role = raw.trim();
  if (!role || /^[\s\-—–/、,，.。()（）]*$/.test(role) || isSpeakerPlaceholder(role)) return null;
  return role.length <= 60 ? role : null;
}

export async function loadKnownParticipantLabels(
  db: { query: (sql: string, params?: unknown[]) => Promise<{ rows?: unknown[] }> },
  meetingId: string,
): Promise<KnownParticipantLabel[]> {
  const res = await db.query(CARRIABLE_SQL, [meetingId]);
  const out: KnownParticipantLabel[] = [];
  for (const row of (res.rows ?? []) as KnownRow[]) {
    const name = (row.name ?? '').trim();
    if (!row.label || !name || isSpeakerPlaceholder(name)) continue;
    out.push({ origin: row.origin, label: row.label, name, role: row.role ?? null, identityStatus: row.identity_status ?? '' });
  }
  return out;
}

export interface ParticipantFallbackResult<T> {
  participants: T[];
  /** 用了本场 / 同稿会议已有标签的条数 */
  carried: number;
  /** 用模型 role 生成「角色（待实名）」的条数 */
  defaulted: number;
}

/**
 * next：这一轮分析得到、即将写入 assets.metadata.participants 的条目（已带 confirmedPersonId）。
 * 同一标签既有本场标签又有同稿标签时，以本场为准。
 */
export function applyParticipantFallback<T extends Record<string, unknown>>(
  next: T[],
  known: KnownParticipantLabel[],
): ParticipantFallbackResult<T> {
  const byLabel = new Map<string, KnownParticipantLabel>();
  for (const k of known) {
    const key = placeholderKey(k.label);
    if (!key) continue;
    const prev = byLabel.get(key);
    // 同一标签既有同稿标签又有本场标签时，本场为准（与传入顺序无关）
    if (!prev || (prev.origin !== 'self' && k.origin === 'self')) byLabel.set(key, k);
  }
  let carried = 0;
  let defaulted = 0;
  const participants = next.map((p) => {
    const rawName = typeof p.name === 'string' ? p.name : '';
    if (p.confirmedPersonId || !isSpeakerPlaceholder(rawName)) return p;
    const k = byLabel.get(placeholderKey(rawName));
    if (k) {
      carried += 1;
      return {
        ...p,
        name: k.name,
        role: k.role ?? p.role ?? null,
        rawLabel: rawName,
        identityStatus: k.identityStatus,
        participantFallback: 'carried',
      };
    }
    const role = usableRole(p.role);
    if (!role) return p;
    defaulted += 1;
    return {
      ...p,
      name: `${role}（待实名）`,
      rawLabel: rawName,
      identityStatus: 'default_role',
      participantFallback: 'default',
    };
  });
  return { participants, carried, defaulted };
}
