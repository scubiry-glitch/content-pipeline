// Boardroom · 口径一致性审查：拉简报 + L3 决策沿革 + 董事高频关切 + 逾期承诺 → 确定性发现 → 1 次模型审查 → 入库
// 纯计算在 consistency.ts。每次最多 1 次模型调用；输入指纹不变则 0 次。

import { businessMeeting } from '../meetingEvidence.js';
import { planningDay as day } from '../../planning/calendar.js';
import type { CeoEngineDeps } from '../../types.js';
import {
  buildConsistencyAudit,
  buildSourceCatalog,
  consistencyMemberHash,
  mismatchFindings,
  parseConsistencyLlm,
  sortFindings,
  type BriefSummary,
  type ClosedIssueItem,
  type ConsistencyAudit,
  type ConsistencyDocuments,
  type ConsistencyFacts,
  type ConsistencyMismatch,
} from './consistency.js';
import { getBoardroomDocumentFeed } from '../../../content-library/index.js';

interface Db { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> }


function extractTocTitles(toc: unknown): string[] {
  if (!Array.isArray(toc)) return [];
  return toc
    .map((item: any) => String(item?.title ?? item?.section ?? item?.name ?? (typeof item === 'string' ? item : '')).trim())
    .filter(Boolean)
    .slice(0, 12);
}

const EMPTY_DOCS: ConsistencyDocuments = { said: [], progress: [], external: [] };

/**
 * 知识库材料（P6.10）：经 App 2 公开接口取，再去掉已作为会议入库的文件（原件指纹 = 会议资产的 sha256）。
 * 取不到时返回空，不影响原有审计。
 */
export async function collectConsistencyDocuments(db: Db, workspaceId: string): Promise<ConsistencyDocuments> {
  try {
    const feed = await getBoardroomDocumentFeed(db, workspaceId);
    const shas = [...feed.said, ...feed.progress, ...feed.external].map((d) => d.sha256).filter((x): x is string => !!x);
    let asMeeting = new Set<string>();
    if (shas.length > 0) {
      const r = await db.query(
        `/* ceo:boardroom-doc-as-meeting */
         SELECT metadata->>'sha256' AS sha FROM assets
          WHERE workspace_id = $1::uuid AND type LIKE 'meeting%' AND metadata->>'sha256' = ANY($2::text[])`,
        [workspaceId, shas],
      );
      asMeeting = new Set(r.rows.map((x) => String(x.sha)));
    }
    const keep = <T extends { sha256: string | null }>(xs: T[]) => xs.filter((d) => !d.sha256 || !asMeeting.has(d.sha256));
    return { said: keep(feed.said), progress: keep(feed.progress), external: keep(feed.external) };
  } catch {
    // 知识库材料只是附加输入：读不到时按无材料处理，原有审计照常跑
    return EMPTY_DOCS;
  }
}

export async function collectConsistencyFacts(db: Db, workspaceId: string): Promise<ConsistencyFacts> {
  const [documents, dirRes] = await Promise.all([
    collectConsistencyDocuments(db, workspaceId),
    db.query(`SELECT 1 FROM ceo_directors WHERE workspace_id = $1::uuid LIMIT 1`, [workspaceId]).catch(() => ({ rows: [] })),
  ]);
  const [briefRes, supRes, recRes, conRes, lateRes, doneRes] = await Promise.all([
    db.query(
      `SELECT id::text, board_session, version, toc, COALESCE(generated_at, updated_at) AS dt
         FROM ceo_briefs
        WHERE workspace_id = $1::uuid
        ORDER BY updated_at DESC LIMIT 2`,
      [workspaceId],
    ),
    db.query(
      `SELECT d.id::text, d.title, d.is_current, COALESCE(d.needs_review, false) AS needs_review,
              m.id::text AS meeting_id, COALESCE(m.title, '') AS meeting_title, m.meeting_date,
              d2.title AS superseded_by_title
         FROM v_decision_lineage d
         JOIN v_mn_meeting m ON m.id::text = d.meeting_id::text
         LEFT JOIN v_decision_lineage d2 ON d2.id = d.superseded_by
        WHERE ${businessMeeting('m')} AND d.workspace_id = $1::uuid AND (d.is_current IS FALSE OR d.superseded_by IS NOT NULL)
          -- 90 天窗：只按 LIMIT 12 取会把多少年前的改口都翻出来当 high（G-B10-2）
          AND m.meeting_date > NOW() - INTERVAL '90 days'
        ORDER BY m.meeting_date DESC LIMIT 12`,
      [workspaceId],
    ),
    db.query(
      `SELECT d.id::text, d.title, d.is_current, COALESCE(d.needs_review, false) AS needs_review,
              m.id::text AS meeting_id, COALESCE(m.title, '') AS meeting_title, m.meeting_date
         FROM v_decision_lineage d
         JOIN v_mn_meeting m ON m.id::text = d.meeting_id::text
        WHERE ${businessMeeting('m')} AND d.workspace_id = $1::uuid AND d.is_current IS TRUE
          AND m.meeting_date > NOW() - INTERVAL '90 days'
        ORDER BY m.meeting_date DESC LIMIT 30`,
      [workspaceId],
    ),
    db.query(
      `SELECT c.id::text, c.topic, c.raised_count, c.raised_at,
              c.source_meeting_id::text AS source_meeting_id,
              COALESCE(sm.title, '') AS source_meeting_title,
              sm.meeting_date AS source_meeting_date,
              d.name AS director_name, COALESCE(d.role, '董事') AS role
         FROM ceo_director_concerns c
         JOIN ceo_directors d ON d.id = c.director_id AND d.workspace_id = c.workspace_id
         LEFT JOIN v_mn_meeting sm ON sm.id::text = c.source_meeting_id::text
        WHERE c.workspace_id = $1::uuid
          AND c.status = 'pending'
          AND c.raised_count >= 2
          AND NOT EXISTS (SELECT 1 FROM experts e WHERE lower(trim(e.name)) = lower(trim(d.name)))
        ORDER BY c.raised_count DESC, c.raised_at DESC LIMIT 15`,
      [workspaceId],
    ),
    db.query(
      `SELECT c.id::text, c.text, COALESCE(c.owner_name, '未指派') AS owner_name,
              COALESCE(c.overdue_days, 0)::int AS overdue_days,
              c.meeting_id::text AS meeting_id, COALESCE(m.title, '') AS meeting_title, m.meeting_date
         FROM v_commitment_ledger c
         LEFT JOIN v_mn_meeting m ON m.id::text = c.meeting_id::text
        -- 只认真正逾期的：at_risk 是「可能延期」，把它算进「已逾期」会让
        -- 每份材料都顶着一条不实的 high（G-B10-3）
        WHERE ${businessMeeting('m')} AND c.workspace_id = $1::uuid AND c.status = 'late'
        ORDER BY c.overdue_days DESC NULLS LAST LIMIT 10`,
      [workspaceId],
    ),
    // 规划台近 14 天办了的事：规则层要拿它压掉已闭环的悬案（G-B10-6）。
    // ceo_planning_items 没有 updated_at，按规划周 week_start 取（与 pulse.ts 同口径）；
    // 原来查 updated_at 会让整个审计在取数阶段报错。读不到时按无已办处理。
    db.query(
      `SELECT source_key, title, next_step
         FROM ceo_planning_items
        WHERE workspace_id = $1::uuid
          AND state = 'done'
          AND week_start >= (CURRENT_DATE - INTERVAL '14 days')
        ORDER BY week_start DESC
        LIMIT 20`,
      [workspaceId],
    ).catch(() => ({ rows: [] })),
  ]);

  const toBrief = (r: any): BriefSummary => ({
    id: r.id,
    boardSession: String(r.board_session ?? 'Board'),
    version: Number(r.version ?? 1),
    date: day(r.dt),
    tocTitles: extractTocTitles(r.toc),
  });

  return {
    latestBrief: briefRes.rows[0] ? toBrief(briefRes.rows[0]) : null,
    previousBrief: briefRes.rows[1] ? toBrief(briefRes.rows[1]) : null,
    supersededDecisions: supRes.rows.map((r) => ({
      id: r.id, title: String(r.title ?? ''), date: day(r.meeting_date),
      meetingId: r.meeting_id, meetingTitle: String(r.meeting_title ?? ''),
      isCurrent: Boolean(r.is_current), needsReview: Boolean(r.needs_review),
      supersededByTitle: r.superseded_by_title ?? null,
    })),
    recentDecisions: recRes.rows.map((r) => ({
      id: r.id, title: String(r.title ?? ''), date: day(r.meeting_date),
      meetingId: r.meeting_id, meetingTitle: String(r.meeting_title ?? ''),
      isCurrent: Boolean(r.is_current), needsReview: Boolean(r.needs_review),
    })),
    repeatedConcerns: conRes.rows.map((r) => ({
      id: r.id, directorName: String(r.director_name), role: String(r.role),
      topic: String(r.topic ?? ''), raisedCount: Number(r.raised_count ?? 1), raisedAt: day(r.raised_at),
      sourceMeetingId: r.source_meeting_id ?? null,
      sourceMeetingTitle: r.source_meeting_title ? String(r.source_meeting_title) : null,
      sourceMeetingDate: r.source_meeting_date ? day(r.source_meeting_date) : null,
    })),
    lateCommitments: lateRes.rows.map((r) => ({
      id: r.id, text: String(r.text ?? ''), ownerName: String(r.owner_name),
      overdueDays: Number(r.overdue_days ?? 0), meetingId: r.meeting_id ?? null,
      meetingTitle: String(r.meeting_title ?? ''), meetingDate: day(r.meeting_date),
    })),
    closedIssues: doneRes.rows.map((r): ClosedIssueItem => ({
      sourceKey: String(r.source_key ?? ''),
      title: String(r.title ?? ''),
      nextStep: r.next_step ? String(r.next_step) : null,
    })).filter((c) => c.sourceKey && c.title),
    documents,
    hasDirectors: (dirRes.rows?.length ?? 0) > 0,
  };
}

const CONSISTENCY_SYSTEM = `你是一位极其挑剔的董事会秘书与反方质询顾问。
对照下面给你的：上次/最新董事会简报目录、被推翻的历史决策、近期最新决策、董事反复追问仍未结案的关切、逾期承诺，以及知识库里的汇报材料（sources.documents：kind=口径 是之前对外说过的提纲/汇报/讲话，kind=进展 是督办清单/待办等现在的进度；background 是外部材料，只作背景）：
1. 写一句话结论（headline，≤36 字，直指最危险的口径错位）
2. 列出恰好 3 处「上次说的/汇报对象听到的」与「现在真实进展/决策」对不上的地方（mismatches，严格 3 条；每条 topic ≤14 字、saidBefore ≤45 字、realityNow ≤45 字）。
   每条必须给来源编号：saidSources 是「说的」出处，realitySources 是「现在」出处，只能用 sources 里出现过的编号（D 开头是文档、M 开头是会议），没有出处就给空数组，不许编造。
   同一件事在会议和文档里都出现时只写一条，把会议和文档的编号都列上。
3. 预测上会时最可能被当场追问的那一句话（toughestSentence：director 是提问人 + quote ≤60 字）。
   如果 reportAudience.registered 为 false，说明没有登记董事名单，「董事」指汇报对象：从口径材料的 who / 标题推断具体是谁（如行领导、某厅、合作方），director 填这个汇报对象，不要写「董事」。
4. 提恰好 3 个 CEO 上会前必须先回答自己的尖锐问题（questions，严格 3 条；只提问，不给建议；严格引用给定事实，不编造）。
只输出紧凑合法 JSON：{"headline":"...","mismatches":[{"topic":"...","saidBefore":"...","realityNow":"...","saidSources":["D1"],"realitySources":["M2","D3"]}],"toughestSentence":{"director":"...","quote":"..."},"questions":[{"q":"...","finding":"repeated_unanswered_concerns|decision_reversal|overdue_commitments_exposure|said_vs_reality_gap"}]}`;

export interface ConsistencyResult extends ConsistencyAudit {
  headline: string | null;
  mismatches: ConsistencyMismatch[];
  toughestSentence: { director: string; quote: string } | null;
  questions: Array<{ q: string; finding: string }>;
  degraded: boolean;
  generatedAt: string;
  memberHash: string;
  /** P6.10：工作区没有董事名单时为 'report_audience'，前端据此把「董事」显示为「汇报对象」 */
  audienceMode?: 'directors' | 'report_audience';
}

export async function runConsistencyCheck(
  deps: Pick<CeoEngineDeps, 'db' | 'llm'>,
  args: { workspaceId: string; runId?: string | null; force?: boolean },
): Promise<{ ok: boolean; result: any; error?: string }> {
  const facts = await collectConsistencyFacts(deps.db, args.workspaceId);
  const docCount = (facts.documents?.said.length ?? 0) + (facts.documents?.progress.length ?? 0);
  if (facts.repeatedConcerns.length === 0 && facts.recentDecisions.length === 0 && !facts.latestBrief && docCount === 0) {
    return { ok: true, result: { skipped: true, reason: 'missing_inputs', message: '缺少简报、决策、董事关切或汇报材料' } };
  }

  const memberHash = consistencyMemberHash(facts);
  if (!args.force) {
    const prev = await deps.db.query(
      `SELECT member_hash FROM ceo_boardroom_consistency WHERE workspace_id = $1::uuid ORDER BY generated_at DESC LIMIT 1`,
      [args.workspaceId],
    );
    if (prev.rows[0]?.member_hash === memberHash) {
      return { ok: true, result: { skipped: true, reason: 'member_hash_unchanged', memberHash } };
    }
  }

  const audit = buildConsistencyAudit(facts);
  let headline: string | null = null;
  let mismatches: ConsistencyMismatch[] = [];
  const catalog = buildSourceCatalog(facts);
  const mCode = (id: string | null | undefined) => (id ? catalog.meetingCode.get(id) : undefined);
  const docForPrompt = (d: NonNullable<ConsistencyFacts['documents']>['said'][number]) => ({
    id: catalog.docCode.get(d.assetId),
    kind: d.kind === 'said' ? '口径' : '进展',
    date: d.documentDate,
    title: d.title.slice(0, 60),
    who: d.who || undefined,
    what: d.what || undefined,
    when: d.when || undefined,
    howMuch: d.howMuch || undefined,
    claims: d.claims.length > 0 ? d.claims : undefined,
  });
  let toughestSentence: { director: string; quote: string } | null = null;
  let questions: Array<{ q: string; finding: string }> = [];
  let degraded = false;

  if (deps.llm?.isAvailable()) {
    // 已办结事项现在由 collectConsistencyFacts 一次读进来（规则层也用同一份），
    // 这里只是把它渲染成给模型的提示，不再重复查库
    const resolvedInPlanning: string[] = (facts.closedIssues ?? [])
      .slice(0, 8)
      .map((c) => `${c.title}${c.nextStep ? `（${c.nextStep.slice(0, 60)}）` : ''}`.trim())
      .filter(Boolean);

    try {
      const prompt = JSON.stringify({
        latestBrief: facts.latestBrief,
        previousBrief: facts.previousBrief,
        resolvedInPlanningNote: resolvedInPlanning.length > 0
          ? '以下事项 CEO 已在近 14 天规划台标记收口办结，除非有更新的反证，勿作为未决悬案重复追问'
          : undefined,
        resolvedInPlanning: resolvedInPlanning.length > 0 ? resolvedInPlanning : undefined,
        supersededDecisions: facts.supersededDecisions.slice(0, 6).map((d) => ({ src: mCode(d.meetingId), date: d.date, title: d.title, supersededBy: d.supersededByTitle })),
        recentDecisions: facts.recentDecisions.slice(0, 14).map((d) => ({ src: mCode(d.meetingId), date: d.date, title: d.title })),
        repeatedConcerns: facts.repeatedConcerns.slice(0, 8).map((c) => ({ src: mCode(c.sourceMeetingId), director: c.directorName, count: c.raisedCount, topic: c.topic })),
        lateCommitments: facts.lateCommitments.slice(0, 6).map((l) => ({ src: mCode(l.meetingId), owner: l.ownerName, overdueDays: l.overdueDays, text: l.text.slice(0, 60) })),
        reportAudience: { registered: facts.hasDirectors !== false },
        sources: {
          documents: [...(facts.documents?.said ?? []), ...(facts.documents?.progress ?? [])].map(docForPrompt),
          meetings: [...catalog.byCode.entries()]
            .filter(([code]) => code.startsWith('M'))
            .slice(0, 30)
            .map(([code, e]) => ({ id: code, date: e.date, title: e.title.slice(0, 50) })),
        },
        background: (facts.documents?.external ?? []).map((d) => ({ date: d.documentDate, title: d.title.slice(0, 50), what: d.what || undefined })),
      });
      const r = await deps.llm.invoke({
        system: CONSISTENCY_SYSTEM,
        prompt,
        responseFormat: 'json',
        maxTokens: 2400,
        temperature: 0.4,
        taskTag: 'boardroom-consistency:audit',
      });
      const parsed = parseConsistencyLlm(r.text);
      if (parsed && (parsed.mismatches.length > 0 || parsed.questions.length > 0)) {
        ({ headline, mismatches, toughestSentence, questions } = parsed);
      } else {
        degraded = true;
      }
    } catch {
      degraded = true;
    }
  } else {
    degraded = true;
  }

  // P6.10：模型差异 → 带证据的 finding（来源经目录校验）；降级时没有这类 finding
  const findings = sortFindings([...audit.findings, ...mismatchFindings(mismatches, catalog)]);
  const result: ConsistencyResult = {
    ...audit,
    findings,
    audienceMode: facts.hasDirectors === false ? 'report_audience' : 'directors',
    headline,
    mismatches,
    toughestSentence,
    questions,
    degraded,
    generatedAt: new Date().toISOString(),
    memberHash,
  };
  await deps.db.query(
    `INSERT INTO ceo_boardroom_consistency (workspace_id, member_hash, run_id, payload)
     VALUES ($1::uuid, $2, $3::uuid, $4::jsonb)`,
    [args.workspaceId, memberHash, args.runId ?? null, JSON.stringify(result)],
  );
  return {
    ok: true,
    result: {
      mismatches: mismatches.length,
      questions: questions.length,
      findings: findings.length,
      documents: docCount,
      degraded,
    },
  };
}

export async function getLatestConsistency(db: Db, workspaceId: string | null): Promise<ConsistencyResult | null> {
  const r = await db.query(
    `SELECT payload FROM ceo_boardroom_consistency WHERE ($1::uuid IS NULL OR workspace_id = $1::uuid) ORDER BY generated_at DESC LIMIT 1`,
    [workspaceId],
  );
  return (r.rows[0]?.payload as ConsistencyResult) ?? null;
}
