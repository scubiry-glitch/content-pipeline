// Situation · 盲区雷达：取数（经 App 2 公开桥 + v_mn_meeting + v_content_storyline_lineage）→ 模型语义差集 → 确定性发现 → 模型提 3 个尖锐问题 → 入库
// 纯计算在 blindspot.ts。每次最多 2 次模型调用；输入指纹不变则 0 次。

import { businessMeeting } from '../meetingEvidence.js';
import { planningDay as day } from '../../planning/calendar.js';
import type { CeoEngineDeps } from '../../types.js';
import { collectKbExternalTopics } from '../../../content-library/index.js';
import {
  blindspotMemberHash,
  buildBlindspotRadar,
  buildDeterministicHeadline,
  parseTopicAssessments,
  validateBlindspotOutput,
  type BlindspotFacts,
  type BlindspotRadar,
} from './blindspot.js';

interface Db { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> }

const MAX_MEETINGS = 120;
const MAX_L5_TOPICS = 60;

export async function collectBlindspotFacts(
  db: Db,
  workspaceId: string,
  opts: { weeks?: number; now?: Date } = {},
): Promise<BlindspotFacts> {
  const weeks = opts.weeks ?? 12;
  const now = opts.now ?? new Date();
  const nowIso = now.toISOString();

  // 1. 经 App 2 公开接口拉去重后的外部知识库议题 + 证据文档（遵守 ADR-006 规则 5）
  const corpus = await collectKbExternalTopics(db as any, workspaceId, { limit: 35 });

  // 2. 近 N 周会议
  const meetingsRes = await db.query(
    `SELECT m.id::text, COALESCE(m.title, '') AS title, m.meeting_date,
            COALESCE(array_agg(DISTINCT s.name) FILTER (WHERE s.name IS NOT NULL), '{}') AS scopes
       FROM v_mn_meeting m
       LEFT JOIN mn_scope_members sm ON sm.meeting_id::text = m.id::text
       LEFT JOIN mn_scopes s ON s.id = sm.scope_id
      WHERE ${businessMeeting('m')} AND m.workspace_id = $1::uuid
        AND m.meeting_date > $2::timestamptz - make_interval(weeks => $3::int)
        AND m.meeting_date <= $2::timestamptz
      GROUP BY m.id, m.title, m.meeting_date
      ORDER BY m.meeting_date DESC
      LIMIT ${MAX_MEETINGS}`,
    [workspaceId, nowIso, weeks],
  );

  // 3. L5 会议议题脉络（走 v_content_storyline_lineage 公开视图）
  const l5Res = await db.query(
    `SELECT id::text, topic, mention_count, last_active_at
       FROM v_content_storyline_lineage
      WHERE workspace_id = $1::uuid
        AND last_active_at > $2::timestamptz - make_interval(weeks => $3::int)
      ORDER BY mention_count DESC, last_active_at DESC
      LIMIT ${MAX_L5_TOPICS}`,
    [workspaceId, nowIso, weeks],
  );

  // 4. 当前激活的战略主线/支线（用于校准外部议题与主营业务的相关度，排除无关行业研报噪声）
  let strategicLines: Array<{ name: string; kind: string }> = [];
  try {
    const slRes = await db.query(
      `SELECT name, kind
         FROM ceo_strategic_lines
        WHERE workspace_id = $1::uuid
          AND status = 'active'
          AND kind IN ('main', 'branch')
        ORDER BY CASE kind WHEN 'main' THEN 0 ELSE 1 END, created_at DESC
        LIMIT 12`,
      [workspaceId],
    );
    strategicLines = slRes.rows.map((r) => ({
      name: String(r.name ?? ''),
      kind: String(r.kind ?? 'branch'),
    }));
  } catch {
    strategicLines = [];
  }

  return {
    windowWeeks: weeks,
    asOfDate: nowIso.slice(0, 10),
    kbCorpus: {
      uniqueExternalDocs: corpus.uniqueExternalDocs,
      totalExternalFacts: corpus.totalExternalFacts,
      latestExternalDate: corpus.latestExternalDate,
    },
    kbTopics: corpus.topics,
    meetings: meetingsRes.rows.map((r) => ({
      id: r.id,
      title: r.title,
      date: day(r.meeting_date),
      scopes: r.scopes ?? [],
    })),
    l5Topics: l5Res.rows.map((r) => ({
      id: r.id,
      topic: String(r.topic ?? ''),
      mentionCount: Number(r.mention_count ?? 1),
      lastActiveAt: day(r.last_active_at),
    })),
    strategicLines,
  };
}

const ASSESS_SYSTEM = `你是 CEO 的外部视野雷达分析员。
下面有三组清单：
1) CEO 当前激活的战略主线/支线（核心业务锚点）
2) 外部知识库议题（来自非会议研报与外部资料，附带文档数与样本标题）
3) CEO 近期的会议标题与 L5 会议议题

任务：逐一评估每个外部知识库议题（T1..Tn）：
- status：
  - "covered"：CEO 近期会议里已经重点讨论过该议题或其同义领域（如 旅居/酒店若已充分对标则算 covered）
  - "underdiscussed"：会议里只是顺带提过一两句，讨论深度远不如知识库储备
  - "blindspot"：近期会议与 L5 议题里基本没出现过
- relevance：严格对照「CEO 当前战略主线/支线」与近期会议的真实业务判断相关度：
  - "high"：直接关系到某条激活主线/支线的竞品、监管、资金/银行合作、核心产品或商业模式
  - "medium"：与当前业务有一定关联或跨行业可借鉴
  - "low"：明显属于无关行业（如与主线无关的通用泛财经/消费/医疗研报）的存量噪声，一律标 low，不打扰 CEO
- reason：≤24 字中文一句话说明判断依据

只输出 JSON：{"m":[[序号,"blindspot"|"underdiscussed"|"covered","high"|"medium"|"low","简短依据"],...]}，每个外部议题恰好一项。`;

export function buildAssessPrompt(facts: BlindspotFacts): string {
  const lines = (facts.strategicLines ?? []).map(
    (s) => `- [${s.kind === 'main' ? '主线' : '支线'}] ${s.name}`,
  );
  const topics = facts.kbTopics.map((t, i) => {
    const sample = t.evidence.slice(0, 2).map((e) => e.title.slice(0, 32)).join(' / ');
    return `T${i + 1} [${t.kind}] ${t.topic}（${t.docCount}份资料${t.factCount ? `/${t.factCount}条事实` : ''}，最新${t.latestDate || '未知'}）样本：${sample}`;
  });
  const meetings = facts.meetings
    .slice(0, 60)
    .map((m) => `- ${m.date} ${m.title}${m.scopes.length ? `（${m.scopes.join('、')}）` : ''}`);
  const l5 = facts.l5Topics
    .slice(0, 35)
    .map((s) => `- (${s.mentionCount}次) ${s.topic.slice(0, 50)}`);
  const lineBlock = lines.length > 0
    ? `当前激活的战略主线/支线（${lines.length} 条）：\n${lines.join('\n')}\n\n`
    : '';
  return `${lineBlock}外部知识库议题（序号用数字，如 T3 → 3）：\n${topics.join('\n')}\n\n近 ${facts.windowWeeks} 周会议（抽样最新 ${meetings.length}/${facts.meetings.length} 场）：\n${meetings.join('\n')}\n\n近 ${facts.windowWeeks} 周 L5 会议议题（${l5.length} 条）：\n${l5.join('\n')}`;
}

const QUESTIONS_SYSTEM = `你是一位不讨好人的外部战略观察员。下面是用知识库与会议记录做差集算出的「外部盲区」。
任务：写一句话结论（headline，≤45 字，直指最刺眼的外部盲区），再提恰好 3 个尖锐问题，逼 CEO 正视自己没在看的外部变化、竞品教训或监管信号。
【硬约束】
1. 只能使用给出 JSON 里的精确数字（totals.totalBlindspots、totals.uniqueExternalDocs、totals.meetingsAnalyzed、topBlindspots 的 kbDocs/meetingHits），严禁夸大或编造盲区总数（例如 totalBlindspots 为 2 时绝不能写成"12+个议题零讨论"）。
2. 每个问题必须引用 topBlindspots 中的真实议题名或量化数字；只提问，不给建议；中文。
只输出 JSON：{"headline":"...","questions":[{"q":"...","finding":"zero_meeting_blindspot|entity_benchmark_ignored|underdiscussed_depth_gap|kb_freshness_gap"}]}`;

export interface BlindspotResult extends BlindspotRadar {
  headline: string | null;
  questions: Array<{ q: string; finding: string }>;
  degraded: boolean;
  generatedAt: string;
  memberHash: string;
}

function parseQuestions(text: string): { headline: string | null; questions: Array<{ q: string; finding: string }> } | null {
  const i = text.indexOf('{');
  const j = text.lastIndexOf('}');
  if (i < 0 || j <= i) return null;
  try {
    const o = JSON.parse(text.slice(i, j + 1));
    const qs = (Array.isArray(o?.questions) ? o.questions : [])
      .filter((x: any) => typeof x?.q === 'string' && x.q.trim())
      .slice(0, 3)
      .map((x: any) => ({ q: String(x.q).trim(), finding: String(x.finding ?? '') }));
    return { headline: typeof o?.headline === 'string' ? o.headline.trim() : null, questions: qs };
  } catch {
    return null;
  }
}

export async function runBlindspotRadar(
  deps: Pick<CeoEngineDeps, 'db' | 'llm'>,
  args: { workspaceId: string; runId?: string | null; force?: boolean; weeks?: number; now?: Date },
): Promise<{ ok: boolean; result: any; error?: string }> {
  const facts = await collectBlindspotFacts(deps.db, args.workspaceId, { weeks: args.weeks, now: args.now });
  if (facts.kbTopics.length === 0) return { ok: true, result: { skipped: true, reason: 'missing_inputs', message: '知识库没有非会议外部资料，无法扫描盲区' } };
  if (facts.meetings.length === 0) return { ok: true, result: { skipped: true, reason: 'missing_inputs', message: '窗口内没有会议，无法做差集' } };

  const memberHash = blindspotMemberHash(facts);
  if (!args.force) {
    const prev = await deps.db.query(
      `SELECT member_hash FROM ceo_blindspot_radars WHERE workspace_id = $1::uuid ORDER BY generated_at DESC LIMIT 1`,
      [args.workspaceId],
    );
    if (prev.rows[0]?.member_hash === memberHash) {
      return { ok: true, result: { skipped: true, reason: 'member_hash_unchanged', memberHash } };
    }
  }
  if (!deps.llm?.isAvailable()) return { ok: false, result: null, error: '[blindspot] LLM 未配置' };

  const assess = await deps.llm.invoke({
    system: ASSESS_SYSTEM,
    prompt: buildAssessPrompt(facts),
    responseFormat: 'json',
    maxTokens: 3200,
    temperature: 0.1,
    taskTag: 'situation-blindspot:assess',
  });
  const assessments = parseTopicAssessments(assess.text, facts);
  if (assessments.size < Math.ceil(facts.kbTopics.length * 0.5)) {
    return { ok: false, result: null, error: `[blindspot] 语义比对不完整：${assessments.size}/${facts.kbTopics.length}` };
  }
  const radar = buildBlindspotRadar(facts, assessments);

  let headline: string | null = null;
  let questions: Array<{ q: string; finding: string }> = [];
  let degraded = false;
  if (radar.findings.length > 0 && radar.blindspots.length > 0) {
    const qPayload = JSON.stringify({
      totals: radar.totals,
      findings: radar.findings.map((f) => ({ kind: f.kind, text: f.text })),
      topBlindspots: radar.blindspots.slice(0, 8).map((b) => ({
        topic: b.topic,
        status: b.status,
        relevance: b.relevance,
        kbDocs: b.kbDocs,
        kbFacts: b.kbFacts,
        meetingHits: b.meetingHits,
        reason: b.reason,
        sampleTitle: b.evidence[0]?.title ?? null,
      })),
    });
    try {
      const q = await deps.llm.invoke({
        system: QUESTIONS_SYSTEM,
        prompt: qPayload,
        responseFormat: 'json',
        maxTokens: 1200,
        temperature: 0.4,
        taskTag: 'situation-blindspot:questions',
      });
      let parsed = parseQuestions(q.text);
      let violations = validateBlindspotOutput(parsed, radar);
      if (violations.length > 0) {
        // 校验不通过时带具体错误重试一次，防止数字夸大或失真
        const retry = await deps.llm.invoke({
          system: QUESTIONS_SYSTEM,
          prompt: `${qPayload}\n\n【上一次输出未通过一致性校验，请严格修正以下问题后重新输出 JSON】\n- ${violations.join('\n- ')}`,
          responseFormat: 'json',
          maxTokens: 1200,
          temperature: 0.2,
          taskTag: 'situation-blindspot:questions-retry',
        });
        const retryParsed = parseQuestions(retry.text);
        const retryViolations = validateBlindspotOutput(retryParsed, radar);
        if (retryViolations.length === 0 && retryParsed) {
          parsed = retryParsed;
          violations = [];
        } else if (retryParsed && retryParsed.questions.length > 0) {
          parsed = retryParsed;
          violations = retryViolations;
        }
      }
      if (parsed && parsed.questions.length > 0) {
        headline = violations.length === 0 ? parsed.headline : buildDeterministicHeadline(radar);
        questions = parsed.questions;
      } else {
        headline = buildDeterministicHeadline(radar);
        degraded = true;
      }
    } catch {
      headline = buildDeterministicHeadline(radar);
      degraded = true; // 问题生成失败不影响确定性盲区与证据：降级展示
    }
  }

  const result: BlindspotResult = {
    ...radar,
    headline,
    questions,
    degraded,
    generatedAt: new Date().toISOString(),
    memberHash,
  };
  await deps.db.query(
    `INSERT INTO ceo_blindspot_radars (workspace_id, window_weeks, member_hash, run_id, payload)
     VALUES ($1::uuid, $2, $3, $4::uuid, $5::jsonb)`,
    [args.workspaceId, facts.windowWeeks, memberHash, args.runId ?? null, JSON.stringify(result)],
  );
  return {
    ok: true,
    result: {
      blindspots: radar.blindspots.length,
      highRelevance: radar.totals.highRelevanceBlindspots,
      findings: radar.findings.length,
      questions: questions.length,
      degraded,
    },
  };
}

export async function getLatestBlindspotRadar(db: Db, workspaceId: string | null): Promise<BlindspotResult | null> {
  // workspaceId 为 null = 管理员 API key（与其他房间接口一致：不按工作区过滤，取最新一份）
  const r = await db.query(
    `SELECT payload FROM ceo_blindspot_radars WHERE ($1::uuid IS NULL OR workspace_id = $1::uuid) ORDER BY generated_at DESC LIMIT 1`,
    [workspaceId],
  );
  return (r.rows[0]?.payload as BlindspotResult) ?? null;
}
