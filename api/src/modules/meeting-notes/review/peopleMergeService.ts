// review/peopleMergeService.ts — 人物去重候选 + 可审计合并 / 撤销 + LLM 裁决
//
//   scanPeopleDuplicates      : 读库 → findDuplicatePairs → 候选入 mn_people_merge_candidates
//   mergePeopleLogged         : mn_merge_people_logged（快照 + 合并 + 日志，原子）
//   undoPeopleMerge           : mn_undo_merge
//   approve / reject candidate: 合并；或记入 mn_people_not_same，以后不再推荐
//   adjudicateCandidatesWithLLM: 把两人的名字/角色/会议/原话交给 LLM 判断 same|different|unsure（只写建议，不自动合并）
import type { MeetingNotesDeps } from '../types.js';
import { cleanAlias, isJunkAlias, matchKey, normalizeName } from '../parse/nameNormalize.js';
import { findDuplicatePairs, pairKey, type DedupePair, type DedupePerson } from './peopleDedupe.js';

type Db = { query(sql: string, params?: any[]): Promise<{ rows: any[] }> };

function err(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

const REFS_SQL = `
  (SELECT count(*) FROM mn_commitments c WHERE c.person_id = p.id)
+ (SELECT count(*) FROM mn_speech_quality s WHERE s.person_id = p.id)
+ (SELECT count(*) FROM mn_role_trajectory_points r WHERE r.person_id = p.id)
+ (SELECT count(*) FROM mn_decisions d WHERE d.proposer_person_id = p.id)
+ (SELECT count(*) FROM mn_focus_map f WHERE f.person_id = p.id)`;

export async function loadDedupePeople(db: Db, workspaceId?: string | null): Promise<DedupePerson[]> {
  const r = await db.query(
    `SELECT p.id::text, p.canonical_name, p.aliases, p.metadata->>'person_kind' AS person_kind,
            p.workspace_id::text, p.created_at, (${REFS_SQL})::int AS refs,
            COALESCE((SELECT array_agg(DISTINCT s.meeting_id::text) FROM mn_speech_quality s WHERE s.person_id = p.id), '{}') AS speaker_meetings
       FROM mn_people p
      WHERE ($1::uuid IS NULL OR p.workspace_id = $1::uuid)
        AND (p.metadata->>'is_person') IS DISTINCT FROM 'false'`,
    [workspaceId ?? null],
  );
  return (r.rows ?? []).map((x: any) => ({
    id: x.id,
    canonicalName: x.canonical_name,
    aliases: Array.isArray(x.aliases) ? x.aliases : [],
    personKind: x.person_kind ?? null,
    workspaceId: x.workspace_id ?? null,
    refs: Number(x.refs ?? 0),
    speakerMeetings: Array.isArray(x.speaker_meetings) ? x.speaker_meetings : [],
    createdAt: x.created_at ? String(x.created_at) : undefined,
  }));
}

export async function loadNotSame(db: Db): Promise<Set<string>> {
  const r = await db.query(`SELECT person_a::text AS a, person_b::text AS b FROM mn_people_not_same`);
  return new Set((r.rows ?? []).map((x: any) => pairKey(x.a, x.b)));
}

/** 扫描并把候选写入 mn_people_merge_candidates（pending 的会被刷新；merged/rejected 不动） */
export async function scanPeopleDuplicates(db: Db, opts: { workspaceId?: string | null; persist?: boolean } = {}): Promise<DedupePair[]> {
  const [people, notSame] = await Promise.all([loadDedupePeople(db, opts.workspaceId), loadNotSame(db)]);
  const pairs = findDuplicatePairs(people, { notSame });
  if (opts.persist !== false) {
    for (const p of pairs) {
      await db.query(
        `INSERT INTO mn_people_merge_candidates (workspace_id, person_a, person_b, tier, score, evidence)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6::jsonb)
         ON CONFLICT (person_a, person_b) DO UPDATE
            SET tier = EXCLUDED.tier, score = EXCLUDED.score, evidence = EXCLUDED.evidence
          WHERE mn_people_merge_candidates.status = 'pending'`,
        [p.workspaceId, p.a, p.b, p.tier, p.score, JSON.stringify({ ...p.evidence, auto: p.auto, target: p.target, source: p.source })],
      );
    }
  }
  return pairs;
}

export async function mergePeopleLogged(db: Db, targetId: string, sourceId: string, method: string, reason?: string): Promise<string> {
  if (targetId === sourceId) throw err('SAME_ID', '不能合并到自己');
  const r = await db.query(`SELECT mn_merge_people_logged($1::uuid, $2::uuid, $3, $4) AS log_id`, [targetId, sourceId, method, reason ?? null]);
  await tidyAliasesAfterMerge(db, targetId);
  return String(r.rows[0].log_id);
}

/**
 * mn_merge_people 会把 source 的整串正名并进 target.aliases，
 * 「说话人6、@Damon、说话人3」这类复合占位名会变成垃圾别名。合并后按 cleanAlias 收拾一遍。
 * 撤销走快照，不受影响。
 */
async function tidyAliasesAfterMerge(db: Db, targetId: string): Promise<void> {
  const r = await db.query(`SELECT canonical_name, aliases FROM mn_people WHERE id = $1`, [targetId]);
  const row = r.rows?.[0];
  if (!row) return;
  const old: string[] = Array.isArray(row.aliases) ? row.aliases : [];
  const seen = new Set<string>([matchKey(row.canonical_name)]);
  const keep: string[] = [];
  for (const a of old) {
    if (isJunkAlias(a)) continue;
    const v = cleanAlias(a) ?? normalizeName(a);
    if (!v) continue;
    const k = matchKey(v);
    if (seen.has(k)) continue;
    seen.add(k);
    keep.push(v);
  }
  if (keep.length === old.length && keep.every((a, i) => a === old[i])) return;
  await db.query(`UPDATE mn_people SET aliases = $2::text[], updated_at = NOW() WHERE id = $1`, [targetId, keep]);
}

export async function undoPeopleMerge(db: Db, logId: string): Promise<number> {
  const r = await db.query(`SELECT mn_undo_merge($1::uuid) AS n`, [logId]);
  return Number(r.rows?.[0]?.n ?? 0);
}

export async function listMergeLog(db: Db, limit = 50) {
  const r = await db.query(
    `SELECT l.id::text, l.target_id::text, l.source_id::text, l.method, l.reason, l.created_at, l.undone_at,
            l.snapshot->'source'->>'canonical_name' AS source_name,
            COALESCE(t.canonical_name, l.snapshot->'target'->>'canonical_name') AS target_name
       FROM mn_merge_log l LEFT JOIN mn_people t ON t.id = l.target_id
      ORDER BY l.created_at DESC LIMIT $1`,
    [Math.min(500, Math.max(1, limit))],
  );
  return r.rows ?? [];
}

export interface PeopleMergeCandidateRow {
  id: string;
  workspaceId: string | null;
  tier: string;
  score: number;
  status: string;
  evidence: any;
  llmVerdict: string | null;
  llmReason: string | null;
  a: { id: string; name: string; aliases: string[]; kind: string | null };
  b: { id: string; name: string; aliases: string[]; kind: string | null };
}

export async function listPeopleMergeCandidates(db: Db, opts: { status?: string; limit?: number } = {}): Promise<PeopleMergeCandidateRow[]> {
  const status = opts.status ?? 'pending';
  const limit = Math.min(500, Math.max(1, Number.isFinite(Number(opts.limit)) ? Number(opts.limit) : 100));
  const r = await db.query(
    `SELECT c.id::text, c.workspace_id::text, c.tier, c.score, c.status, c.evidence, c.llm_verdict, c.llm_reason,
            a.id::text AS a_id, a.canonical_name AS a_name, a.aliases AS a_aliases, a.metadata->>'person_kind' AS a_kind,
            b.id::text AS b_id, b.canonical_name AS b_name, b.aliases AS b_aliases, b.metadata->>'person_kind' AS b_kind
       FROM mn_people_merge_candidates c
       JOIN mn_people a ON a.id = c.person_a
       JOIN mn_people b ON b.id = c.person_b
      WHERE ($1 = 'all' OR c.status = $1)
      ORDER BY (c.evidence->>'auto')::boolean DESC NULLS LAST, c.score DESC, c.created_at ASC
      LIMIT $2`,
    [status, limit],
  );
  return (r.rows ?? []).map((x: any) => ({
    id: x.id, workspaceId: x.workspace_id ?? null, tier: x.tier, score: Number(x.score), status: x.status,
    evidence: x.evidence ?? {}, llmVerdict: x.llm_verdict ?? null, llmReason: x.llm_reason ?? null,
    a: { id: x.a_id, name: x.a_name, aliases: x.a_aliases ?? [], kind: x.a_kind ?? null },
    b: { id: x.b_id, name: x.b_name, aliases: x.b_aliases ?? [], kind: x.b_kind ?? null },
  }));
}

export async function approvePeopleMergeCandidate(db: Db, id: string, targetId?: string): Promise<{ logId: string; targetId: string; sourceId: string }> {
  const r = await db.query(`SELECT person_a::text AS a, person_b::text AS b, evidence, status FROM mn_people_merge_candidates WHERE id = $1`, [id]);
  const c = r.rows?.[0];
  if (!c) throw err('NOT_FOUND', `candidate ${id} not found`);
  if (c.status !== 'pending') throw err('NOT_PENDING', `candidate ${id} is ${c.status}`);
  const target = targetId ?? c.evidence?.target ?? c.a;
  if (target !== c.a && target !== c.b) throw err('BAD_TARGET', 'targetId 必须是候选中的一方');
  const source = target === c.a ? c.b : c.a;
  const logId = await mergePeopleLogged(db, target, source, 'candidate', `candidate ${id}`);
  await db.query(`UPDATE mn_people_merge_candidates SET status = 'merged', decided_at = NOW() WHERE id = $1`, [id]);
  return { logId, targetId: target, sourceId: source };
}

export async function rejectPeopleMergeCandidate(db: Db, id: string, reason?: string): Promise<boolean> {
  const r = await db.query(
    `UPDATE mn_people_merge_candidates SET status = 'rejected', decided_at = NOW()
      WHERE id = $1 RETURNING person_a::text AS a, person_b::text AS b, workspace_id::text AS ws`,
    [id],
  );
  const c = r.rows?.[0];
  if (!c) return false;
  const [a, b] = c.a < c.b ? [c.a, c.b] : [c.b, c.a];
  await db.query(
    `INSERT INTO mn_people_not_same (person_a, person_b, workspace_id, reason) VALUES ($1::uuid, $2::uuid, $3::uuid, $4)
     ON CONFLICT DO NOTHING`,
    [a, b, c.ws ?? null, reason ?? null],
  );
  return true;
}

// ---------- LLM 裁决 ----------

const ADJUDICATE_SYSTEM = `你是会议纪要人物消歧助手。给你同一工作区里的两条人物记录（名字、别名、角色、组织、出现的会议、原话摘录），
判断它们是否是同一个真实的人。常见同一人的情况：语音转写同音错字（王丽/王黎）、称谓（王总/一帆总）、昵称、中英文名。
常见不同人的情况：同姓不同名、同一场会议里两人对话、角色/组织明显不同。
只输出 JSON：{"verdict":"same|different|unsure","reason":"一句话理由"}`;

async function personContext(db: Db, id: string) {
  const r = await db.query(
    `SELECT p.canonical_name, p.aliases, p.role, p.org, p.metadata->>'description' AS description,
            (SELECT json_agg(t) FROM (
               SELECT COALESCE(NULLIF(trim(a.title), ''), '未命名会议') AS title
                 FROM mn_speech_quality s JOIN assets a ON a.id::text = s.meeting_id::text
                WHERE s.person_id = p.id ORDER BY a.created_at DESC LIMIT 5) t) AS meetings,
            (SELECT json_agg(t.text) FROM (SELECT text FROM mn_commitments WHERE person_id = p.id LIMIT 3) t) AS quotes
       FROM mn_people p WHERE p.id = $1`,
    [id],
  );
  return r.rows?.[0] ?? null;
}

export async function adjudicateCandidatesWithLLM(deps: MeetingNotesDeps, opts: { limit?: number } = {}): Promise<number> {
  const db = deps.db;
  const r = await db.query(
    `SELECT id::text, person_a::text AS a, person_b::text AS b, tier, evidence
       FROM mn_people_merge_candidates
      WHERE status = 'pending' AND llm_verdict IS NULL AND COALESCE((evidence->>'auto')::boolean, false) = false
      ORDER BY score DESC LIMIT $1`,
    [opts.limit ?? 50],
  );
  let n = 0;
  for (const c of r.rows ?? []) {
    const [pa, pb] = await Promise.all([personContext(db, c.a), personContext(db, c.b)]);
    if (!pa || !pb) continue;
    const user = `匹配层级：${c.tier}\n共同发言会议：${JSON.stringify(c.evidence?.coPresent ?? [])}\n\nA：${JSON.stringify(pa)}\n\nB：${JSON.stringify(pb)}`;
    try {
      const raw = await deps.llm.completeWithSystem(ADJUDICATE_SYSTEM, user, { temperature: 0, maxTokens: 300, responseFormat: 'json' } as any);
      const m = String(raw).match(/\{[\s\S]*\}/);
      const j = m ? JSON.parse(m[0]) : null;
      const verdict = ['same', 'different', 'unsure'].includes(j?.verdict) ? j.verdict : 'unsure';
      await db.query(`UPDATE mn_people_merge_candidates SET llm_verdict = $2, llm_reason = $3 WHERE id = $1`, [c.id, verdict, String(j?.reason ?? '').slice(0, 500)]);
      n++;
    } catch (e) {
      const msg = (e as Error).message;
      if (/No LLM provider/i.test(msg)) {
        console.warn('[adjudicate] 没有可用的 LLM provider（未配置 KIMI/CLAUDE/OPENAI/SILICONFLOW/VOLCANO/LLM_API_TOKEN），跳过裁决');
        break;
      }
      console.warn(`[adjudicate] candidate ${c.id} 失败: ${msg}`);
    }
  }
  return n;
}
