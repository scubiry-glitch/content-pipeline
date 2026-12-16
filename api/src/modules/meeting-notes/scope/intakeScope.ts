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
  const source = norm(m.title + '\n' + m.text.replace(/<!--[\s\S]*?-->/g, ''));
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
    if (p?.automatic !== true || p.paused === true || !p.ready || p.limited) return;
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['scope-automation:' + ws]);
    const raw = await db.query(
      `SELECT v.id,coalesce(v.title,'') AS title,coalesce(left(a.content,16384),'') AS text,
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
