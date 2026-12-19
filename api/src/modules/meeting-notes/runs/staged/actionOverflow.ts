import { createHash } from 'node:crypto';
import { matchesAction, snapshotActions, type ActionRun } from './actionVersion.js';

export const summaryActionLimit = 12;
type Identity = Parameters<typeof snapshotActions>[0];
type Commitments = Parameters<typeof snapshotActions>[1]['commitments'];

function projection(ctx: Identity, items: unknown) {
  if (!Array.isArray(items) || items.length !== summaryActionLimit) return;
  const visible = [];
  for (const item of items) {
    if (typeof item?.what !== 'string' || typeof item.who !== 'string' || typeof item.id !== 'string') return;
    visible.push([item.id, item.who, item.what, item.due ?? null]);
  }
  return createHash('sha256')
    .update(JSON.stringify(['action-list:v1', ctx.workspace, ctx.meeting, ctx.runId, visible]))
    .digest('hex');
}

// A removed published item must never be mistaken for one omitted by the display limit.
// Keep only original commitment versions and the digest of the published projection.
export function captureOverflow(
  ctx: Identity,
  commitments: Commitments,
  ids: Parameters<typeof snapshotActions>[2],
  items: unknown,
) {
  if (commitments.length <= summaryActionLimit) return;
  const published = projection(ctx, items);
  if (!published) return;
  const extra = commitments.slice(summaryActionLimit).filter((c) => c.owner?.name && !c.owner.personId);
  const versions = snapshotActions(ctx, { decisions: [], commitments: extra }, ids);
  if (versions.length) return { published, versions };
}

export function matchesOverflow(
  run: ActionRun & { overflow?: unknown },
  action: Parameters<typeof matchesAction>[1],
  items: unknown,
) {
  const saved = run.overflow;
  if (
    !saved ||
    typeof saved !== 'object' ||
    !('published' in saved) ||
    !('versions' in saved) ||
    typeof saved.published !== 'string' ||
    saved.published !== projection(run, items) ||
    !Array.isArray(items) ||
    items.some((item) => item.what === action.statement?.trim()) ||
    action.actor ||
    !action.rawName ||
    !action.key.startsWith('mn.commitment:')
  )
    return false;
  return matchesAction(run, action) && matchesAction({ ...run, actionVersions: saved.versions }, action);
}
