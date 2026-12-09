import type { SourceSpeech } from './getTranscript.js';

interface TaggedSpeech extends SourceSpeech { header: string }

/** Read the timestamped @speaker blocks of an exported 智能纪要. */
export function taggedMinutesSpeech(source: string): TaggedSpeech[] | undefined {
  if (!source.includes('@')) return;
  const lines = source.replace(/^\uFEFF/, '').split(/\r\n?|\n/);
  if (!/^#\s+智能纪要(?:\s|[：:]|$)/u.test(lines[0]?.trim() ?? '') ||
      !lines.slice(1, 12).some(line => /^上传时间\s*[:：]/u.test(line.trim()))) return;
  const rows: TaggedSpeech[] = [];
  let header: string | undefined, speaker = '', start = 0, first = 0;
  let body: string[] = [];
  function flush() {
    if (header && body.length) rows.push({ header, speaker, start, line: first, text: body.join('\n') });
    body = [];
    header = undefined;
  }
  for (const [i, value] of lines.entries()) {
    const line = value.trim();
    const timestamp = /^@(.{1,60}?)\s+(\d{1,3}):([0-5]\d)(?::([0-5]\d))?$/u.exec(line);
    if (timestamp) {
      flush();
      if (!/^(?:说话人|发言人)\s*\d+$/u.test(timestamp[1])) continue;
      header = line;
      speaker = timestamp[1].replace(/\s+/gu, ' ').trim();
      start = timestamp[4] ? (+timestamp[2] * 60 + +timestamp[3]) * 60 + +timestamp[4] : +timestamp[2] * 60 + +timestamp[3];
    } else if (/^#{1,6}\s/u.test(line) || /^>\s*[（(]?注[:：]\s*部分内容可能由\s*AI\s*生成/u.test(line)) {
      flush();
    } else if (header && line) {
      if (!body.length) first = i + 1;
      body.push(line);
    }
  }
  flush();
  return rows.length ? rows : undefined;
}

