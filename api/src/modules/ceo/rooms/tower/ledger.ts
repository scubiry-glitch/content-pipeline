/**
 * 承诺账本的唯一逾期口径（G-T1）。
 *
 * Tower 三个面板原本各自定义逾期：hero 用 `due_at < NOW()`、DelayShape 用视图的
 * `overdue_days > 0`（同为 0 宽限）、Kanban 前端用 `days_overdue > 7`。数字因此互相对不上，
 * 而且旧口径会用 `meeting_date` / `created_at` 兜底，把「没有截止日」也算进逾期。
 *
 * 这里的规则只有三条：
 *   1. 无截止日一律不算逾期；
 *   2. 到期后有宽限期，宽限内不算；
 *   3. 逾期天数是扣掉宽限后的净天数。
 */
export const DAY_MS = 86_400_000;

/** 承诺窗口：面板只统计近 N 天的承诺（与 `listCommitmentsByStatus` 的 windowDays 上限一致）。 */
export const COMMITMENT_WINDOW_DAYS = 60;

/** 到期后的宽限天数：双方还在收尾，不算逾期。 */
export const OVERDUE_GRACE_DAYS = 7;

export type DueInput = string | number | Date | null | undefined;

function toTime(value: DueInput): number | null {
  if (value === null || value === undefined || value === '') return null;
  const ms = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** 有截止日、且距离截止已超过宽限天数。无截止日（或无法解析）一律 false。 */
export function isOverdue(
  dueAt: DueInput,
  now: Date | number = Date.now(),
  graceDays: number = OVERDUE_GRACE_DAYS,
): boolean {
  const due = toTime(dueAt);
  if (due === null) return false;
  const nowMs = now instanceof Date ? now.getTime() : now;
  return nowMs - due > Math.trunc(graceDays) * DAY_MS;
}

/** 净逾期天数（已扣宽限）；未逾期或无截止日返回 0。 */
export function daysOverdue(
  dueAt: DueInput,
  now: Date | number = Date.now(),
  graceDays: number = OVERDUE_GRACE_DAYS,
): number {
  if (!isOverdue(dueAt, now, graceDays)) return 0;
  const due = toTime(dueAt) as number;
  const nowMs = now instanceof Date ? now.getTime() : now;
  return Math.floor((nowMs - due) / DAY_MS) - Math.trunc(graceDays);
}

/**
 * 三面板共用的 WHERE 片段。`alias` 为空表示直接查视图（不加前缀）。
 * 刻意不写 COALESCE(due_at, meeting_date, created_at)：无截止日不算逾期。
 */
export function overdueWhere(alias = '', graceDays: number = OVERDUE_GRACE_DAYS): string {
  const col = alias ? `${alias}.due_at` : 'due_at';
  return `${col} IS NOT NULL AND ${col} < NOW() - INTERVAL '${Math.trunc(graceDays)} days'`;
}