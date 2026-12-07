import { z } from 'zod';
import type { DatabaseAdapter } from '../types.js';
import type { AgendaItem, PlanningBundle } from './types.js';
import { planningPeriod } from './calendar.js';
import { fingerprint } from './signals.js';

const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
});
export const agendaCommand = z.object({
  state: z.enum(['planned', 'delegated', 'done']),
  owner: z.string().trim().min(1).max(160).optional(),
  reviewOn: dateString.optional(),
  nextStep: z.string().trim().max(500).optional(),
  title: z.string().trim().min(1).max(300).optional(),
  basisVersion: z.string().max(100).optional(),
  revision: z.string().uuid().optional(),
  scopeId: z.string().uuid().nullish(),
}).strict();

export async function readAgenda(db: DatabaseAdapter, workspaceId: string | null, week: string) {
  if (!workspaceId) return [];
  const result = await db.query(
    `SELECT source_key AS "sourceKey", title, state, owner, review_on::text AS "reviewOn", next_step AS "nextStep",
            week_start::text AS "weekStart", scope_id AS "scopeId", basis_version AS "basisVersion", confidentiality, revision
       FROM (SELECT DISTINCT ON (source_key) * FROM ceo_planning_items
              WHERE workspace_id = $1 AND week_start <= $2::date ORDER BY source_key, week_start DESC) latest
      WHERE (week_start = $2::date OR state = 'delegated')
      ORDER BY review_on NULLS LAST, title, source_key`, [workspaceId, week]);
  return result.rows as AgendaItem[];
}

export async function readPriorCompletions(
  db: DatabaseAdapter, workspaceId: string | null, week: string, keys: string[],
): Promise<Record<string, string>> {
  if (!workspaceId || !keys.length) return {};
  const { rows } = await db.query(
    `SELECT source_key, basis_version FROM (
       SELECT DISTINCT ON (source_key) source_key, week_start, state, basis_version
         FROM ceo_planning_items
        WHERE workspace_id=$1 AND week_start <= $2::date AND source_key=ANY($3::text[])
        ORDER BY source_key, week_start DESC
     ) latest WHERE week_start < $2::date AND state='done'`, [workspaceId, week, keys]);
  return Object.fromEntries(rows.map(row => [row.source_key, row.basis_version]));
}

export class AgendaError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;

export async function saveAgendaItem(db: DatabaseAdapter, workspaceId: string, key: string,
  command: z.infer<typeof agendaCommand>, plan: PlanningBundle) {
  const { today, weekStart } = planningPeriod(plan.generatedAt);
  const delegated = command.state === 'delegated';
  if (delegated && (!command.owner || !command.reviewOn || command.reviewOn < today)) {
    throw new AgendaError(400, '请填写负责人，并选择今天或之后的回看日');
  }
  const saved = plan.agenda.find(item => item.sourceKey === key);
  const focus = plan.dailyFocus.find(item => item.sourceKey === key);
  const handoff = delegated ? command : command.state === 'done' ? saved : undefined;
  const owner = handoff?.owner ?? null;
  const reviewOn = handoff?.reviewOn ?? null;
  const nextStep = handoff?.nextStep || null;
  let title = saved?.title ?? focus?.dependencies[0]?.label ?? focus?.title;
  let scopeId = saved?.scopeId ?? command.scopeId ?? null;
  if (!title && command.state === 'planned') {
    const [kind, id] = key.split(':');
    if (uuid.test(id ?? '') && key === kind + ':' + id) {
      if (kind === 'manual') title = command.title;
      if (kind === 'spark') {
        const { rows } = await db.query(
          `SELECT headline, scope_id FROM ceo_war_room_sparks WHERE id=$1
            AND (workspace_id=$2 OR workspace_id IN (SELECT id FROM workspaces WHERE is_shared))`, [id, workspaceId]);
        title = rows[0]?.headline;
        scopeId = rows[0]?.scope_id ?? scopeId;
      }
    }
  }
  if (!title) throw new AgendaError(404, '该事项已不在当前工作区的规划中，请刷新');
  if (command.state === 'done' && !saved) throw new AgendaError(409, '请先将事项纳入本周');
  const basis = focus?.basisVersion ?? saved?.currentBasisVersion ?? saved?.basisVersion ?? fingerprint([key, title]);
  if (command.basisVersion && command.basisVersion !== basis) throw new AgendaError(409, '依据已变化，请刷新后重新选择');
  if (saved?.state === command.state && saved.owner === owner && saved.reviewOn === reviewOn &&
      (saved.nextStep ?? null) === nextStep && saved.basisVersion === basis) return;
  if (saved && command.revision !== saved.revision) throw new AgendaError(409, '安排已有更新，请刷新后再修改');

  if (scopeId) {
    const scope = await db.query('SELECT 1 FROM mn_scopes WHERE id=$1 AND (workspace_id=$2 OR workspace_id IN (SELECT id FROM workspaces WHERE is_shared))', [scopeId, workspaceId]);
    if (!scope.rows.length) throw new AgendaError(404, '项目不存在');
  }
  const result = await db.query(
    `INSERT INTO ceo_planning_items
       (workspace_id, week_start, source_key, title, state, owner, review_on, next_step, basis_version, confidentiality, scope_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
     ON CONFLICT (workspace_id, source_key, week_start) DO UPDATE SET state = EXCLUDED.state, owner = EXCLUDED.owner,
       review_on = EXCLUDED.review_on, next_step = EXCLUDED.next_step, basis_version = EXCLUDED.basis_version,
       confidentiality = EXCLUDED.confidentiality, revision = gen_random_uuid()
       WHERE ceo_planning_items.revision = $12::uuid
     RETURNING revision`,
    [workspaceId, weekStart, key, title, command.state, owner, reviewOn, nextStep, basis,
      saved?.confidentiality ?? focus?.confidentiality ?? 'internal', scopeId, saved?.revision ?? null]);
  if (!result.rows.length) throw new AgendaError(409, '安排已有更新，请刷新后再修改');
}
