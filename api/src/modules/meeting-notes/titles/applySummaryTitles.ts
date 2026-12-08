// titles/applySummaryTitles.ts — 给一个工作区里“通用会议名”的会议起主题标题（脚本与每日整理共用）
// 💰 每 15 场 1 次 LLM；没有分析摘要的会议跳过（等有摘要后下次再起）。
// 原标题备份到 metadata.originalTitle，metadata.titleSource='summary'（可回滚，见 scripts/meetings/title-from-summary.ts）。
import {
  TITLE_SYSTEM_PROMPT, buildTitlePrompt, composeTitle, isGenericExportTitle, needsTopicTitle, parseTopicTitles, pickTitleDate, summaryDigest, titleProtected, titleVariant,
} from './summaryTitle.js';

export interface TitleDb {
  query: (sql: string, params?: any[]) => Promise<{ rows: any[]; rowCount?: number | null }>;
}
export interface TitleLlm {
  completeWithSystem(system: string, user: string, options?: any): Promise<string>;
}

export interface TitleCandidate { id: string; title: string; next?: string }
export interface ApplySummaryTitlesResult {
  meetings: number;
  generic: number;
  candidates: number;
  llmCalls: number;
  renamed: TitleCandidate[];
  rejected: TitleCandidate[];
  written: number;
}

const BATCH = 15;

export async function applySummaryTitles(
  db: TitleDb,
  workspaceId: string,
  opts: { llm?: TitleLlm; execute?: boolean; limit?: number } = {},
): Promise<ApplySummaryTitlesResult> {
  const ws = String(workspaceId ?? '').trim();
  if (!ws) throw new Error('applySummaryTitles: workspaceId is required');
  const r = await db.query(
    `SELECT a.id::text AS id, a.title, v.meeting_date, a.metadata->>'filename' AS filename, a.metadata->>'occurred_at' AS occurred_at,
            a.metadata->'analysis'->'summary' AS summary,
            jsonb_build_object('titleSource',a.metadata->'titleSource','titleLocked',a.metadata->'titleLocked','manualTitle',a.metadata->'manualTitle') AS title_meta
       FROM v_mn_meeting v JOIN assets a ON a.id::text = v.id::text
      WHERE a.workspace_id = $1::uuid AND (a.metadata->>'titleSource') IS DISTINCT FROM 'summary'
      ORDER BY v.meeting_date NULLS LAST, a.id`, [ws]);
  const generic = r.rows.filter((x: any) => !titleProtected(x.title_meta) && isGenericExportTitle(String(x.title ?? '')));
  const all = generic.map((x: any) => ({ ...x, digest: summaryDigest(x.summary) })).filter((x: any) => x.digest);
  const list = opts.limit && opts.limit > 0 ? all.slice(0, opts.limit) : all;
  const out: ApplySummaryTitlesResult = {
    meetings: r.rows.length, generic: generic.length, candidates: all.length, llmCalls: 0, renamed: [], rejected: [], written: 0,
  };
  if (!opts.llm) return out;

  for (let i = 0; i < list.length; i += BATCH) {
    const batch = list.slice(i, i + BATCH);
    // 提示词里用 1..N 的短编号：长 UUID 在批量输出里偶尔被模型改写，导致整批对不上
    const keys = batch.map((_: any, k: number) => String(k + 1));
    const raw = await opts.llm.completeWithSystem(
      TITLE_SYSTEM_PROMPT,
      buildTitlePrompt(batch.map((b: any, k: number) => ({ id: keys[k], digest: b.digest }))),
      { temperature: 0, maxTokens: 2000, responseFormat: 'json' },
    );
    out.llmCalls++;
    const titles = parseTopicTitles(raw, keys);
    for (const [k, b] of batch.entries()) {
      const topic = titles[keys[k]];
      if (!topic || needsTopicTitle(topic)) { out.rejected.push({ id: b.id, title: String(b.title ?? '') }); continue; }
      const next = composeTitle(pickTitleDate({ title: b.title, filename: b.filename, occurredAt: b.occurred_at, meetingDate: b.meeting_date }), topic) + titleVariant(b.title);
      out.renamed.push({ id: b.id, title: String(b.title ?? ''), next });
      if (!opts.execute) continue;
      const u = await db.query(
        `UPDATE assets SET title = $3,
                metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
                  'originalTitle', COALESCE(metadata->>'originalTitle', title),
                  'titleSource', 'summary', 'titleTopic', $4::text)
          WHERE id::text = $1 AND workspace_id = $2::uuid AND title = $5
            AND lower(coalesce(metadata->>'titleSource','')) <> ALL(ARRAY['summary','user','human','manual','edited','人工'])
            AND coalesce(metadata->>'titleLocked','false') <> 'true' AND coalesce(metadata->>'manualTitle','false') <> 'true'`,
        [b.id, ws, next, topic, b.title]);
      out.written += u.rowCount ?? 0;
    }
  }
  return out;
}
