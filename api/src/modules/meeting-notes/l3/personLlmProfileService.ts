// api/src/modules/meeting-notes/l3/personLlmProfileService.ts
// 人物 AI 画像（GET/POST /people/:id/llm-profile）的会议发现、原料汇集与 prompt 组装。

import type { DatabaseAdapter } from '../types.js';
import {
  formatDocumentsPromptSection,
  loadProfileDocuments,
} from './personProfileDocuments.js';

export interface PersonProfileRow {
  id: string | null;
  canonical_name: string;
  aliases: unknown;
  role: string | null;
  org: string | null;
  metadata: Record<string, any> | null;
}

export interface PersonProfileSources {
  meetings: number;
  commitments: number;
  roleTrajectory: number;
  speechRows: number;
  silenceRows: number;
  biases: number;
  segments: number;
  decisions: number;
  judgments: number;
  questions: number;
  documents?: number;
  scopeId: string | null;
}

export interface CollectedPersonProfileMaterials {
  userPrompt: string;
  sources: PersonProfileSources;
}

interface MeetingRow {
  id: string;
  title: string | null;
  date: string | null;
  created_at: unknown;
}

const GENERIC_LABEL_RE = /^(?:说话人|speaker|参会人|主持人|未知)\s*\d*$/i;
const PER_MEETING_SEG_CAP = 5;
const PER_MEETING_MENTION_CAP = 4;
const SEG_CHAR_CAP = 400;

function safeJson(raw: string): any {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function normSpeaker(s: unknown): string {
  return String(s ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '');
}

function truncateText(text: string, maxChars: number): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars)}…` : cleaned;
}

/** 从 markdown / 文本转写中按说话人分块提取本人发言（用于无 parse_segments 的会议） */
export function extractSpeakerTurnsFromContent(
  content: string,
  speakerKeys: Set<string>,
  limit = PER_MEETING_SEG_CAP,
): string[] {
  if (!content || speakerKeys.size === 0) return [];
  const results: string[] = [];
  const lines = content.split(/\r?\n/);

  // 形式 1: `### 说话人4 01:23` / `## 张三` 标题后跟正文
  let activeSpeaker: string | null = null;
  let buf: string[] = [];
  const flush = () => {
    if (!activeSpeaker || results.length >= limit) {
      buf = [];
      return;
    }
    const text = buf.join(' ').replace(/\s+/g, ' ').trim();
    if (text.length >= 30) {
      results.push(truncateText(text, SEG_CHAR_CAP));
    }
    buf = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    const headingMatch = /^#{2,4}\s+(.+?)(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?\s*$/.exec(line);
    if (headingMatch) {
      flush();
      const speaker = normSpeaker(headingMatch[1]);
      activeSpeaker = speaker && speakerKeys.has(speaker) ? speaker : null;
      continue;
    }
    if (/^---+$/.test(line) || /^#\s+/.test(line)) {
      flush();
      activeSpeaker = null;
      continue;
    }
    if (activeSpeaker) {
      if (line) buf.push(line);
      continue;
    }

    // 形式 2: 单行 `张三：...` / `**张三**：...` / `张三(00:08:40): ...`
    if (results.length < limit) {
      const inlineMatch = /^(?:\*\*)?([^：:\n]{1,30}?)(?:\*\*)?(?:\s*[（(]?\d{1,2}:\d{2}(?::\d{2})?[)）]?)?[：:]\s*(.+)$/.exec(line);
      if (inlineMatch) {
        const speaker = normSpeaker(inlineMatch[1]);
        const text = inlineMatch[2].trim();
        if (speaker && speakerKeys.has(speaker) && text.length >= 30) {
          results.push(truncateText(text, SEG_CHAR_CAP));
        }
      }
    }
  }
  flush();
  return results.slice(0, limit);
}

/** 当会议里找不到本人直接发言时，提取提及该人物姓名/别名的上下文片段 */
export function extractMentionExcerptsFromContent(
  content: string,
  mentionNames: string[],
  limit = PER_MEETING_MENTION_CAP,
): string[] {
  if (!content || mentionNames.length === 0) return [];
  const cleanNames = mentionNames
    .map((n) => n.trim())
    .filter((n) => n.length >= 2 && !GENERIC_LABEL_RE.test(n));
  if (cleanNames.length === 0) return [];

  const lowered = cleanNames.map((n) => n.toLowerCase());
  const seen = new Set<string>();
  const results: string[] = [];

  for (const rawLine of content.split(/\r?\n/)) {
    if (results.length >= limit) break;
    const line = rawLine.replace(/^[-*#>\s]+/, '').trim();
    if (line.length < 8) continue;
    const low = line.toLowerCase();
    if (!lowered.some((name) => low.includes(name))) continue;
    const excerpt = truncateText(line, SEG_CHAR_CAP);
    if (seen.has(excerpt)) continue;
    seen.add(excerpt);
    results.push(excerpt);
  }
  return results;
}

function extractAnalysisSummary(rawSummary: unknown): string | null {
  if (!rawSummary) return null;
  if (typeof rawSummary === 'string') {
    const s = truncateText(rawSummary, 260);
    return s || null;
  }
  if (typeof rawSummary === 'object') {
    const obj = rawSummary as Record<string, any>;
    const candidates = [
      obj?.scqa?.answer,
      obj?.oneLiner,
      obj?.summary,
      obj?.conclusion,
      obj?.overview,
      obj?.scqa?.situation,
    ].filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
    if (candidates.length > 0) {
      return truncateText(candidates.join(' '), 280);
    }
  }
  return null;
}

/** 缓存陈旧度：自 generatedAt 之后该人物新关联的会议数（使用各表真实时间列） */
export async function countPersonMeetingsSince(
  db: DatabaseAdapter,
  personId: string,
  generatedAt: string,
): Promise<number> {
  const sc = await db.query(
    `SELECT COUNT(DISTINCT meeting_id)::int AS c FROM (
       SELECT meeting_id::text AS meeting_id FROM mn_speech_quality         WHERE person_id = $1 AND computed_at > $2::timestamptz
       UNION
       SELECT meeting_id::text AS meeting_id FROM mn_commitments            WHERE person_id = $1 AND created_at > $2::timestamptz
       UNION
       SELECT meeting_id::text AS meeting_id FROM mn_role_trajectory_points WHERE person_id = $1 AND detected_at > $2::timestamptz
       UNION
       SELECT meeting_id::text AS meeting_id FROM mn_silence_signals        WHERE person_id = $1 AND computed_at > $2::timestamptz
       UNION
       SELECT meeting_id::text AS meeting_id FROM mn_meeting_participants   WHERE confirmed_person_id = $1 AND COALESCE(confirmed_at, updated_at, created_at) > $2::timestamptz
       UNION
       SELECT meeting_id::text AS meeting_id FROM mn_decisions              WHERE proposer_person_id = $1 AND created_at > $2::timestamptz
       UNION
       SELECT abstracted_from_meeting_id::text AS meeting_id FROM mn_judgments WHERE author_person_id = $1 AND abstracted_from_meeting_id IS NOT NULL AND created_at > $2::timestamptz
       UNION
       SELECT COALESCE(last_raised_meeting_id, first_raised_meeting_id)::text AS meeting_id FROM mn_open_questions WHERE owner_person_id = $1 AND created_at > $2::timestamptz
       UNION
       SELECT meeting_id::text AS meeting_id FROM mn_cognitive_biases       WHERE by_person_id = $1 AND created_at > $2::timestamptz
     ) u
     WHERE meeting_id IS NOT NULL`,
    [personId, generatedAt],
  );
  return sc.rows[0]?.c ?? 0;
}

/** 汇集人物近 10 场关联会议、结构化轨迹、原文片段及文档/知识材料，拼出 LLM userPrompt */
export async function collectPersonProfileMaterials(
  db: DatabaseAdapter,
  person: PersonProfileRow,
  opts: {
    scopeId?: string | null;
    scopeUuid?: string | null;
    meetingIds?: string[];
    expertId?: string | null;
    knowledgeSourceIds?: string[];
    assetIds?: string[];
    workspaceId?: string | null;
  } = {},
): Promise<CollectedPersonProfileMaterials | null> {
  const id = person.id;
  const aliases: string[] = Array.isArray(person.aliases) ? person.aliases.map(String) : [];

  // 若该人物曾导出过专家，默认顺带纳入该专家的知识材料
  const inferredExpertId =
    opts.expertId ??
    (typeof person.metadata?.expert_export?.expert_id === 'string'
      ? String(person.metadata.expert_export.expert_id)
      : null);

  // 1) 收集该人物关联会议（支持按勾选 meetingIds 过滤；若显式传 [] 或无关联人物则跳过会议查询）
  const explicitMeetingIds = Array.isArray(opts.meetingIds) ? opts.meetingIds : null;
  let meetings: MeetingRow[] = [];
  if (id && (explicitMeetingIds === null || explicitMeetingIds.length > 0)) {
    const meetingsRes = await db.query(
      `SELECT DISTINCT m.id::text AS id, m.title, m.created_at,
              COALESCE(m.metadata->>'occurred_at', m.metadata->'analysis'->>'date') AS date,
              COALESCE(m.metadata->>'occurred_at', m.metadata->'analysis'->>'date', m.created_at::text) AS sort_key
         FROM (
           SELECT meeting_id::text AS meeting_id FROM mn_speech_quality           WHERE person_id = $1
           UNION
           SELECT meeting_id::text AS meeting_id FROM mn_commitments              WHERE person_id = $1 AND COALESCE(node_status, 'active') = 'active'
           UNION
           SELECT meeting_id::text AS meeting_id FROM mn_role_trajectory_points   WHERE person_id = $1
           UNION
           SELECT meeting_id::text AS meeting_id FROM mn_silence_signals          WHERE person_id = $1
           UNION
           SELECT meeting_id::text AS meeting_id FROM mn_meeting_participants     WHERE confirmed_person_id = $1
           UNION
           SELECT meeting_id::text AS meeting_id FROM mn_decisions                WHERE proposer_person_id = $1 AND COALESCE(node_status, 'active') = 'active'
           UNION
           SELECT abstracted_from_meeting_id::text AS meeting_id FROM mn_judgments WHERE author_person_id = $1 AND abstracted_from_meeting_id IS NOT NULL AND COALESCE(node_status, 'active') = 'active'
           UNION
           SELECT first_raised_meeting_id::text AS meeting_id FROM mn_open_questions WHERE owner_person_id = $1 AND first_raised_meeting_id IS NOT NULL AND COALESCE(node_status, 'active') = 'active'
           UNION
           SELECT last_raised_meeting_id::text AS meeting_id FROM mn_open_questions  WHERE owner_person_id = $1 AND last_raised_meeting_id IS NOT NULL AND COALESCE(node_status, 'active') = 'active'
           UNION
           SELECT meeting_id::text AS meeting_id FROM mn_assumptions              WHERE verifier_person_id = $1 AND COALESCE(node_status, 'active') = 'active'
           UNION
           SELECT meeting_id::text AS meeting_id FROM mn_cognitive_biases         WHERE by_person_id = $1
           UNION
           SELECT meeting_id::text AS meeting_id FROM mn_counterfactuals          WHERE rejected_by_person_id = $1 AND COALESCE(node_status, 'active') = 'active'
           UNION
           SELECT meeting_id::text AS meeting_id FROM mn_mental_model_invocations WHERE invoked_by_person_id = $1
           UNION
           SELECT meeting_id::text AS meeting_id FROM mn_focus_map                WHERE person_id = $1
           UNION
           SELECT first_seen_meeting_id::text AS meeting_id FROM mn_people        WHERE id = $1 AND first_seen_meeting_id IS NOT NULL
           UNION
           SELECT a2.id::text AS meeting_id FROM assets a2
            WHERE a2.metadata ? 'participantOverrides'
              AND EXISTS (SELECT 1 FROM jsonb_each_text(a2.metadata->'participantOverrides') e WHERE e.value = $1::text)
         ) mids
         JOIN assets m ON m.id::text = mids.meeting_id
        WHERE ($2::uuid IS NULL OR m.id::text IN (
                SELECT meeting_id::text FROM mn_scope_members WHERE scope_id = $2::uuid
              ))
        ORDER BY sort_key DESC
        LIMIT 20`,
      [id, opts.scopeUuid ?? null],
    );
    const allMeetings: MeetingRow[] = meetingsRes.rows ?? [];
    meetings = explicitMeetingIds
      ? allMeetings.filter((m) => explicitMeetingIds.includes(m.id)).slice(0, 12)
      : allMeetings.slice(0, 10);
  }

  // 1b) 收集知识材料（expert_knowledge_sources）+ 选中的知识库文档（assets）
  const documents = await loadProfileDocuments(db, {
    expertId: inferredExpertId,
    knowledgeSourceIds: opts.knowledgeSourceIds,
    assetIds: opts.assetIds,
    workspaceId: opts.workspaceId ?? null,
  });

  if (meetings.length === 0 && documents.length === 0) return null;
  const meetingIds = meetings.map((m) => m.id);

  // 2) 并行读取结构化轨迹与参会绑定（仅在有会议且有 person.id 时查）
  const emptyRes = { rows: [] as Record<string, any>[] };
  const [cmtR, roleR, sqR, silenceR, biasR, decR, jdgR, oqR, partR, assetR] =
    id && meetingIds.length > 0
      ? await Promise.all([
          db.query(
            `SELECT meeting_id::text AS meeting_id, text, due_at, state, progress, created_at
               FROM mn_commitments
              WHERE person_id = $1 AND meeting_id::text = ANY($2::text[]) AND COALESCE(node_status, 'active') = 'active'
              ORDER BY created_at DESC LIMIT 60`,
            [id, meetingIds],
          ).catch(() => emptyRes),
          db.query(
            `SELECT meeting_id::text AS meeting_id, role_label, confidence, detected_at
               FROM mn_role_trajectory_points
              WHERE person_id = $1 AND meeting_id::text = ANY($2::text[])
              ORDER BY detected_at DESC NULLS LAST LIMIT 30`,
            [id, meetingIds],
          ).catch(() => emptyRes),
          db.query(
            `SELECT meeting_id::text AS meeting_id, entropy_pct, followed_up_count,
                    quality_score, sample_quotes, computed_at
               FROM mn_speech_quality
              WHERE person_id = $1 AND meeting_id::text = ANY($2::text[])
              ORDER BY computed_at DESC NULLS LAST LIMIT 30`,
            [id, meetingIds],
          ).catch(() => emptyRes),
          db.query(
            `SELECT meeting_id::text AS meeting_id, topic_id, state, anomaly_score, computed_at
               FROM mn_silence_signals
              WHERE person_id = $1 AND meeting_id::text = ANY($2::text[])
              ORDER BY computed_at DESC NULLS LAST LIMIT 30`,
            [id, meetingIds],
          ).catch(() => emptyRes),
          db.query(
            `SELECT meeting_id::text AS meeting_id, bias_type, where_excerpt, severity, mitigated, created_at
               FROM mn_cognitive_biases
              WHERE by_person_id = $1 AND meeting_id::text = ANY($2::text[])
              ORDER BY created_at DESC LIMIT 20`,
            [id, meetingIds],
          ).catch(() => emptyRes),
          db.query(
            `SELECT meeting_id::text AS meeting_id, title, rationale, is_current, created_at
               FROM mn_decisions
              WHERE proposer_person_id = $1 AND meeting_id::text = ANY($2::text[]) AND COALESCE(node_status, 'active') = 'active'
              ORDER BY created_at DESC LIMIT 30`,
            [id, meetingIds],
          ).catch(() => emptyRes),
          db.query(
            `SELECT abstracted_from_meeting_id::text AS meeting_id, text, domain, reuse_count, created_at
               FROM mn_judgments
              WHERE author_person_id = $1 AND COALESCE(node_status, 'active') = 'active'
              ORDER BY reuse_count DESC NULLS LAST, created_at DESC LIMIT 20`,
            [id],
          ).catch(() => emptyRes),
          db.query(
            `SELECT COALESCE(last_raised_meeting_id, first_raised_meeting_id)::text AS meeting_id, text, status, times_raised
               FROM mn_open_questions
              WHERE owner_person_id = $1 AND COALESCE(node_status, 'active') = 'active'
              ORDER BY times_raised DESC NULLS LAST, created_at DESC LIMIT 20`,
            [id],
          ).catch(() => emptyRes),
          db.query(
            `SELECT meeting_id::text AS meeting_id, raw_label, normalized_label, role, occurrences
               FROM mn_meeting_participants
              WHERE confirmed_person_id = $1 AND meeting_id::text = ANY($2::text[])`,
            [id, meetingIds],
          ).catch(() => emptyRes),
          db.query(
            `SELECT id::text AS meeting_id,
                    metadata->'parse_segments'->'segments' AS segs,
                    metadata->'participantOverrides' AS participant_overrides,
                    metadata->'analysis'->'summary' AS analysis_summary,
                    content
               FROM assets
              WHERE id::text = ANY($1::text[])`,
            [meetingIds],
          ).catch(() => emptyRes),
        ])
      : [emptyRes, emptyRes, emptyRes, emptyRes, emptyRes, emptyRes, emptyRes, emptyRes, emptyRes, emptyRes];

  // 3) 按会议汇集参会角色与绑定的说话人标签（支持 说话人4 → personId 覆写）
  const participantByMeeting = new Map<string, { roles: Set<string>; labels: Set<string> }>();
  for (const row of partR.rows ?? []) {
    const mid = String(row.meeting_id);
    const entry = participantByMeeting.get(mid) ?? { roles: new Set(), labels: new Set() };
    if (row.role) entry.roles.add(String(row.role));
    if (row.raw_label) entry.labels.add(String(row.raw_label));
    if (row.normalized_label) entry.labels.add(String(row.normalized_label));
    participantByMeeting.set(mid, entry);
  }

  // 4) 原文片段：parse_segments → content 说话人发言 → content 提及片段 + 会议摘要
  const baseNames = [person.canonical_name, ...aliases].filter(Boolean);
  const speakerSegments: Array<{ meeting_id: string; text: string }> = [];
  const mentionExcerpts: Array<{ meeting_id: string; text: string }> = [];
  const meetingSummaries: Array<{ meeting_id: string; text: string }> = [];

  for (const row of assetR.rows ?? []) {
    const mid = String(row.meeting_id);
    const meetingLabels = new Set<string>(baseNames.map(normSpeaker).filter(Boolean));
    const pInfo = participantByMeeting.get(mid);
    if (pInfo) {
      for (const lbl of pInfo.labels) {
        const k = normSpeaker(lbl);
        if (k) meetingLabels.add(k);
      }
    }
    const overrides = row.participant_overrides;
    if (overrides && typeof overrides === 'object') {
      for (const [label, targetId] of Object.entries(overrides as Record<string, unknown>)) {
        if (String(targetId) === id) {
          const k = normSpeaker(label);
          if (k) meetingLabels.add(k);
        }
      }
    }

    // Tier 1: parse_segments
    const rawSegs = row.segs;
    const segs: unknown[] = Array.isArray(rawSegs) ? rawSegs : (typeof rawSegs === 'string' ? safeJson(rawSegs) ?? [] : []);
    let keptDirect = 0;
    if (Array.isArray(segs)) {
      for (const s of segs) {
        if (keptDirect >= PER_MEETING_SEG_CAP) break;
        if (!s || typeof s !== 'object') continue;
        const rec = s as Record<string, unknown>;
        const speaker = normSpeaker(rec.speaker);
        if (!speaker || !meetingLabels.has(speaker)) continue;
        const text = String(rec.text ?? '').trim();
        if (text.length < 30) continue;
        speakerSegments.push({ meeting_id: mid, text: truncateText(text, SEG_CHAR_CAP) });
        keptDirect++;
      }
    }

    // Tier 2: assets.content 说话人转写块（无 parse_segments 或未命中时降级）
    const content = typeof row.content === 'string' ? row.content : '';
    if (keptDirect === 0 && content) {
      const turns = extractSpeakerTurnsFromContent(content, meetingLabels, PER_MEETING_SEG_CAP);
      for (const t of turns) {
        speakerSegments.push({ meeting_id: mid, text: t });
        keptDirect++;
      }
    }

    // Tier 3: 若本场没有直接发言，从转写中提取提及该人物的上下文
    if (keptDirect === 0 && content) {
      for (const ex of extractMentionExcerptsFromContent(content, baseNames, PER_MEETING_MENTION_CAP)) {
        mentionExcerpts.push({ meeting_id: mid, text: ex });
      }
    }

    const summary = extractAnalysisSummary(row.analysis_summary);
    if (summary) {
      meetingSummaries.push({ meeting_id: mid, text: summary });
    }
  }

  // 补充 mn_speech_quality.sample_quotes（如有且尚未收录）
  const existingQuotes = new Set(speakerSegments.map((s) => s.text));
  for (const row of sqR.rows ?? []) {
    const quotes: unknown[] = Array.isArray(row.sample_quotes) ? row.sample_quotes : [];
    for (const q of quotes.slice(0, 3)) {
      const rawText = typeof q === 'string'
        ? q
        : (q && typeof q === 'object' ? String((q as Record<string, unknown>).text ?? '') : '');
      const text = truncateText(rawText, SEG_CHAR_CAP);
      if (text.length >= 15 && !existingQuotes.has(text)) {
        existingQuotes.add(text);
        speakerSegments.push({ meeting_id: String(row.meeting_id), text });
      }
    }
  }

  // 5) 拼装 userPrompt
  const meetingById = new Map(meetings.map((m) => [m.id, m]));
  const fmtMeeting = (mid: string) => {
    const m = meetingById.get(mid);
    return m ? `「${m.title ?? mid.slice(0, 8)}」(${m.date ?? '日期未知'})` : mid.slice(0, 8);
  };

  const lines: string[] = [];
  lines.push('# 人物画像生成原料', '');
  lines.push('## 基本信息');
  lines.push(`- 姓名：${person.canonical_name}`);
  if (aliases.length) lines.push(`- 别名：${aliases.join(', ')}`);
  if (person.role) lines.push(`- 角色：${person.role}`);
  if (person.org) lines.push(`- 组织：${person.org}`);
  const verifiedFacts = Array.isArray(person.metadata?.nameRepairProfile?.facts)
    ? person.metadata!.nameRepairProfile.facts
    : [];
  for (const fact of verifiedFacts) {
    if (fact?.field && fact?.value) {
      lines.push(`- 档案核验（${fact.field}）：${fact.value}`);
    }
  }
  lines.push('');

  if (meetings.length > 0) {
    lines.push(`## 参与的近 ${meetings.length} 场会议`);
    for (const m of meetings) {
      const roles = participantByMeeting.get(m.id)?.roles;
      const roleTag = roles && roles.size > 0 ? `（参会角色：${[...roles].join(' / ')}）` : '';
      lines.push(`- ${m.date ?? '?'} ${m.title ?? '(无标题)'}${roleTag}`);
    }
    lines.push('');
  }

  if (cmtR.rows.length) {
    lines.push(`## 承诺轨迹 (${cmtR.rows.length} 条)`);
    for (const c of cmtR.rows.slice(0, 30)) {
      lines.push(`- [${c.state}] ${fmtMeeting(c.meeting_id)} · ${c.text}${c.due_at ? ` (due ${String(c.due_at).slice(0, 10)})` : ''}`);
    }
    lines.push('');
  }

  if (decR.rows.length) {
    lines.push(`## 提出的决议 (${decR.rows.length} 条)`);
    for (const d of decR.rows.slice(0, 20)) {
      lines.push(`- ${fmtMeeting(d.meeting_id)} · ${d.title}${d.rationale ? ` — ${truncateText(String(d.rationale), 160)}` : ''}`);
    }
    lines.push('');
  }

  if (jdgR.rows.length) {
    lines.push(`## 可复用判断 (${jdgR.rows.length} 条)`);
    for (const j of jdgR.rows.slice(0, 15)) {
      lines.push(`- ${j.domain ? `[${j.domain}] ` : ''}${j.text} (复用 ${j.reuse_count ?? 0} 次)`);
    }
    lines.push('');
  }

  if (oqR.rows.length) {
    lines.push(`## 关注 / 待澄清问题 (${oqR.rows.length} 条)`);
    for (const q of oqR.rows.slice(0, 15)) {
      lines.push(`- [${q.status}] ${q.text} (提及 ${q.times_raised ?? 1} 次)`);
    }
    lines.push('');
  }

  if (roleR.rows.length) {
    lines.push('## 角色演化');
    for (const r of roleR.rows.slice(0, 20)) {
      lines.push(`- ${fmtMeeting(r.meeting_id)} → ${r.role_label} (置信 ${Number(r.confidence ?? 0).toFixed(2)})`);
    }
    lines.push('');
  }

  if (sqR.rows.length) {
    const avgEntropy = sqR.rows.reduce((s: number, r: any) => s + Number(r.entropy_pct ?? 0), 0) / sqR.rows.length;
    const totalFollowed = sqR.rows.reduce((s: number, r: any) => s + Number(r.followed_up_count ?? 0), 0);
    const avgQuality = sqR.rows.reduce((s: number, r: any) => s + Number(r.quality_score ?? 0), 0) / sqR.rows.length;
    lines.push(`## 发言质量汇总（最近 ${sqR.rows.length} 场）`);
    lines.push(`- 平均熵值（话题分散度）：${avgEntropy.toFixed(2)}`);
    lines.push(`- 被跟进次数总和：${totalFollowed}`);
    lines.push(`- 平均质量分：${avgQuality.toFixed(2)}`);
    lines.push('');
  }

  if (silenceR.rows.length) {
    const counts: Record<string, number> = {};
    for (const r of silenceR.rows) counts[String(r.state)] = (counts[String(r.state)] ?? 0) + 1;
    lines.push(`## 沉默信号分布（最近 ${silenceR.rows.length} 场）`);
    for (const k of Object.keys(counts)) lines.push(`- ${k}: ${counts[k]} 次`);
    lines.push('');
  }

  if (biasR.rows.length) {
    lines.push(`## 历史认知偏差（${biasR.rows.length} 条）`);
    for (const b of biasR.rows.slice(0, 12)) {
      lines.push(`- [${b.severity}] ${b.bias_type}${b.mitigated ? ' (已缓解)' : ''} — ${String(b.where_excerpt ?? '').slice(0, 160)}`);
    }
    lines.push('');
  }

  if (speakerSegments.length) {
    lines.push(`## 本人原文发言片段（共 ${speakerSegments.length} 段，每段最多 ${SEG_CHAR_CAP} 字）`);
    for (const s of speakerSegments) {
      lines.push(`- ${fmtMeeting(s.meeting_id)}: "${s.text}"`);
    }
    lines.push('');
  }

  if (mentionExcerpts.length) {
    lines.push(`## 会议中提及该人物的原文片段（共 ${mentionExcerpts.length} 段；非本人直接发言，仅作背景参考，勿当作 signature_phrases）`);
    for (const ex of mentionExcerpts) {
      lines.push(`- ${fmtMeeting(ex.meeting_id)}: "${ex.text}"`);
    }
    lines.push('');
  }

  if (meetingSummaries.length) {
    lines.push('## 参会会议纪要摘要');
    for (const ms of meetingSummaries) {
      lines.push(`- ${fmtMeeting(ms.meeting_id)}: ${ms.text}`);
    }
    lines.push('');
  }

  if (documents.length) {
    lines.push(...formatDocumentsPromptSection(documents));
  }

  return {
    userPrompt: lines.join('\n'),
    sources: {
      meetings: meetings.length,
      commitments: cmtR.rows.length,
      roleTrajectory: roleR.rows.length,
      speechRows: sqR.rows.length,
      silenceRows: silenceR.rows.length,
      biases: biasR.rows.length,
      segments: speakerSegments.length + mentionExcerpts.length,
      decisions: decR.rows.length,
      judgments: jdgR.rows.length,
      questions: oqR.rows.length,
      documents: documents.length,
      scopeId: opts.scopeId ?? null,
    },
  };
}
