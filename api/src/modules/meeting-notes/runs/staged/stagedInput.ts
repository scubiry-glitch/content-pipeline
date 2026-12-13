// runs/staged/stagedInput.ts — 加载会议转写 + 花名册 + 主体注册表，构建 Stage 0（stagedRunner 与 Stage 2 重放共用）

import type { MeetingNotesDeps } from '../../types.js';
import { PersonRoster } from '../personRoster.js';
import { buildStage0, type Stage0Result } from './stage0.js';

/** 主体注册表只收这些类型（人物走花名册，概念/指标/事件噪声太大） */
export const ENTITY_REGISTRY_TYPES = ['company', 'organization', 'product', 'project', 'technology', 'brand'];

export async function loadEntityCandidates(
  deps: Pick<MeetingNotesDeps, 'db'>,
  content: string,
): Promise<Array<{ id: string; name: string; type: string | null; aliases: string[] }>> {
  try {
    const r = await deps.db.query(
      `SELECT id, canonical_name, entity_type, aliases
         FROM content_entities
        WHERE entity_type = ANY($2::text[])
          AND length(canonical_name) >= 2
          AND (position(canonical_name in $1) > 0
               OR EXISTS (SELECT 1 FROM unnest(COALESCE(aliases, '{}'::text[])) a
                           WHERE length(a) >= 2 AND position(a in $1) > 0))
        LIMIT 300`,
      [content, ENTITY_REGISTRY_TYPES],
    );
    return r.rows.map((row: any) => ({
      id: String(row.id),
      name: String(row.canonical_name),
      type: row.entity_type ?? null,
      aliases: Array.isArray(row.aliases) ? row.aliases.map(String) : [],
    }));
  } catch (e) {
    console.warn('[stagedRunner] 主体候选加载失败，注册表为空:', (e as Error).message);
    return [];
  }
}

export interface StagedInput {
  asset: { id: string; title: string | null; content: string; metadata: any; workspace_id: string | null; page_version: string };
  roster: PersonRoster | null;
  stage0: Stage0Result;
}

export async function prepareStagedInput(deps: MeetingNotesDeps, meetingId: string): Promise<StagedInput> {
  const a = await deps.db.query(
    `SELECT id, title, content, metadata, workspace_id,
            md5(jsonb_build_array(metadata->'analysis', metadata->'participants',metadata->'participantOverrides',
              metadata->'attendanceReview', (SELECT jsonb_agg(jsonb_build_array(mp.id,mp.status,mp.confirmed_person_id,mp.raw_label,mp.role) ORDER BY mp.id)
              FROM mn_meeting_participants mp WHERE mp.meeting_id=assets.id AND mp.status IN ('confirmed','rejected')))::text) AS page_version
       FROM assets
      WHERE id = $1 AND content IS NOT NULL AND length(content) > 0`,
    [meetingId],
  );
  const asset = a.rows[0];
  if (!asset) throw new Error(`staged: 会议 ${meetingId} not found 或无内容`);

  // staged 模式始终使用花名册（只做匹配，不造人；未解析的人名在 Stage 1.5 进复核队列）
  let roster: PersonRoster | null = null;
  try {
    roster = await PersonRoster.build(deps, meetingId);
  } catch (e) {
    console.warn('[stagedRunner] PersonRoster.build 失败，Stage 0 无花名册:', (e as Error).message);
  }
  const entities = await loadEntityCandidates(deps, String(asset.content));

  const stage0 = buildStage0({
    content: String(asset.content),
    people: roster?.listMembers() ?? [],
    attendeeIds: roster?.attendees() ?? [],
    entities,
    matchSpeaker: roster ? (label) => {
      const m = roster!.match(label);
      return { personId: m.personId, tier: m.tier };
    } : undefined,
  });
  return { asset, roster, stage0 };
}
