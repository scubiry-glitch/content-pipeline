/** 每日质检、历史报告与总览共用日历时区，按调用时的环境读取。 */
export function qcTimeZone(env: NodeJS.ProcessEnv = process.env): string {
  return env.QC_TIMEZONE || 'Australia/Sydney';
}
