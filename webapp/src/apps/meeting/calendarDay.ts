import { useEffect, useState } from 'react';

// 与「今天」按用户所在时区的自然日分组一致。纯日期没有时区，保持字面值。
export function localDay(value: string | Date) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = typeof value === 'string' ? new Date(value) : value;
  if (!Number.isFinite(date.getTime())) return '';
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

export function commitmentOverdueDays(state: string | undefined, due: string, today: string) {
  if (!state || !['on_track', 'at_risk', 'slipped'].includes(state.replace('-', '_'))) return 0;
  if (!due || due >= today) return 0;
  // 对日期标签取差，跨夏令时的 23/25 小时同样是一天。
  return (Date.parse(today) - Date.parse(due)) / 86_400_000;
}

export function useLocalDay() {
  const [date, setDate] = useState(() => new Date());
  useEffect(() => {
    const tomorrow = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);
    const timer = setTimeout(() => setDate(new Date()), Math.max(1, tomorrow.getTime() - Date.now()));
    return () => clearTimeout(timer);
  }, [date]);
  return date;
}
