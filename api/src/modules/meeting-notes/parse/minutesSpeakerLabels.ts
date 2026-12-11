import { rosterEntries } from '../review/identitySource.js';

const key = (s: string) => s.normalize('NFKC').replace(/\s+/gu, '').trim();

/** In a structured report, a colon marks a field unless its speaker is documented. */
export function minutesSpeakerLabels(text: string): Set<string> | undefined {
  const header = text.slice(0, 4096);
  const fields = new Set([...header.matchAll(/(?:^|[\s；;])(会议时间|会议日期|会议性质|记录来源)\s*[:：]/gu)].map(m => m[1]));
  if (fields.size < 2) return;
  const labels = new Set(rosterEntries(header.split('\n')).map(r => key(r.name)));
  for (const line of header.split('\n')) {
    const field = /(?:^|\s)(?:参会(?:人员|人|方|单位)?|出席人员)\s*[:：]\s*(.+)/u.exec(line);
    if (!field) continue;
    const names = field[1].split(/(?:会议时间|会议日期|会议性质|记录来源)\s*[:：]/u)[0]
      .replace(/[（(][^（）()]*[）)]/gu, '');
    for (const name of names.split(/[、，,；;]/u)) {
      const label = key(name.replace(/等(?:约?\d+人)?\s*$/u, '').replace(/\*\*/gu, ''));
      if (label && label.length <= 30) labels.add(label);
    }
  }
  return labels;
}

export const minutesSpeakerKey = key;
