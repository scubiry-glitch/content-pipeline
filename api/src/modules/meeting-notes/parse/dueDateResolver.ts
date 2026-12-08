// parse/dueDateResolver.ts — 会议承诺相对截止日确定性解析器
//
// 把 LLM 抽取结果中常见的中文相对时间（如 "下周五前" / "12月10日前" / "两周内" / "月底" / "明天"）
// 基于会议发生日期（anchorDate）确定性换算为 ISO YYYY-MM-DD，减少 mn_commitments.due_at 为空的比例。
// 无时间线索时严格返回 null，绝不瞎猜。

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_PREFIX_RE = /^(\d{4}-\d{2}-\d{2})(?:[T\s].*)?$/;

const WEEKDAY_MAP: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  日: 7,
  天: 7,
};

const CN_NUM: Record<string, number> = {
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
};

function toIsoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function addDaysUtc(base: Date, days: number): Date {
  const d = new Date(base.getTime());
  d.setUTCDate(d.getUTCDate() + days);
  return d;
}

function parseAnchor(anchorDateIso?: string | null): Date {
  if (anchorDateIso) {
    const m = ISO_PREFIX_RE.exec(anchorDateIso.trim());
    if (m) {
      const parsed = new Date(`${m[1]}T00:00:00Z`);
      if (Number.isFinite(parsed.getTime())) return parsed;
    }
    const ts = Date.parse(anchorDateIso);
    if (Number.isFinite(ts)) {
      const d = new Date(ts);
      return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    }
  }
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

function parseSmallInt(token: string): number | null {
  if (/^\d+$/.test(token)) {
    const n = Number(token);
    return n >= 1 && n <= 90 ? n : null;
  }
  return CN_NUM[token] ?? null;
}

function lastDayOfMonthUtc(year: number, monthIndex0: number): Date {
  return new Date(Date.UTC(year, monthIndex0 + 1, 0));
}

function extractRelativeCue(text: string, anchor: Date): string | null {
  const s = text.trim();
  if (!s) return null;

  // 1. 显式 YYYY年M月D日 或 YYYY-MM-DD / YYYY/MM/DD
  const ymd = /(20\d{2})\s*[-/年]\s*(\d{1,2})\s*[-/月]\s*(\d{1,2})[日号]?/.exec(s);
  if (ymd) {
    const y = Number(ymd[1]);
    const m = Number(ymd[2]);
    const day = Number(ymd[3]);
    if (m >= 1 && m <= 12 && day >= 1 && day <= 31) {
      const d = new Date(Date.UTC(y, m - 1, day));
      if (d.getUTCMonth() === m - 1 && d.getUTCDate() === day) return toIsoDate(d);
    }
  }

  // 2. 显式 M月D日 / M月D号（如 "12月10日前"）
  const md = /(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/.exec(s);
  if (md) {
    const m = Number(md[1]);
    const day = Number(md[2]);
    if (m >= 1 && m <= 12 && day >= 1 && day <= 31) {
      let y = anchor.getUTCFullYear();
      let d = new Date(Date.UTC(y, m - 1, day));
      // 如果明显落在 anchor 60 天之前（例如 12 月谈 1 月 15 日），推到次年
      if (d.getTime() < anchor.getTime() - 60 * 86_400_000) {
        y += 1;
        d = new Date(Date.UTC(y, m - 1, day));
      }
      if (d.getUTCMonth() === m - 1 && d.getUTCDate() === day) return toIsoDate(d);
    }
  }

  // 3. 今/明/后天
  if (/今天|今日|今晚|当天|本日/.test(s)) return toIsoDate(anchor);
  if (/明天|明日/.test(s)) return toIsoDate(addDaysUtc(anchor, 1));
  if (/后天/.test(s)) return toIsoDate(addDaysUtc(anchor, 2));

  // 4. 下周[一..日]
  const nextWd = /下(?:个)?(?:周|星期|礼拜)([一二三四五六日天])/.exec(s);
  if (nextWd) {
    const targetWd = WEEKDAY_MAP[nextWd[1]];
    const curWd = anchor.getUTCDay() || 7;
    const daysToNextMonday = 8 - curWd;
    return toIsoDate(addDaysUtc(anchor, daysToNextMonday + (targetWd - 1)));
  }

  // 5. 本周[一..日] / 这周[一..日] / 周[一..日]前
  const thisWd = /(?:本|这)?(?:周|星期|礼拜)([一二三四五六日天])(?:前|底|完成|交付|给|之前)?/.exec(s);
  if (thisWd) {
    const targetWd = WEEKDAY_MAP[thisWd[1]];
    const curWd = anchor.getUTCDay() || 7;
    const diff = targetWd >= curWd ? targetWd - curWd : 7 - (curWd - targetWd);
    return toIsoDate(addDaysUtc(anchor, diff));
  }

  // 6. N天内 / N天后
  const nDays = /([一二两三四五六七八九十]|\d{1,2})\s*(?:天|日|个工作日)(?:内|之内|后|前)/.exec(s);
  if (nDays) {
    const n = parseSmallInt(nDays[1]);
    if (n) return toIsoDate(addDaysUtc(anchor, n));
  }

  // 7. N周内 / 两周内
  const nWeeks = /([一二两三四五六七八九]|\d)\s*(?:周|星期|礼拜)(?:内|之内|后|前)/.exec(s);
  if (nWeeks) {
    const n = parseSmallInt(nWeeks[1]);
    if (n && n <= 12) return toIsoDate(addDaysUtc(anchor, n * 7));
  }

  // 8. 本周 / 这周 / 下周
  if (/下(?:个)?周(?:内|底|前|完成)?/.test(s)) {
    const curWd = anchor.getUTCDay() || 7;
    // 下周五
    return toIsoDate(addDaysUtc(anchor, 8 - curWd + 4));
  }
  if (/(?:本|这)周(?:内|底|末|前)?/.test(s)) {
    const curWd = anchor.getUTCDay() || 7;
    const toFri = curWd <= 5 ? 5 - curWd : 7 - curWd;
    return toIsoDate(addDaysUtc(anchor, toFri));
  }

  // 9. 下月底 / 月底 / 本月底
  if (/下(?:个)?月(?:底|末)/.test(s)) {
    return toIsoDate(lastDayOfMonthUtc(anchor.getUTCFullYear(), anchor.getUTCMonth() + 1));
  }
  if (/(?:本|这)?月(?:底|末)/.test(s)) {
    return toIsoDate(lastDayOfMonthUtc(anchor.getUTCFullYear(), anchor.getUTCMonth()));
  }

  // 10. 年底 / 今年底
  if (/(?:今年|本)?年底|年末/.test(s)) {
    return `${anchor.getUTCFullYear()}-12-31`;
  }

  return null;
}

/**
 * 规范化或从承诺文本中确定性解析 ISO 截止日（YYYY-MM-DD）。
 * - rawDue 已是合法 ISO 日期 → 直接归一化返回 YYYY-MM-DD
 * - rawDue 含中文相对日期或为空 → 依次从 rawDue 与 commitmentText 解析
 * - 无时间线索 → 返回 null
 */
export function resolveCommitmentDueDate(
  rawDue: string | null | undefined,
  commitmentText: string,
  anchorDateIso?: string | null,
): string | null {
  if (typeof rawDue === 'string' && rawDue.trim()) {
    const trimmed = rawDue.trim();
    if (ISO_DATE_RE.test(trimmed)) return trimmed;
    const isoPrefix = ISO_PREFIX_RE.exec(trimmed);
    if (isoPrefix) return isoPrefix[1];
  }

  const anchor = parseAnchor(anchorDateIso);
  if (typeof rawDue === 'string' && rawDue.trim()) {
    const fromRaw = extractRelativeCue(rawDue, anchor);
    if (fromRaw) return fromRaw;
  }
  return extractRelativeCue(commitmentText ?? '', anchor);
}
