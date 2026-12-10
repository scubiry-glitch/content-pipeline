import { z } from 'zod';

/**
 * 文档看板的日期筛选参数。
 *
 * 前端把本地日期换算成时间点再发过来：`from` 为开始日 0 点，`to` 为结束日次日 0 点。
 * 接口只按时间戳比较，不按服务器时区解释日期，避免服务器与用户不在同一时区时边界错位。
 */
const instant = (field: 'from' | 'to') =>
  z
    .string()
    .trim()
    .min(1)
    .max(64)
    .refine((value) => Number.isFinite(Date.parse(value)), { message: `日期筛选参数 ${field} 必须是有效时间` });

export const documentDateRange = {
  from: instant('from').optional(),
  to: instant('to').optional(),
};

export type DocumentDateRange = { from?: string; to?: string };

const boundary = (value: string | undefined): number => (value === undefined ? NaN : Date.parse(value));

/** 文档时间落在 [from, to) 内才算匹配；启用筛选后，没有时间或时间无法解析的文档不显示。 */
export function withinDocumentDateRange(at: string | null | undefined, range: DocumentDateRange): boolean {
  const from = boundary(range.from);
  const to = boundary(range.to);
  if (Number.isNaN(from) && Number.isNaN(to)) return true;
  const ms = at ? Date.parse(at) : NaN;
  if (Number.isNaN(ms)) return false;
  if (!Number.isNaN(from) && ms < from) return false;
  if (!Number.isNaN(to) && ms >= to) return false;
  return true;
}
