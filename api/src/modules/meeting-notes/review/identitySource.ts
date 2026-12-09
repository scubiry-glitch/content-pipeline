import { createHash } from 'node:crypto';
import { getTranscriptSection } from '../parse/getTranscript.js';
import { taggedMinutesSpeech } from '../parse/taggedMinutesTranscript.js';
import { voiceRecordingSpeech } from '../parse/voiceRecordingTranscript.js';
import { cleanAlias, stripHonorific } from '../parse/nameNormalize.js';
import { identifiableName } from './participantLane.js';

export interface IdentityClue { value: string; line: number; kind: 'introduction' | 'handoff' }
export interface CapturedFact { field: string; value: string; lines: number[] }
export interface BindingEvidence { personId: string; sourceHash: string; lines?: number[]; facts: CapturedFact[] }

export const sourceHash = (content: string) => createHash('sha256').update(content).digest('hex');
const labelKey = (s: string) => s.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, '');
const header = /^(?:#{1,6}\s+)?@?([\p{L}\p{N}_· -]+(?:[（(][^()（）\n]{1,30}[)）])?)\s*(?:[(（](\d{1,3}:\d\d(?::\d\d)?)[)）]|\s+(\d{1,3}:\d\d(?::\d\d)?))\s*[:：]?\s*(.*)$/u;
// Descriptions in unmarked parentheses may be jobs, shared accounts or room names.
const aliasHeader = /^(.{1,36})\((?:花名|别名)[:：]\s*([\p{L}\p{N}·_-]{2,24})\)$/u;
const roster = /^(?:[-*]\s*)?(?:参会人|出席人|姓名)\s*[:：]\s*([\p{L}·]{2,24})[；;]\s*(.+)$/u;
const rosterField = /^(单位|岗位|职责|项目|花名)\s*[:：]\s*([^；;。，、\n]{1,64})$/u;
const fields: Record<string, string> = { 单位: '单位', 岗位: '会议所载岗位或职责', 职责: '会议所载岗位或职责', 项目: '参与项目', 花名: '已核实花名' };

interface Speech { speaker: string; text: string; line: number; headerLine?: number }
export function readIdentitySource(content: string) {
  const lines = content.split(/\r\n?|\n/u);
  const original = getTranscriptSection(content) ?? voiceRecordingSpeech(content) ?? taggedMinutesSpeech(content);
  const speech: Speech[] = [];
  if (original) {
    for (const [i, row] of original.entries()) {
      let line = row.line;
      const stop = original[i + 1]?.line ?? lines.length + 1;
      for (const part of row.text.split('\n').filter(s => s.trim())) {
        while (line < stop && !lines[line - 1]?.includes(part.trim())) line++;
        if (line >= stop) break;
        const headerLine = line === row.line ? row.headerLine ??
          (lines[line - 1].includes('**' + row.speaker + '**') ? line : undefined) : undefined;
        speech.push({ speaker: row.speaker, text: part, line, headerLine });
        line++;
      }
    }
  } else {
    let speaker = '';
    for (const [i, raw] of lines.entries()) {
      const line = raw.trim();
      const m = header.exec(line);
      if (m) {
        speaker = m[1].trim();
        speech.push({ speaker, text: m[4], line: i + 1, headerLine: i + 1 });
      } else if (speaker && line && !line.startsWith('#')) {
        speech.push({ speaker, text: line, line: i + 1 });
      } else if (line.startsWith('#')) {
        speaker = '';
      }
    }
  }
  return { hash: sourceHash(content), lines, speech };
}
type Source = ReturnType<typeof readIdentitySource>;

export function rosterEntries(lines: string[]) {
  const entries: Array<{ name: string; line: number; facts: Array<{field: string; value: string}> }> = [];
  let table: string[] = [];
  let summary = false;
  for (const [i, raw] of lines.entries()) {
    const line = raw.trim();
    if (/^(?:#{1,6}\s*)?(?:智能总结|智能摘要|AI\s*总结)$/iu.test(line)) summary = true;
    if (/^(?:#{1,6}\s*)?(?:原文|逐字稿)$/u.test(line)) summary = false;
    if (summary) continue;
    if (line.startsWith('|') && line.endsWith('|')) {
      const cells = line.slice(1,-1).split('|').map(s => s.trim());
      if (cells.includes('姓名') && cells.some(c => Object.hasOwn(fields, c))) { table = cells; continue; }
      const name = cells[table.indexOf('姓名')];
      if (table.length === cells.length && name && /^[\p{L}·]{2,24}$/u.test(name)) {
        const facts = cells.flatMap((value,j) => Object.hasOwn(fields, table[j]) && value && value.length <= 64 && !/^[-—]+$/u.test(value)
          ? [{ field: fields[table[j]], value }] : []);
        if (facts.length) entries.push({ name, line: i + 1, facts });
      }
      continue;
    }
    table = [];
    const m = roster.exec(line);
    if (!m) continue;
    const parts = m[2].split(/[；;]/u).map(s => rosterField.exec(s.trim()));
    if (parts.every(p => !!p)) entries.push({ name: m[1], line: i + 1,
      facts: parts.flatMap(p => p ? [{ field: fields[p[1]], value: p[2].trim() }] : []) });
  }
  return entries;
}

export function aliasHeaderLine(doc: Source, label: string): number | undefined {
  if (cleanAlias(label) !== label || !identifiableName(label) || stripHonorific(label).form === 'surname' ||
      /房间|会议室|洽谈室|[号號]麦|共用|共同|共享|连线|主持人|负责人|办公室|部门|团队|代表|公司|集团/u.test(label) ||
      !/^[\p{L}][\p{L}\p{N}·_-]{1,31}$/u.test(label)) return;
  const row = doc.speech.find(s => labelKey(s.speaker) === labelKey(label) && s.headerLine);
  return row?.headerLine;
}

export function captureBindingEvidence(doc: Source, label: string, canonical: string, personId: string, learnAlias = false): BindingEvidence {
  const facts: CapturedFact[] = [];
  const lines = new Set<number>();
  const add = (field: string, value: string, line: number) => {
    value = value.trim();
    if (field === '已核实花名' && !identifiableName(value)) return;
    const fact = facts.find(f => f.field === field && f.value === value);
    if (!fact) facts.push({ field, value, lines: [line] });
    else if (fact.lines.length < 4 && !fact.lines.includes(line)) fact.lines.push(line);
  };
  if (learnAlias && labelKey(label) !== labelKey(canonical)) {
    const line = aliasHeaderLine(doc, label);
    if (!line) throw Object.assign(new Error('长期花名需要原文中的独立具名发言账号'), { code: 'ALIAS_SOURCE_REQUIRED' });
    add('人工确认花名', label, line);
  }
  for (const row of doc.speech) {
    if (labelKey(row.speaker) === labelKey(label) && row.headerLine && lines.size < 4) lines.add(row.headerLine);
    if (labelKey(row.speaker) === labelKey(label) && selfName(row.text) === canonical) {
      lines.add(row.line);
      const first = row.text.split(/[。！？\n]/u).find(sentence => selfName(sentence) === canonical) ?? '';
      for (const m of first.matchAll(/[，,]\s*(?:我)?(来自|就职于|担任|负责)\s*([^，,。；;！？、\s]{2,36})(?=[，,]|$)/gu)) {
        const field = ['来自', '就职于'].includes(m[1]) ? '单位' : '会议所载岗位或职责';
        add(field, m[2], row.line);
      }
    }
    if (!row.headerLine) continue;
    const match = aliasHeader.exec(row.speaker.normalize('NFKC'));
    if (match && labelKey(match[1]) === labelKey(canonical) &&
        [canonical, match[2], row.speaker].some(s => labelKey(s) === labelKey(label))) {
      add('已核实花名', match[2], row.headerLine);
    } else {
      const bare = /^([^()]+)\(([\p{L}\p{N}·_-]{2,24})\)$/u.exec(row.speaker.normalize('NFKC'));
      if (bare && labelKey(bare[1]) === labelKey(canonical) &&
          [canonical, row.speaker, bare[2]].some(s => labelKey(s) === labelKey(label))) {
        add('实名发言头', row.speaker, row.headerLine);
      }
    }
  }
  for (const entry of rosterEntries(doc.lines)) {
    if (labelKey(entry.name) !== labelKey(canonical) || labelKey(label) !== labelKey(canonical)) continue;
    lines.add(entry.line);
    for (const fact of entry.facts) add(fact.field, fact.value, entry.line);
  }
  return { personId, sourceHash: doc.hash, lines: [...lines], facts };
}

const introduction = /^(?:(?:大家好|各位好|您好|你好|好的?|嗯|对)[，,。！!\s]*){0,3}(?:我叫|我的名字叫|我是)\s*([\p{Script=Han}]{2,4})(?=[，,。！!\s]|$)/u;
const teamIntro = /(?:^|[。！？，,\s])(?:啊|呃|嗯)?\s*(?:然后)?(?:我)?我是(?:我们|咱们)?[^，,。！?？；;\n]{2,28}(?:部|处|组|团队|中心|公司|分行)的([\p{Script=Han}]{2,4})(?=[，,。！!\s]|$)/u;
function selfName(text: string) {
  return introduction.exec(text.trim())?.[1] ?? teamIntro.exec(text)?.[1];
}
const invitation = /(?:^|[。！？，,\s]|要不|我们|下面|接下来)(?:先请|请|有请)\s*([\p{Script=Han}]{2,4}?)(?:总|老师|经理)?(?:来|先|再|给大家)?(?:介绍|发言|分享|讲一|说一)/u;
const addressed = /(?:^|[。！？，,\s])([\p{Script=Han}]{2,4}?)(?:总|老师|经理)?(?:[，,]\s*你(?:觉得|来说|讲|说|把)|(?:帮|来|先)(?:介绍|讲|说)一下)/u;
const channelSuffix = /(?:^|[-－])((?:说话人|发言人|speaker)\s*(?:\d+|[a-z]))$/iu;
const channelKey = (s: string) => labelKey(s).replace(/(说话人|发言人|speaker)0+(?=\d)/u, '$1');

export function candidateClues(doc: Source, label: string): IdentityClue[] {
  const key = channelKey(label.split(/[（(]/u)[0]);
  const speakers = new Set(doc.speech.map(row => channelKey(row.speaker)));
  const possible = [...speakers].filter(s => channelKey(channelSuffix.exec(s)?.[1] ?? '') === key);
  const track = speakers.has(key) ? key : possible.length === 1 ? possible[0] : key;
  const clues: IdentityClue[] = [];
  let invited: IdentityClue | undefined;
  let lastSpeaker = '';
  for (const row of doc.speech) {
    const speaker = channelKey(row.speaker);
    if (speaker === track) {
      if (speaker !== lastSpeaker && invited) clues.push(invited);
      const name = selfName(row.text);
      if (name) clues.push({ value: name, line: row.line, kind: 'introduction' });
    }
    if (row.text.trim() || speaker !== lastSpeaker) {
      const name = (invitation.exec(row.text.trim()) ?? addressed.exec(row.text.trim()))?.[1];
      invited = name ? { value: name, line: row.line, kind: 'handoff' } : undefined;
    }
    lastSpeaker = speaker;
  }
  return clues;
}
