import { buildViewMeta } from '../../../kernel/contracts/index.js';
import type { StorylineQueryClient } from './repository.js';
import { signalTypesEnabled, type SignalType } from './signals.js';

type Startup = {
  candidates: number;
  subjects: number;
  issues: number;
  rules: number;
  signals: readonly SignalType[];
  review: readonly { reason: string }[];
};

export function diagnoseStartup({ review, ...counts }: Startup) {
  const blockers: string[] = [];
  if (!counts.candidates) blockers.push('no-candidates');
  if (!counts.signals.length) blockers.push('signals-off');
  if (!counts.subjects) blockers.push('no-subjects');
  if (!counts.issues) blockers.push('no-issues');
  const pending: Record<string, number> = {};
  for (const { reason } of review) pending[reason] = (pending[reason] ?? 0) + 1;
  return { ...counts, blockers, pending };
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

const switches = ['growth', 'subjects', 'scopes'] as const;

// 工作区事务中调用。仅补缺失的设置，不改显式 false，不触发模型或登记业务词典。
export async function bootstrapStorylines(
  db: StorylineQueryClient,
  ws: string,
  apply: boolean,
  pilotScopeId?: string,
  mode: 'combined' | 'growth-only' = 'combined',
) {
  const row = (
    await db.query('SELECT settings FROM workspaces WHERE id=$1' + (apply ? ' FOR UPDATE' : ''), [ws])
  ).rows[0];
  if (!row) return;
  const current: unknown = row.settings ?? {};
  const invalid: string[] = [];
  if (!record(current)) invalid.push('settings');
  const settings = record(current) ? current : {};
  function section(key: string) {
    const value = settings[key];
    if (value === undefined) return {};
    if (record(value)) return { ...value };
    invalid.push(key);
    return {};
  }
  const quality = section('contentLibraryQuality');
  const automation = section('storylineAutomation');
  const changes: string[] = [];
  const independent = mode === 'growth-only';
  if (
    independent &&
    (pilotScopeId ||
      Object.hasOwn(automation, 'pilotScopeId') ||
      (automation.scopes === true && (automation.intake === true || automation.backfill === true)))
  ) {
    throw Object.assign(new Error('已有试点限制或自动分类正在运行，不能独立初始化'), { statusCode: 409 });
  }
  const selected = switches.filter((key) => !independent || key !== 'scopes');
  if (pilotScopeId) {
    if (automation.pilotScopeId !== undefined && automation.pilotScopeId !== pilotScopeId)
      throw Object.assign(new Error('不能覆盖已有试点项目'), { statusCode: 409 });
    const scope = await db.query(
      "SELECT id FROM mn_scopes WHERE workspace_id=$1 AND id=$2 AND kind='project' AND status='active'",
      [ws, pilotScopeId],
    );
    if (!scope.rows.length) return;
    if (automation.pilotScopeId === undefined) changes.push('pilotScopeId');
    automation.pilotScopeId = pilotScopeId;
  }
  if (quality.storylineSignals === undefined && !automation.pilotScopeId) {
    changes.push('storylineSignals');
    quality.storylineSignals = true;
    automation.initializedSignals = true;
  } else if (
    quality.storylineSignals !== undefined &&
    typeof quality.storylineSignals !== 'boolean' &&
    (!record(quality.storylineSignals) ||
      Object.values(quality.storylineSignals).some((value) => typeof value !== 'boolean'))
  )
    invalid.push('storylineSignals');
  for (const key of selected) {
    if (automation[key] === undefined) {
      changes.push(key);
      automation[key] = true;
    } else if (typeof automation[key] !== 'boolean') invalid.push(key);
  }
  const applied = apply && !invalid.length && changes.length > 0;
  if (applied) {
    const next = { ...settings, contentLibraryQuality: quality, storylineAutomation: automation };
    const write = await db.query('UPDATE workspaces SET settings=$2::jsonb WHERE id=$1', [
      ws,
      JSON.stringify(next),
    ]);
    if (write.rowCount !== 1) throw Error('工作区配置更新失败');
  }
  return {
    applied,
    invalid,
    changes: invalid.length ? [] : changes,
    proposed: invalid.length
      ? null
      : {
          ...(automation.pilotScopeId ? { pilotScopeId: automation.pilotScopeId } : {}),
          signalTypes: signalTypesEnabled(quality.storylineSignals ?? !!automation.pilotScopeId),
          ...Object.fromEntries(selected.map((k) => [k, automation[k]])),
        },
    meta: buildViewMeta([{}], { forceDegraded: invalid.length > 0 }),
  };
}

// 回退只停止新策略；已有标签、人工编辑和策略开关原样保留。
export async function pauseAutomation(db: StorylineQueryClient, ws: string, paused: boolean) {
  const row = (await db.query('SELECT settings FROM workspaces WHERE id=$1 FOR UPDATE', [ws])).rows[0];
  if (!row) return;
  const settings = row.settings ?? {};
  if (!record(settings) || ('storylineAutomation' in settings && !record(settings.storylineAutomation)))
    throw Object.assign(new Error('工作区故事线策略无效'), { statusCode: 409 });
  const policy = record(settings.storylineAutomation) ? settings.storylineAutomation : {};
  const next: Record<string, unknown> = { ...settings };
  // 恢复时区分原本缺省和显式空策略，暂停期间追加的其他设置也必须保留。
  const updated: Record<string, unknown> = { ...policy, paused };
  if (paused && !('storylineAutomation' in settings)) updated.resumeDefaults = true;
  if (!paused) delete updated.resumeDefaults;
  if (!paused && policy.resumeDefaults === true && Object.keys(updated).length === 1)
    delete next.storylineAutomation;
  else next.storylineAutomation = updated;
  if ((policy.paused === true) !== paused)
    await db.query('UPDATE workspaces SET settings=$2::jsonb WHERE id=$1', [ws, JSON.stringify(next)]);
  return { data: { paused }, meta: buildViewMeta([{}]) };
}
