/** Physical source lines in a Get达人 export. The summary preceding 原文 has its own headings and timestamps. */
export interface SourceSpeech {
  speaker: string;
  start: number;
  /** First line containing speech. A standalone speaker header can precede it. */
  line: number;
  headerLine?: number;
  endLine?: number;
  text: string;
}

export type GetSpeech = SourceSpeech;

const marker = /^(?:[🟢🔵🟣🟠🟡🔴🟤⚪⚫🟥🟧🟨🟩🟦🟪🟫⬜⬛]\uFE0F?\s*)?说话人\s*([1-9]\d*)\s*(\\?)\[(\d{1,2}):([0-5]\d):([0-5]\d)\2\]\s*(.*)$/u;

export function getTranscriptSection(source: string): GetSpeech[] | undefined {
  if (!source.includes('Get达人')) return;
  const lines = source.split(/\r\n?|\n/);
  const header = lines.findIndex(l => l.trim() === 'Get达人');
  const boundary = lines.findIndex(l => /^(?:#{1,6}\s+)?原文$/u.test(l.trim()));
  if (header < 0 || boundary <= header || !lines.slice(header, boundary).some(l => l.includes('智能总结'))) return;
  const speech: GetSpeech[] = [];
  let current: GetSpeech | undefined;
  function finish() {
    if (current?.text) speech.push(current);
    current = undefined;
  }
  for (let i = boundary + 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    if (/^#{1,6}\s/u.test(line)) break;
    const match = marker.exec(line);
    if (match) {
      finish();
      current = {speaker: '说话人' + match[1], start: +match[3] * 3600 + +match[4] * 60 + +match[5],
        headerLine: i + 1, line: i + 1, endLine: i + 1, text: match[6]};
    } else if (/^(?:\p{Extended_Pictographic}\uFE0F?\s*)?说话人\s*\d+\s*\\?\[/u.test(line)) {
      finish();
    } else if (current) {
      if (!current.text) current.line = i + 1;
      current.text += (current.text ? '\n' : '') + line;
      current.endLine = i + 1;
    }
  }
  finish();
  return speech;
}

export function getTranscriptSpeech(source: string): GetSpeech[] {
  return getTranscriptSection(source) ?? [];
}
