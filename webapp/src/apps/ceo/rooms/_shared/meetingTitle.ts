// Older snapshots may contain a UTC day next to the local date in the imported filename.
const filenameDate = /^(20\d{2})[-./]?(0[1-9]|1[0-2])[-./]?(0[1-9]|[12]\d|3[01])(?=$|[\s_·:：-])/u;
const testTitle = /^(?:test[-_ ]?meeting|smoke[-_ ]?test|e2e[-_ ]?test)(?:[-_ ]*\d+)*$/i;

export function cleanMeetingTitle(title: string) {
  return title.trim().replace(filenameDate, '').replace(/^[\s_·:：-]+/u, '')
    .replace(/[\s_·-]*(?:得到大脑会议纪要|会议纪要|录音文本|语音转写|逐字稿|全文转写)(?:\.(?:md|txt|docx?))?$/iu, '')
    .replace(/_+/g, ' ').trim() || '未命名会议';
}

export function isTestMeeting(title: string) {
  return testTitle.test(cleanMeetingTitle(title));
}

export function formatMeetingChip(title: string, date?: string | null) {
  const prefix = title.trim().match(filenameDate);
  const shortDate = prefix ? `${prefix[2]}-${prefix[3]}` : date?.slice(5, 10);
  return [shortDate, cleanMeetingTitle(title)].filter(Boolean).join(' ');
}
