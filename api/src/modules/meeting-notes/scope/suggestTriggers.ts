import { visibleAsset } from './visibility.js';
import { publish } from '../../../kernel/events/index.js';
import { pilotMeetings, reconcileTags } from './autoScope.js';
// ADR-006 阶段 2b：分组建议的两个触发点
//   · 单场会议分析完成（mn.run.completed，会议级运行）→ 只刷新这一场
//   · 每日故事线重整之后（jobs/registry.ts 的 storyline-reorg 任务）→ 逐个工作区全量刷新
import { withWorkspaceTx } from '../../../kernel/workspace/index.js';
import {
  SuggestionError,
  refreshScopeSuggestions,
  type LineLoader,
  type SuggestDb,
  type SuggestSource,
} from './suggestRepository.js';

type WorkspaceTx = <T>(ws: string, fn: (db: SuggestDb) => Promise<T>) => Promise<T>;

export interface SuggestTriggerDeps {
  tx?: WorkspaceTx;
  loadLines?: LineLoader;
  logError: (err: unknown, msg: string) => void;
  now?: () => number;
}

/** 缺省读全工作区（不限分组）的知识库投影；按需加载，避免会议模块启动时拉起知识库 */
export const knowledgeLines: LineLoader = async (db, ws) => {
  const { loadKnowledgeProjection } = await import('../../content-library/index.js');
  return loadKnowledgeProjection(db, ws, null);
};

export async function refreshWorkspaceSuggestions(
  ws: string,
  opts: { source: SuggestSource; meetingIds?: string[] },
  deps: Pick<SuggestTriggerDeps, 'tx' | 'loadLines'> = {},
) {
  const tx = deps.tx ?? withWorkspaceTx;
  // 分类和建议分开提交，第二个事务重新检查试点集合。
  if (opts.source !== 'manual')
    await tx(ws, async (db) => {
      const p = await scopePolicy(db, ws);
      if (p?.automatic !== true || p.backfill !== true || p.paused === true || !p.ready) return;
      if (p.limited && typeof p.pilot !== 'string') return;
      await reconcileTags(db, ws, p.limited ? p.pilot : undefined);
    });
  return tx(ws, async (db) => {
    const p = await scopePolicy(db, ws);
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['scope-automation:' + ws]);
    let meetingIds = opts.meetingIds && [...new Set(opts.meetingIds.map((id) => id.toLowerCase()))];
    if (opts.source === 'manual' && meetingIds) {
      const allowed = await db.query(
        `SELECT v.id FROM v_mn_meeting v JOIN assets a ON a.id=v.id AND a.workspace_id=$1
        WHERE v.workspace_id=$1 AND v.id=ANY($2::text[]) AND ${visibleAsset('a')} FOR SHARE OF a`,
        [ws, meetingIds],
      );
      if (allowed.rows.length !== meetingIds.length) throw new SuggestionError('NOT_FOUND', '会议不可用');
    }
    const empty = { meetings: 0, suggested: 0, written: 0, removed: 0, rows: [] };
    if (p?.paused === true) return empty;
    if (p?.limited) {
      const allowed = await pilotMeetings(db, ws, p.pilot);
      meetingIds = allowed.filter((id) => !meetingIds || meetingIds.includes(id));
      if (!meetingIds.length) return empty;
    }
    if (p?.suggestions === false) return empty;
    return refreshScopeSuggestions(db, ws, {
      source: opts.source,
      apply: true,
      meetingIds,
      loadLines: deps.loadLines ?? knowledgeLines,
    });
  });
}

export async function scopePolicy(db: SuggestDb, ws: string) {
  return (
    await db.query(
      `SELECT
    settings#>'{storylineAutomation,scopes}' AS automatic,
    settings#>'{storylineAutomation,intake}' AS intake,
    settings#>'{storylineAutomation,backfill}' AS backfill,
    settings#>'{storylineAutomation,suggestions}' AS suggestions,
    settings#>'{storylineAutomation,paused}' AS paused,
    settings#>'{storylineAutomation,pilotScopeId}' AS pilot,
    COALESCE((settings->'storylineAutomation') ? 'pilotScopeId',false) AS limited,
    to_regclass('mn_scope_tag_events') IS NOT NULL AS ready,
    to_regclass('kernel_outbox') IS NOT NULL AS outbox
    FROM workspaces WHERE id=$1 FOR SHARE`,
      [ws],
    )
  )?.rows[0];
}

const feedbackEvent = 'mn.scope.feedback';

async function canRecheck(db: SuggestDb, ws: string) {
  const p = await scopePolicy(db, ws);
  return (
    p?.automatic === true &&
    p.backfill === true &&
    p.paused !== true &&
    p.limited === false &&
    p.ready === true &&
    p.outbox === true
  );
}

// Publish once per successful decision transaction. No meeting contents,
// identities or predicted scopes are needed to invalidate derived assignments.
export async function enqueueScopeFeedback(db: SuggestDb, ws: string) {
  if (await canRecheck(db, ws))
    await publish(db, { workspaceId: ws, type: feedbackEvent, payload: { version: 1 } });
}

export function registerScopeFeedback(
  bus: { subscribe: (event: string, fn: (payload: any) => Promise<void>) => unknown },
  tx: WorkspaceTx = withWorkspaceTx,
) {
  bus.subscribe(feedbackEvent, async (payload) => {
    const ws = payload?.workspaceId;
    if (
      payload?.version !== 1 ||
      typeof ws !== 'string' ||
      !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(ws)
    )
      return;
    // A stale notification never replays a choice. Re-read current facts and
    // locks under the standard classifier. Failures propagate to outbox retry.
    await tx(ws, async (db) => {
      if (await canRecheck(db, ws)) await reconcileTags(db, ws);
    });
  });
}

export async function runScopeSuggestAll(
  query: (sql: string, params?: unknown[]) => Promise<{ rows: { id: string }[] }>,
  deps: SuggestTriggerDeps & {
    refreshCandidates?: (ws: string) => Promise<{ error?: string }>;
  },
) {
  const { rows } = await query(
    'SELECT DISTINCT workspace_id::text AS id FROM v_mn_meeting WHERE workspace_id IS NOT NULL ORDER BY 1',
  );
  const total = { workspaces: rows.length, failed: 0, suggested: 0, written: 0 };
  for (const { id } of rows) {
    // Extraction commits incrementally, outside the classification transaction.
    // Even an interrupted batch can supply evidence for this night's backfill.
    try {
      const result = await deps.refreshCandidates?.(id);
      if (result?.error !== undefined)
        deps.logError(new Error('Incomplete extraction'), '[scope-suggest] 新分组候选抽取中断 ' + id);
    } catch {
      deps.logError(new Error('Candidate refresh failed'), '[scope-suggest] 新分组候选刷新失败 ' + id);
    }
    try {
      const r = await refreshWorkspaceSuggestions(id, { source: 'nightly' }, deps);
      total.suggested += r.suggested;
      total.written += r.written;
    } catch (err) {
      total.failed += 1;
      deps.logError(err, `[scope-suggest] 工作区 ${id} 建议刷新失败`);
    }
  }
  return total;
}

interface RunLike {
  scope: { kind: string; id?: string | null };
}

/** 同一场会议分析期间往往连续完成多个运行，一分钟内只算一次 */
const DEDUPE_MS = 60_000;

export function registerScopeSuggestOnRunCompleted(
  bus: { subscribe: (event: string, fn: (payload: any) => Promise<void>) => unknown },
  db: SuggestDb,
  getRun: (runId: string) => Promise<RunLike | null | undefined>,
  deps: SuggestTriggerDeps,
) {
  const now = deps.now ?? Date.now;
  const recent = new Map<string, number>();
  bus.subscribe('mn.run.completed', async (payload: { runId?: string } | undefined) => {
    let meetingId = '';
    try {
      const run = payload?.runId ? await getRun(payload.runId) : null;
      if (!run || run.scope.kind !== 'meeting' || !run.scope.id) return;
      meetingId = run.scope.id;
      const t = now();
      if (t - (recent.get(meetingId) ?? -Infinity) < DEDUPE_MS) return;
      const r = await db.query(
        `SELECT v.workspace_id::text AS ws,
                (SELECT settings#>'{storylineAutomation,scopes}'='true'::jsonb FROM workspaces WHERE id=v.workspace_id) AS automatic,
                (SELECT count(DISTINCT s.kind)::int FROM mn_scope_members m JOIN mn_scopes s ON s.id = m.scope_id
                  WHERE m.meeting_id::text = v.id AND s.kind IN ('project','client')) AS bound_kinds
           FROM v_mn_meeting v WHERE v.id = $1`,
        [meetingId],
      );
      const row = r.rows[0];
      if (!row?.ws || (row.bound_kinds >= 2 && row.automatic !== true)) return;
      for (const [id, at] of recent) if (t - at >= DEDUPE_MS) recent.delete(id);
      recent.set(meetingId, t);
      await refreshWorkspaceSuggestions(row.ws, { source: 'meeting', meetingIds: [meetingId] }, deps);
    } catch (err) {
      deps.logError(err, `[scope-suggest] 会议 ${meetingId.slice(0, 8)} 建议生成失败`);
    }
  });
}
