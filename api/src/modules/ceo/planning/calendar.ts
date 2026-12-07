/** 规划日与定时推送共用悉尼业务时区。DATE 保持原日，时间戳按当地日历换算。 */
const formatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Australia/Sydney', year: 'numeric', month: '2-digit', day: '2-digit',
});

export function planningDay(value?: string | Date | null): string {
  if (!value) return '';
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? formatter.format(date) : '';
}

function offsetDay(day: string, n: number): string {
  const date = new Date(day + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + n);
  return date.toISOString().slice(0, 10);
}

export function planningPeriod(nowIso: string) {
  const today = planningDay(nowIso);
  const weekday = new Date(today + 'T00:00:00Z').getUTCDay();
  const weekStart = offsetDay(today, -((weekday + 6) % 7));
  return { today, weekStart, weekEnd: offsetDay(weekStart, 6), recentStart: offsetDay(today, -6),
    dueSoonEnd: offsetDay(today, 7), nextStart: offsetDay(weekStart, 7), nextEnd: offsetDay(weekStart, 13) };
}
