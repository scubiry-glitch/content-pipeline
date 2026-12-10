const DATE_INPUT = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 日期输入框的值（YYYY-MM-DD）是否对应一个真实存在的日期；浏览器不会给出 2 月 31 日，手工输入可能会。 */
export function isDateInputValue(value: string): boolean {
  const match = DATE_INPUT.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

/**
 * 把日期输入框的本地日期换算成接口的日期筛选参数。
 * `from` 是开始日 0 点；`to` 是结束日次日 0 点，因为接口按“不含 to”比较。
 * 换算放在前端，是为了按用户所在时区划分日期边界。
 */
export function dateRangeParams(from: string, to: string): { from?: string; to?: string } {
  const params: { from?: string; to?: string } = {};
  const midnight = (value: string) => {
    const [year, month, day] = value.split('-').map(Number);
    return new Date(year, month - 1, day).toISOString();
  };
  const nextMidnight = (value: string) => {
    const [year, month, day] = value.split('-').map(Number);
    return new Date(year, month - 1, day + 1).toISOString();
  };
  if (isDateInputValue(from)) params.from = midnight(from);
  if (isDateInputValue(to)) params.to = nextMidnight(to);
  return params;
}
