// axes/knowledge/topicLineageComputer.ts — 议题谱系（出生 / 提及 / 决策 / 终结）
//
// ADR-005 G3.5：链条补全（旧实现链条里只有 birth，last_active 取 assets.created_at）。
//   - 议题 = active 的未决问题；
//   - mention = G0.2 的会议集合（metadata.raised_meeting_ids）+ first/last_raised + re_raises 边所在会议；
//   - decision = resolves 边（哪个决策、在哪场会议解决了它）；
//   - death = 已解决时落在最后一个决策 / 最后一次活动；
//   - 日期一律取 v_mn_meeting.meeting_date；mention_count = 链条里的不同会议数。
// health_state：已解决 → dead；否则按最后活跃距今 >30 天 endangered、>90 天 dead
// （每日规则 l3/dailyRules.ts 的 endangered 会随时间继续降级）。
// ADR-006 P4.4：本模块只计算，写入经 App 2 ingestTopicLineage（content_storylines），按工作区分组；
// mn_topic_lineage 只读保留到观察期结束。
// 语义合并：有 scope 时，项目里绑定会议的会议级问题（scope_id 为空）也算进来——但某场会议已有挂在本 scope
// 下的问题时只用那些，避免同一会议两份抽取重复成线；然后经 App 2 semanticGroupTopics 按意思合并
// （不传 semanticLlm 时只用缓存的分组，不调 LLM）。
// 同一场会议的多份文档（重复导入 / 分段 / 逐字稿 + 纪要，mn_meeting_same_as）先映射到规范会议再计数。

import { emptyResult, type ComputeArgs, type ComputeResult, normalizeScopeIdForPersist } from '../_shared.js';
import type { MeetingNotesDeps } from '../../types.js';
import { buildTopicLineage } from '../../l3/knowledgeDerivations.js';
import { loadSameMeetingMap } from '../../dedupe/sameMeetingRepository.js';
import { ingestTopicLineage, remapStorylineMeetings, semanticGroupTopics, type SemanticQuestion, type TopicLineageInput } from '../../../content-library/index.js';

const MAX_TOPICS = 200;

export interface TopicLineageOptions {
  /** 传入才会在缓存未命中时调 LLM 做语义分组（手动合并脚本 / 接口）；会议运行时不传 */
  semanticLlm?: Parameters<typeof semanticGroupTopics>[1]['llm'];
}

export async function computeTopicLineage(
  deps: MeetingNotesDeps,
  args: ComputeArgs,
  opts: TopicLineageOptions = {},
): Promise<ComputeResult & { semanticLlmCalls?: number; semanticGroups?: number }> {
  const out = emptyResult('topic_lineage');
  const scopeId = normalizeScopeIdForPersist(args);

  const cols = `q.id, q.text AS topic, q.status, q.first_raised_meeting_id AS birth, q.last_raised_meeting_id,
                q.times_raised, q.metadata->'raised_meeting_ids' AS raised,
                COALESCE(q.workspace_id, s.workspace_id)::text AS workspace_id`;
  const r = scopeId
    ? await deps.db.query(
        `SELECT ${cols}
           FROM mn_open_questions q LEFT JOIN mn_scopes s ON s.id = q.scope_id
          WHERE q.node_status = 'active'
            AND (
              q.scope_id = $1::uuid
              OR (
                q.scope_id IS NULL
                AND q.workspace_id = (SELECT workspace_id FROM mn_scopes WHERE id = $1::uuid)
                AND q.first_raised_meeting_id::text IN (SELECT meeting_id::text FROM mn_scope_members WHERE scope_id = $1::uuid)
                AND q.first_raised_meeting_id::text NOT IN (
                  SELECT first_raised_meeting_id::text FROM mn_open_questions
                   WHERE scope_id = $1::uuid AND node_status = 'active' AND first_raised_meeting_id IS NOT NULL)
              )
            )
          ORDER BY q.updated_at DESC
          LIMIT ${MAX_TOPICS}`,
        [scopeId],
      )
    : await deps.db.query(
        `SELECT ${cols}
           FROM mn_open_questions q LEFT JOIN mn_scopes s ON s.id = q.scope_id
          WHERE q.node_status = 'active'
          ORDER BY q.updated_at DESC
          LIMIT ${MAX_TOPICS}`,
        [],
      );
  const rows = r.rows.filter((row: any) => String(row.topic || '').trim());
  if (rows.length === 0) return out;

  let sameAs = new Map<string, string>();
  try {
    sameAs = await loadSameMeetingMap(deps.db, rows.map((row: any) => (row.workspace_id ? String(row.workspace_id) : '')));
  } catch (e) {
    console.warn('[topicLineage] mn_meeting_same_as 不可用，按原会议计数:', (e as Error).message);
  }
  const canon = (id: string): string => sameAs.get(id) ?? id;

  const ids = rows.map((row: any) => String(row.id));
  const relR = await deps.db.query(
    `SELECT rel, src_id, dst_id, meeting_id
       FROM mn_relations
      WHERE status = 'active'
        AND dst_type = 'mn.question'
        AND dst_id = ANY($1::uuid[])
        AND rel IN ('re_raises', 'resolves')`,
    [ids],
  );
  const reRaises = new Map<string, string[]>();
  const resolutions = new Map<string, Array<{ meetingId: string; decisionId: string }>>();
  for (const e of relR.rows as any[]) {
    const q = String(e.dst_id);
    if (!e.meeting_id) continue;
    if (e.rel === 're_raises') {
      const l = reRaises.get(q) ?? [];
      l.push(canon(String(e.meeting_id)));
      reRaises.set(q, l);
    } else {
      const l = resolutions.get(q) ?? [];
      l.push({ meetingId: canon(String(e.meeting_id)), decisionId: String(e.src_id) });
      resolutions.set(q, l);
    }
  }

  const raisedOf = (row: any): string[] => {
    const set = new Set<string>();
    const raised = Array.isArray(row.raised) ? row.raised : [];
    for (const m of raised) if (m) set.add(canon(String(m)));
    if (row.birth) set.add(canon(String(row.birth)));
    if (row.last_raised_meeting_id) set.add(canon(String(row.last_raised_meeting_id)));
    return [...set];
  };

  const meetingIds = new Set<string>();
  for (const row of rows) {
    for (const m of raisedOf(row)) meetingIds.add(m);
    for (const m of reRaises.get(String(row.id)) ?? []) meetingIds.add(m);
    for (const x of resolutions.get(String(row.id)) ?? []) meetingIds.add(x.meetingId);
  }
  const dR = await deps.db.query(
    `SELECT id, meeting_date FROM v_mn_meeting WHERE id = ANY($1::text[])`,
    [[...meetingIds]],
  );
  const meetingDates = new Map<string, string | Date | null>(
    dR.rows.map((x: any) => [String(x.id), x.meeting_date ?? null]),
  );

  // 按工作区分组：全局（scope 为空）计算也不得跨工作区去重或写入（规则 9）。
  const byWorkspace = new Map<string, TopicLineageInput[]>();
  const seenTopics = new Set<string>();
  for (const row of rows) {
    const workspaceId = row.workspace_id ? String(row.workspace_id) : '';
    const topic: string = String(row.topic || '').trim().slice(0, 200);
    if (!workspaceId || seenTopics.has(`${workspaceId}|${topic}`)) {
      out.skipped++;
      continue;
    }
    seenTopics.add(`${workspaceId}|${topic}`);
    const lineage = buildTopicLineage({
      birthMeetingId: row.birth ? canon(String(row.birth)) : null,
      raisedMeetingIds: raisedOf(row),
      reRaiseMeetingIds: reRaises.get(String(row.id)) ?? [],
      resolutions: resolutions.get(String(row.id)) ?? [],
      status: row.status ?? null,
      meetingDates,
    });
    const mentionCount = Math.max(lineage.mentionCount, Number(row.times_raised) || 0, 1);
    const list = byWorkspace.get(workspaceId) ?? [];
    list.push({
      topic,
      sourceQuestionId: String(row.id),
      birthMeetingId: row.birth
        ? canon(String(row.birth))
        : lineage.chain.find((e) => e.role === 'birth')?.meeting_id ?? null,
      healthState: lineage.healthState,
      lastActiveAt: lineage.lastActiveAt,
      chain: lineage.chain as TopicLineageInput['chain'],
      mentionCount,
    });
    byWorkspace.set(workspaceId, list);
  }

  const byId = new Map(rows.map((row: any) => [String(row.id), row]));
  let semanticLlmCalls = 0;
  let semanticGroups = 0;
  for (const [workspaceId, rawTopics] of byWorkspace) {
    let topics = rawTopics;
    if (scopeId) {
      const questions: SemanticQuestion[] = rawTopics.map((t) => {
        const row = byId.get(String(t.sourceQuestionId)) as any;
        const birth = row?.birth ? canon(String(row.birth)) : t.birthMeetingId;
        const d = birth ? meetingDates.get(birth) : null;
        return {
          id: String(t.sourceQuestionId),
          text: t.topic,
          meetingId: birth ?? null,
          at: d ? new Date(d as any).toISOString() : t.lastActiveAt,
        };
      });
      const sem = await semanticGroupTopics(deps.db, { workspaceId, scopeId, topics: rawTopics, questions, llm: opts.semanticLlm });
      topics = sem.topics;
      semanticLlmCalls += sem.llmCalls;
      semanticGroups += sem.groups.length;
    }
    if (sameAs.size > 0) await remapStorylineMeetings(deps.db, workspaceId, scopeId, sameAs);
    const res = await ingestTopicLineage(deps.db, { workspaceId, scopeId, topics });
    out.created += res.upserted;
    out.skipped += res.skipped;
  }

  return { ...out, semanticLlmCalls, semanticGroups };
}
