import { visibleFields } from './visibility.js';
import { withWorkspaceTx } from '../../../kernel/workspace/index.js';
import { planTags } from './autoScope.js';
import { ScopeService } from './scopeService.js';
import { scopePolicy, type SuggestTriggerDeps } from './suggestTriggers.js';
import type { MeetingClue } from './subjectGrowth.js';

type Catalog = Parameters<typeof planTags>[2][number] & { createdAt?: string };
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// The same single-document decision runs before enqueue and in historical replay.
// Never seed this call with later extraction output, subjects, labels or agenda items.
export function intakeTags(m: MeetingClue, catalog: Catalog[], blocked: { name: string; role: string }[]) {
  const at = m.ingestedAt;
  if (!at) return [];
  const prior = catalog.filter((s) => s.createdAt && s.createdAt < at);
  const raw = { ...m, names: [] };
  const source = norm(m.title + '\n' + visibleFields(m.text));
  return planTags([raw], [], prior).flatMap((t) => {
    if (
      !t.id ||
      !source.includes(norm(t.name)) ||
      blocked.some((s) => s.role === t.kind && norm(s.name) === norm(t.name))
    )
      return [];
    return [{ meeting: m.id, scope: t.id, kind: t.kind }];
  });
}

export async function classifyIntake(
  ws: string,
  ids: string[],
  tx: NonNullable<SuggestTriggerDeps['tx']> = withWorkspaceTx,
) {
  const batch = [...new Set(ids.filter((id) => uuid.test(id)))];
  if (!ws || !batch.length) return;
  await tx(ws, async (db) => {
    const p = await scopePolicy(db, ws);
    // Pilot membership is pre-existing and manual. Never extend that boundary at intake.
    if (p?.automatic !== true || p.intake !== true || p.paused === true || !p.ready || p.limited) return;
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['scope-automation:' + ws]);
    const raw = await db.query(
      `SELECT v.id,coalesce(a.metadata->>'originalTitle',CASE WHEN a.metadata->>'titleSource' IS DISTINCT FROM 'summary' THEN a.title END,'') AS title,coalesce(left(a.content,16384),'') AS text,
   to_char(a.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "ingestedAt"
   FROM v_mn_meeting v JOIN assets a ON a.workspace_id=$1 AND a.id=v.id
   WHERE v.workspace_id=$1 AND v.id=ANY($2::text[]) AND a.is_deleted IS NOT TRUE
   AND a.is_hidden IS NOT TRUE AND a.confidentiality IN ('public','internal')
   AND a.metadata->>'archived' IS DISTINCT FROM 'true' ORDER BY a.id FOR SHARE OF a`,
      [ws, batch],
    );
    if (!raw.rows.length) return;
    const catalog = await db.query(
      `SELECT id,kind,status,name,description,metadata->>'origin'='adr008-delivery' AS "deliveryOrigin",
   to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt"
   FROM mn_scopes WHERE workspace_id=$1 AND kind IN ('project','client')`,
      [ws],
    );
    const blocked = await db.query(
      `SELECT name,role FROM kernel_registry_entries WHERE workspace_id=$1
   AND kind='scope' AND state IN ('rejected','merged')`,
      [ws],
    );
    const desired = raw.rows.flatMap((m) => intakeTags({ ...m, date: null }, catalog.rows, blocked.rows));
    if (desired.length) await ScopeService.applyClassification(db, ws, desired, null, batch);
  });
}

// A failed run never contributes generated evidence. Reuse the raw intake
// path only for a still-unclassified meeting in the persisted run's workspace.
export function registerFailedIntake(
  bus: { subscribe: (event: string, fn: (payload: { runId?: string }) => Promise<void>) => unknown },
  db: import('./suggestRepository.js').SuggestDb,
  log: SuggestTriggerDeps['logError'],
  classify: typeof classifyIntake = classifyIntake,
) {
  bus.subscribe('mn.run.failed', async (payload) => {
    if (!payload?.runId || !uuid.test(payload.runId)) return;
    try {
      const { rows } = await db.query(
        `SELECT r.workspace_id::text AS ws,a.id AS meeting FROM mn_runs r
 JOIN assets a ON a.workspace_id=r.workspace_id AND a.id=r.scope_id::text
 WHERE r.id=$1 AND r.module='mn' AND r.scope_kind='meeting' AND r.state='failed'
 AND r.started_at>=a.created_at AND r.finished_at>=r.started_at
 AND a.is_hidden IS NOT TRUE AND a.is_deleted IS NOT TRUE AND a.confidentiality IN ('internal','public')
 AND a.metadata->>'archived' IS DISTINCT FROM 'true'
 AND NOT EXISTS(SELECT 1 FROM mn_scope_members m WHERE m.workspace_id=r.workspace_id AND m.meeting_id=r.scope_id)
 AND NOT EXISTS(SELECT 1 FROM mn_runs p WHERE p.workspace_id=r.workspace_id AND p.scope_id=r.scope_id
 AND p.module='mn' AND p.scope_kind='meeting' AND p.state='succeeded')`,
        [payload.runId],
      );
      if (rows.length === 1) await classify(rows[0].ws, [rows[0].meeting]);
    } catch {
      log(new Error('scope intake failed'), '分析失败后的原文分类未完成');
    }
  });
}
