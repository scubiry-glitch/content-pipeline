export const attendanceHeaderSql = "CASE WHEN coalesce(metadata->>'participants','[]')='[]' THEN left(content,4097) END";

/** An explicit note about an incomplete roster, quoted separately from individual identities. */
export function readAttendanceNote(header: string | null | undefined): { line: number; text: string } | undefined {
  if (!header) return;
  const lines = header.split(/\r\n?|\n/);
  if (header.length >= 4097) lines.pop();
  for (const [index, line] of lines.slice(0, 16).entries()) {
    if (/^\s*(?:```|~~~|#{2,6}\s)/u.test(line)) break;
    const field = /^\s*(?:>\s*)?(?:\*\*)?(?:参会(?:人(?:员)?|名单|方|单位)?|出席人员)(?:\*\*)?\s*[：:]\s*(?:\*\*)?(.+?)\s*$/u.exec(line);
    const text = field?.[1];
    if (text && text.length <= 240 && /待补|未载|未列|未记载|未提供|未披露|未具名/u.test(text)
        && /汇报|点评|代表|列席|主持|旁听|出席方|参会方|参会单位/u.test(text)) {
      return { line: index + 1, text };
    }
  }
}
