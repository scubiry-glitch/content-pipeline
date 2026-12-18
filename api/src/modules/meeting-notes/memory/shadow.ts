import { competingTasks } from './compare.js';
import { businessMemoryShadowEnabled } from '../../../config/stagedFlags.js';
import type { DatabaseAdapter } from '../types.js';
import { meetingMemory } from './read.js';

export async function shadowSummary(db: DatabaseAdapter, ws: string, id: string, stageIds: string[]) {
  const load = (tx: DatabaseAdapter) => meetingMemory(tx, ws, id);
  const view = await (db.withWorkspace ? db.withWorkspace(ws, load) : load(db));
  if (!view) return;
  const stage = new Set(stageIds);
  const items = view.items.filter((x) => !x.closed);
  const overlap = items.filter((x) => stage.has(x.id)).length;
  return {
    comparisonSize: competingTasks(items)?.ids.length ?? 0,
    reportCount: items.filter((x) => x.history.length).length,
    backgroundCount: items.filter((x) => x.context?.length).length,
    candidates: items.length,
    overlap,
    additional: items.length - overlap,
    active: items.filter((x) => x.baseline.some((y) => y.status === 'active')).length,
    ambiguous: items.filter((x) => x.ambiguous).length,
    more: view.more,
  };
}

export async function shadowNote(
  db: DatabaseAdapter,
  workspace: string,
  meeting: string,
  stageIds: string[],
) {
  if (!businessMemoryShadowEnabled() || !workspace) return '';
  try {
    const result = await shadowSummary(db, workspace, meeting, stageIds);
    if (result)
      return (
        '，跨会记忆对照（只读）与原候选重合 ' +
        result.overlap +
        '，另召回 ' +
        result.additional +
        '，其中共 ' +
        result.ambiguous +
        ' 条需消歧' +
        (result.reportCount || result.backgroundCount
          ? '，含直接汇报 ' + result.reportCount + ' 项、关联背景 ' + result.backgroundCount + ' 项'
          : '') +
        (result.comparisonSize ? '，可在跨会跟进中对照 ' + result.comparisonSize + ' 项' : '') +
        (result.more ? '（仅部分）' : '')
      );
  } catch {
    /* No source text, database details or IDs in progress messages. */
  }
  return '，跨会记忆对照不可用';
}
