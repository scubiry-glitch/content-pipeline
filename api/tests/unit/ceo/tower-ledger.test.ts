/**
 * G-T1：承诺账本的唯一逾期口径。
 * 现状是三套：hero 用 `due_at < NOW()`、DelayShape 用视图 `overdue_days > 0`（同为 0 宽限）、
 * Kanban 前端用 `days_overdue > 7`。这里收敛成一处，供三者共用。
 * 核心修正：无截止日一律不算逾期（旧口径把 meeting_date/created_at 当兜底）。
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  COMMITMENT_WINDOW_DAYS,
  OVERDUE_GRACE_DAYS,
  daysOverdue,
  isOverdue,
  overdueWhere,
} from '../../../src/modules/ceo/rooms/tower/ledger.js';

const NOW = new Date('2026-12-10T00:00:00Z');
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);

describe('承诺账本唯一逾期口径', () => {
  it('无截止日一律不算逾期', () => {
    expect(isOverdue(null, NOW)).toBe(false);
    expect(isOverdue(undefined, NOW)).toBe(false);
    expect(isOverdue('', NOW)).toBe(false);
    expect(daysOverdue(null, NOW)).toBe(0);
  });

  it('7 天宽限内的延迟不算逾期', () => {
    expect(isOverdue(daysAgo(1), NOW)).toBe(false);
    expect(isOverdue(daysAgo(3), NOW)).toBe(false);
    // 恰好落在宽限边界上仍不算逾期（严格大于才逾期）
    expect(isOverdue(daysAgo(OVERDUE_GRACE_DAYS), NOW)).toBe(false);
    expect(daysOverdue(daysAgo(3), NOW)).toBe(0);
  });

  it('超过宽限按净逾期天数计', () => {
    expect(isOverdue(daysAgo(10), NOW)).toBe(true);
    expect(daysOverdue(daysAgo(10), NOW)).toBe(3);
    expect(daysOverdue(daysAgo(8), NOW)).toBe(1);
  });

  it('宽限可覆盖：0 宽限还原旧 DelayShape 口径', () => {
    expect(isOverdue(daysAgo(1), NOW, 0)).toBe(true);
    expect(daysOverdue(daysAgo(1), NOW, 0)).toBe(1);
  });

  it('无效日期不算逾期，不抛错', () => {
    expect(isOverdue('not-a-date', NOW)).toBe(false);
    expect(daysOverdue('2026-13-45', NOW)).toBe(0);
  });

  it('接受 Date / ISO 字符串 / 数字时间戳', () => {
    expect(isOverdue(daysAgo(10).toISOString(), NOW)).toBe(true);
    expect(isOverdue(daysAgo(10).getTime(), NOW)).toBe(true);
  });

  it('SQL 片段只认 due_at，不掺会议日期或创建时间', () => {
    const where = overdueWhere('c');
    expect(where).toContain('c.due_at IS NOT NULL');
    expect(where).not.toContain('meeting_date');
    expect(where).not.toContain('created_at');
    expect(where).not.toContain('COALESCE');
    // 无别名（直接查视图）时不产生裸点号
    expect(overdueWhere('')).not.toContain('.');
  });

  it('窗口与宽限常量与计划一致', () => {
    expect(COMMITMENT_WINDOW_DAYS).toBe(60);
    expect(OVERDUE_GRACE_DAYS).toBe(7);
  });

  it('前端看板的宽限常量与后端一致（防漂移）', () => {
    const kanban = readFileSync(
      join(
        resolve(dirname(fileURLToPath(import.meta.url)), '../../../..'),
        'webapp/src/apps/ceo/rooms/Tower/CommitmentKanban.tsx',
      ),
      'utf8',
    );
    const m = kanban.match(/const OVERDUE_GRACE_DAYS = (\d+);/);
    expect(m, 'CommitmentKanban 里找不到 OVERDUE_GRACE_DAYS').not.toBeNull();
    expect(Number(m![1])).toBe(OVERDUE_GRACE_DAYS);
  });
});