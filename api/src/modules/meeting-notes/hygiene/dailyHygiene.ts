import { runRosterInventory, type InventoryCounts } from './rosterInventory.js';
import { requestReview } from '../../../kernel/operations/dispatch.js';
import { attendanceWorkerEnabled } from '../../../config/attendance.js';
// hygiene/dailyHygiene.ts — 会议每日整理：新会议进来后自动整理，结果写 mn_hygiene_daily
//
//   1. 同场会议识别（确定性、无 LLM）：重复导入 / 逐字稿 + 纪要 / 同一录音再转写 → mn_meeting_same_as
//   2. 按工作区设置盘点实名花名册，再派发出席名单校对
//   3. 通用会议名起标题（💰 每 15 场 1 次 LLM；只处理有分析摘要、还没起过名的）
//   4. 议题线重算 + 语义合并（💰 每个范围的问题集合变了才调 1 次 LLM，否则命中缓存）
//
// 每步独立 try/catch：一步失败不影响后面；工作区之间也互不影响。
// 默认每天 04:00（悉尼，排在 04:15 pipelineQC 之前）；MN_HYGIENE_DAILY=0 关闭，MN_HYGIENE_CRON 改时间。
import { repairAttendance } from '../runs/staged/attendanceWorker.js';
import { refreshSameMeetings } from '../dedupe/sameMeetingRepository.js';
import { applySummaryTitles, type TitleLlm } from '../titles/applySummaryTitles.js';
import { computeTopicLineage } from '../axes/knowledge/topicLineageComputer.js';
import type { MeetingNotesDeps } from '../types.js';

export const DEFAULT_HYGIENE_CRON = '0 4 * * *';

export function hygieneDailyEnabled(): boolean {
  return process.env.MN_HYGIENE_DAILY !== '0';
}

export interface HygieneWorkspaceResult {
  workspaceId: string;
  status: 'ok' | 'partial' | 'error';
  roster?: InventoryCounts;
  reviewQueued?: boolean;
  attendance?: Awaited<ReturnType<typeof repairAttendance>>;
  sameMeeting?: { meetings: number; mapped: number; written: number; removed: number };
  titles?: { generic: number; candidates: number; renamed: number; rejected: number };
  storylines?: { scopes: number; lines: number; semanticGroups: number; crossMeetingLines: number };
  llmCalls: number;
  errors: string[];
  ms: number;
}

export interface HygieneDeps {
  db: MeetingNotesDeps['db'];
  llm?: TitleLlm & { complete?: (p: string, o?: any) => Promise<string> };
  /** 测试 / 手动：只跑这些工作区 */
  workspaceIds?: string[];
  /** 'YYYY-MM-DD'；缺省取悉尼当天 */
  day?: string;
  log?: (msg: string) => void;
}

function sydneyToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

export async function runMeetingHygieneForWorkspace(deps: HygieneDeps, workspaceId: string): Promise<HygieneWorkspaceResult> {
  const t0 = Date.now();
  const out: HygieneWorkspaceResult = { workspaceId, status: 'ok', llmCalls: 0, errors: [], ms: 0 };
  const db = deps.db;

  try {
    const r = await refreshSameMeetings(db, workspaceId, { execute: true });
    out.sameMeeting = { meetings: r.meetings, mapped: r.detected.length, written: r.written, removed: r.removed };
  } catch (e) { out.errors.push(`same-meeting: ${(e as Error).message}`); }

  // Refresh duplicate mappings first. The attendance worker may be dispatched asynchronously.
  if (out.sameMeeting) {
    try {
      out.roster = await runRosterInventory(db, workspaceId);
    } catch (error) {
      const code = (error as { code?: string })?.code;
      out.errors.push('roster: ' + (code && /^[A-Z0-9]{5}$/.test(code) ? code : 'inventory failed'));
    }
  }

  if (attendanceWorkerEnabled()) {
    try {
      out.reviewQueued = db.withWorkspace
        ? await db.withWorkspace(workspaceId, scoped => requestReview(scoped, workspaceId))
        : await requestReview(db, workspaceId);
      if (!out.reviewQueued) out.attendance = await repairAttendance(db, workspaceId, true);
    }
    catch (e) { out.errors.push(`attendance: ${(e as Error).message}`); }
  }

  try {
    const r = await applySummaryTitles(db, workspaceId, { llm: deps.llm, execute: true });
    out.llmCalls += r.llmCalls;
    out.titles = { generic: r.generic, candidates: r.candidates, renamed: r.written, rejected: r.rejected.length };
  } catch (e) { out.errors.push(`titles: ${(e as Error).message}`); }

  try {
    const scopes = await db.query(
      `SELECT s.id::text AS id, s.kind FROM mn_scopes s
        WHERE s.workspace_id = $1::uuid
          AND EXISTS (SELECT 1 FROM mn_scope_members m WHERE m.scope_id = s.id)
        ORDER BY s.kind, s.id`, [workspaceId]);
    const st = { scopes: 0, lines: 0, semanticGroups: 0, crossMeetingLines: 0 };
    for (const s of scopes.rows) {
      try {
        const r = await computeTopicLineage({ db } as any, { scopeId: s.id, scopeKind: s.kind } as any,
          deps.llm ? { semanticLlm: deps.llm as any } : {});
        st.scopes++;
        st.lines += r.created ?? 0;
        st.semanticGroups += r.semanticGroups ?? 0;
        out.llmCalls += r.semanticLlmCalls ?? 0;
      } catch (e) { out.errors.push(`storylines ${s.id.slice(0, 8)}: ${(e as Error).message}`); }
    }
    const cross = await db.query(
      `SELECT count(*)::int AS n FROM v_content_storyline_lineage WHERE workspace_id = $1::uuid AND mention_count >= 2`, [workspaceId]);
    st.crossMeetingLines = cross.rows[0]?.n ?? 0;
    out.storylines = st;
  } catch (e) { out.errors.push(`storylines: ${(e as Error).message}`); }

  const steps = [out.sameMeeting, out.titles, out.storylines].filter(Boolean).length;
  out.status = out.errors.length === 0 ? 'ok' : steps === 0 ? 'error' : 'partial';
  out.ms = Date.now() - t0;
  return out;
}

/** 所有有会议的工作区逐个整理，并把结果写进 mn_hygiene_daily（同一天重跑覆盖） */
export async function runMeetingHygiene(deps: HygieneDeps): Promise<HygieneWorkspaceResult[]> {
  const log = deps.log ?? console.log;
  const day = deps.day ?? sydneyToday();
  const wsIds = deps.workspaceIds ?? (await deps.db.query(
    `SELECT DISTINCT a.workspace_id::text AS id FROM v_mn_meeting v JOIN assets a ON a.id::text = v.id::text
      WHERE a.workspace_id IS NOT NULL ORDER BY 1`)).rows.map((r: any) => r.id);
  const results: HygieneWorkspaceResult[] = [];
  for (const ws of wsIds) {
    const r = await runMeetingHygieneForWorkspace(deps, ws);
    results.push(r);
    try {
      await deps.db.query(
        `INSERT INTO mn_hygiene_daily (workspace_id, day, status, result, llm_calls, computed_at)
         VALUES ($1::uuid, $2::date, $3, $4::jsonb, $5, NOW())
         ON CONFLICT (workspace_id, day) DO UPDATE SET
           status = EXCLUDED.status, result = EXCLUDED.result, llm_calls = EXCLUDED.llm_calls, computed_at = NOW()`,
        [ws, day, r.status, JSON.stringify(r), r.llmCalls]);
    } catch (e) {
      log(`🧹 会议整理记录写入失败 ${ws.slice(0, 8)}: ${(e as Error).message}`);
    }
    log(`🧹 会议整理 ${ws.slice(0, 8)}：${r.status}；同场映射 ${r.sameMeeting?.mapped ?? '-'}，新标题 ${r.titles?.renamed ?? '-'}，` +
      (r.roster ? `花名册新增 ${r.roster.created}，确认 ${r.roster.confirmed}，待核 ${r.roster.review}，` : '') +
      `跨会议议题线 ${r.storylines?.crossMeetingLines ?? '-'}，LLM ${r.llmCalls} 次，${Math.round(r.ms / 1000)}s` +
      (r.errors.length ? `；错误 ${r.errors.join(' | ')}` : ''));
  }
  return results;
}
