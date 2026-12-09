import type { SourceSpeech } from './getTranscript.js';

const clock = /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/;
const speechLine = /^\s*`(\d{2}:\d{2}:\d{2})`\s+\*\*([^*\r\n]{1,60})\*\*\s+(\S.*)$/;

function seconds(time: string): number {
  const [hours, minutes, seconds] = time.split(':').map(Number);
  return 3600 * hours + 60 * minutes + seconds;
}

/** A recording's clock times are local wall times. Source line numbers refer to the full export. */
export function voiceRecordingSpeech(source: string): SourceSpeech[] | undefined {
  if (!source.includes('voice-recording')) return;
  const lines = source.replace(/^\uFEFF/, '').split(/\r\n?|\n/);
  if (lines[0]?.trim() !== '---') return;
  const end = lines.findIndex((line, i) => i > 0 && line.trim() === '---');
  if (end < 1) return;
  const header = lines.slice(1, end).join('\n');
  const classes = /^cssclasses:([^\n]*(?:\n[ \t]+-[^\n]*)*)/m.exec(header)?.[1];
  if (!classes?.split(/[\s,[\]"']+/u).includes('voice-recording')) return;
  const rows: SourceSpeech[] = [];
  const boundary = lines.findIndex((line, i) => i > end && line.trim() === '## 逐字稿');
  if (boundary < 0) return rows;
  const date = /^date:[ \t]*["']?\d{4}-\d{2}-\d{2}[ T](\d{2}:\d{2}:\d{2})/m.exec(header)?.[1];
  let origin = date && clock.test(date) ? seconds(date) : undefined;
  let prior = origin;
  let day = 0;
  for (let i = boundary + 1; i < lines.length; i++) {
    if (/^#{1,2}\s/u.test(lines[i].trim())) break;
    const row = speechLine.exec(lines[i]);
    if (!row || !row[1] || !clock.test(row[1]) || !row[2].trim()) continue;
    const time = seconds(row[1]);
    if (prior !== undefined && prior - time > 12 * 3600) day += 24 * 3600;
    origin ??= time;
    rows.push({ speaker: row[2].trim(), start: Math.max(0, day + time - origin), line: i + 1, text: row[3].trim() });
    prior = time;
  }
  return rows;
}
