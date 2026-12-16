// runs/staged/stage0.ts — staged 模式 Stage 0：准备上下文（纯代码，ADR-005 §6 Stage 0 / G1.2）
//
// - 转写按发言切分并编号：`[#t12 p2] 原文`（复用 parse/transcriptParser 的说话人识别）
// - speakingPct / 时长由代码计算（有时间戳按时长，否则按字数）
// - 长转写按发言打包分段（每段 ≤ maxSegmentChars，相邻段重叠 overlapTurns 个 turn），
//   取代 oneshot 只保留头尾的压缩方式；单个超长发言切成多个 turn，不丢字
// - 注入注册表：花名册（P:xx）+ 本场出现过的主体（E:xx），短 ID 与输入顺序无关
// - 说话人标签先走 matcher（personMatcher L0–L3），命中的直接绑定

import { parseTranscript } from '../../parse/transcriptParser.js';
import { matchKey } from '../../parse/nameNormalize.js';
import type { MatcherMember } from '../personMatcher.js';

export interface Stage0Turn {
  /** 1-based turn 编号 */
  n: number;
  /** 说话人键 p1/p2…；段落模式（无说话人）为 null */
  speaker: string | null;
  /** For mixed Get transcripts, the parts of this turn matched to a recorded voice. */
  speechSpans?: Array<{ from: number; to: number; speaker: string }>;
  text: string;
  start?: number;
  end?: number;
}

export interface Stage0Speaker {
  key: string;
  label: string;
  personId: string | null;
  personRef: string | null;
  matchTier: string | null;
  turnCount: number;
  chars: number;
  durationSec: number | null;
  speakingPct: number;
}

export interface RegistryEntry {
  ref: string;
  id: string;
  name: string;
  aliases: string[];
  type?: string | null;
}

export interface Stage0Segment {
  index: number;
  fromTurn: number;
  toTurn: number;
  chars: number;
  text: string;
}

export interface Stage0Result {
  turns: Stage0Turn[];
  speakers: Stage0Speaker[];
  people: RegistryEntry[];
  entities: RegistryEntry[];
  segments: Stage0Segment[];
  refMap: { people: Record<string, string>; entities: Record<string, string> };
  stats: { turnCount: number; speakerCount: number; chars: number; segmentCount: number; durationSec: number | null };
}

export interface Stage0Input {
  content: string;
  /** 花名册成员（PersonRoster 的 workspace 成员） */
  people?: MatcherMember[];
  /** 本场参会人 id（注册表排序靠前） */
  attendeeIds?: string[];
  /** 主体候选（content_entities） */
  entities?: Array<{ id: string; name: string; type?: string | null; aliases?: string[] | null }>;
  /** 说话人标签 → 人物（通常是 PersonRoster.match） */
  matchSpeaker?: (label: string) => { personId: string | null; tier: string } | null;
  maxSegmentChars?: number;
  overlapTurns?: number;
  maxPeople?: number;
  maxEntities?: number;
}

export const DEFAULT_MAX_SEGMENT_CHARS = 20000;
export const DEFAULT_OVERLAP_TURNS = 2;
const AUTO_BIND_TIERS = new Set(['meeting_binding', 'exact', 'honorific', 'given', 'pinyin']);
const numberedChannel = /^(?:(?:说话[人者]|发言[人者]|讲话人|speaker|spk|participant)[\s_:#-]*\d+|p\d+)$/i;

/** A numbered channel can identify a person only within the meeting that supplied it. */
export function meetingChannelPerson(
  speakers: Stage0Speaker[] | undefined,
  raw: string | null | undefined,
  roster?: { match?: Stage0Input['matchSpeaker'] } | null,
): string | null | undefined {
  const name = matchKey(raw ?? '');
  if (!numberedChannel.test(name)) return undefined;
  const speaker = speakers?.find(s => matchKey(s.label) === name)
    ?? speakers?.find(s => s.key === name);
  if (speaker?.personId && (speaker.matchTier === 'meeting_binding' || !numberedChannel.test(matchKey(speaker.label)))) {
    return speaker.personId;
  }
  const binding = roster?.match?.(speaker?.label ?? name);
  return binding?.tier === 'meeting_binding' ? binding.personId : null;
}
// These labels can describe any speaker's organization. Only distinctive aliases identify an entity.
const GENERIC_ENTITY_ALIASES = new Set([
  '我们', '你们', '他们', '我方', '对方', '甲方', '乙方', '本公司', '我司', '贵司', '公司', '集团', '企业',
]);

export function renderTurn(t: Stage0Turn): string {
  return t.speaker ? `[#t${t.n} ${t.speaker}] ${t.text}` : `[#t${t.n}] ${t.text}`;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function round1(x: number): number {
  return Math.round(x * 10) / 10;
}

function splitLong(text: string, size: number): string[] {
  const chars = Array.from(text);
  if (chars.length <= size) return [text];
  const out: string[] = [];
  for (let i = 0; i < chars.length; i += size) out.push(chars.slice(i, i + size).join(''));
  return out;
}

function countOccurrences(hay: string, needle: string): number {
  if (!needle || needle.length < 2) return 0;
  let n = 0;
  let i = hay.indexOf(needle);
  while (i >= 0) {
    n += 1;
    i = hay.indexOf(needle, i + needle.length);
  }
  return n;
}

export function buildStage0(input: Stage0Input): Stage0Result {
  const maxSeg = Math.max(1000, input.maxSegmentChars ?? DEFAULT_MAX_SEGMENT_CHARS);
  const overlap = Math.max(0, input.overlapTurns ?? DEFAULT_OVERLAP_TURNS);
  // 单个 turn 的上限：保证「重叠 1 个超长 turn + 新的超长 turn」仍能放进一段
  const pieceSize = Math.floor((maxSeg - 200) / 2);

  const parsed = parseTranscript(input.content ?? '');

  // ---- speakers & turns ----
  const byLabel = new Map<string, Stage0Speaker>();
  const speakers: Stage0Speaker[] = [];
  const turns: Stage0Turn[] = [];
  function speakerFor(label: string, roomHeader = false) {
    const existing = byLabel.get(label);
    if (existing) return existing;
    const match = input.matchSpeaker?.(label);
    const needsMeetingBinding = parsed.sourceSpeech || roomHeader || numberedChannel.test(matchKey(label));
    const canBind = match && (needsMeetingBinding ? match.tier === 'meeting_binding' : AUTO_BIND_TIERS.has(match.tier));
    const speaker: Stage0Speaker = {
      key: `p${speakers.length + 1}`, label, personId: canBind ? match.personId : null,
      personRef: null, matchTier: match?.tier ?? null, turnCount: 0, chars: 0, durationSec: null, speakingPct: 0,
    };
    byLabel.set(label, speaker);
    speakers.push(speaker);
    return speaker;
  }
  // Get达人 groups several utterances in some legacy turn anchors. Count the actual
  // utterances even when a shared paragraph cannot be assigned to a single speaker.
  for (const [i, speech] of parsed.sourceSpeech?.entries() ?? []) {
    const speaker = speakerFor(speech.speaker);
    speaker.turnCount++;
    speaker.chars += Array.from(speech.text).length;
    const nextStart = parsed.sourceSpeech?.[i + 1]?.start ?? speech.start;
    speaker.durationSec = (speaker.durationSec ?? 0) + Math.max(0, nextStart - speech.start);
  }
  // Historical pN references keep their slots when an additional room handle is recognized.
  if (parsed.segments.some(seg => seg.roomHeader)) {
    for (const seg of parsed.segments) if (seg.speaker && !seg.roomHeader) speakerFor(seg.speaker);
    // Inline room labels were previously anonymous. Assign their new keys after
    // the room speakers already present in previously published turn references.
    for (const seg of parsed.segments) {
      if (seg.speaker && seg.roomHeader && !seg.inlineRoomHeader) speakerFor(seg.speaker, true);
    }
  }
  for (const seg of parsed.segments) {
    const label = seg.speaker?.trim();
    const sp = label ? speakerFor(label, seg.roomHeader) : null;
    const pieces = splitLong(seg.text, pieceSize);
    const dur = seg.start != null && seg.end != null ? Math.max(0, seg.end - seg.start) : seg.start != null ? 0 : null;
    let offset = 0;
    pieces.forEach((text, i) => {
      const end = offset + text.length;
      const speechSpans = seg.speechSpans?.filter(s => s.from < end && s.to > offset)
        .map(s => ({ from: Math.max(0, s.from - offset), to: Math.min(end, s.to) - offset, speaker: speakerFor(s.speaker).key }));
      turns.push({
        n: turns.length + 1,
        speaker: sp?.key ?? null,
        text,
        ...(speechSpans ? { speechSpans } : {}),
        ...(i === 0 && seg.start != null ? { start: seg.start } : {}),
        ...(i === pieces.length - 1 && seg.end != null ? { end: seg.end } : {}),
      });
      offset = end;
    });
    if (sp && !parsed.sourceSpeech) {
      sp.turnCount += pieces.length;
      sp.chars += Array.from(seg.text).length;
      if (dur != null) sp.durationSec = (sp.durationSec ?? 0) + dur;
    }
  }
  const totalDur = speakers.reduce((s, x) => s + (x.durationSec ?? 0), 0);
  const totalChars = speakers.reduce((s, x) => s + x.chars, 0);
  for (const sp of speakers) {
    sp.speakingPct = totalDur > 0
      ? round1(((sp.durationSec ?? 0) / totalDur) * 100)
      : totalChars > 0 ? round1((sp.chars / totalChars) * 100) : 0;
  }

  // ---- people registry ----
  const content = parsed.cleaned;
  const boundIds = speakers.map((s) => s.personId).filter((x): x is string => !!x);
  const attendees = new Set(input.attendeeIds ?? []);
  const maxPeople = input.maxPeople ?? 80;
  const peopleCandidates = (input.people ?? []).filter((m) => {
    if (boundIds.includes(m.id)) return true;
    if (numberedChannel.test(matchKey(m.canonicalName))) return false;
    if (attendees.has(m.id)) return true;
    return [m.canonicalName, ...(m.aliases ?? [])].some(n => n && n.length >= 2 && !numberedChannel.test(matchKey(n)) && content.includes(n));
  });
  const rank = (m: MatcherMember) => {
    const bi = boundIds.indexOf(m.id);
    if (bi >= 0) return bi;
    return attendees.has(m.id) ? 1000 : 2000;
  };
  peopleCandidates.sort((a, b) =>
    rank(a) - rank(b)
    || (a.canonicalName < b.canonicalName ? -1 : a.canonicalName > b.canonicalName ? 1 : 0)
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  const seenPeople = new Set<string>();
  const people: RegistryEntry[] = [];
  for (const m of peopleCandidates) {
    if (seenPeople.has(m.id) || people.length >= maxPeople) continue;
    seenPeople.add(m.id);
    people.push({ ref: `P:${pad2(people.length + 1)}`, id: m.id, name: m.canonicalName,
      aliases: (m.aliases ?? []).filter(alias => !numberedChannel.test(matchKey(alias))) });
  }
  const refByPersonId = new Map(people.map((p) => [p.id, p.ref]));
  for (const sp of speakers) sp.personRef = sp.personId ? refByPersonId.get(sp.personId) ?? null : null;

  // ---- entity registry ----
  const maxEntities = input.maxEntities ?? 60;
  const scored = (input.entities ?? [])
    .map((e) => {
      const aliases = (e.aliases ?? []).map(alias => String(alias ?? '').trim())
        .filter(alias => alias && !GENERIC_ENTITY_ALIASES.has(alias.normalize('NFKC')));
      const hits = [e.name, ...aliases].reduce((sum, name) => sum + countOccurrences(content, name), 0);
      return { e, aliases, hits };
    })
    .filter((x) => x.hits > 0)
    .sort((a, b) => b.hits - a.hits || (a.e.name < b.e.name ? -1 : a.e.name > b.e.name ? 1 : 0) || (a.e.id < b.e.id ? -1 : 1));
  const entities: RegistryEntry[] = [];
  const seenEnt = new Set<string>();
  for (const { e, aliases } of scored) {
    if (seenEnt.has(e.id) || entities.length >= maxEntities) continue;
    seenEnt.add(e.id);
    entities.push({ ref: `E:${pad2(entities.length + 1)}`, id: e.id, name: e.name, aliases, type: e.type ?? null });
  }

  // ---- segments ----
  const lines = turns.map(renderTurn);
  const len = (i: number) => lines[i].length + 1; // 含换行
  const segments: Stage0Segment[] = [];
  let prevFrom = -1;
  let prevEnd = -1;
  while (prevEnd < turns.length - 1) {
    const next = prevEnd + 1;
    let from = segments.length === 0 ? 0 : Math.max(prevFrom + 1, next - overlap);
    let chars = 0;
    for (let i = from; i < next; i++) chars += len(i);
    while (from < next && chars + len(next) > maxSeg) {
      chars -= len(from);
      from += 1;
    }
    let end = next;
    chars += len(next);
    while (end + 1 < turns.length && chars + len(end + 1) <= maxSeg) {
      end += 1;
      chars += len(end);
    }
    const text = lines.slice(from, end + 1).join('\n');
    segments.push({ index: segments.length, fromTurn: from + 1, toTurn: end + 1, chars: text.length, text });
    prevFrom = from;
    prevEnd = end;
  }

  return {
    turns,
    speakers,
    people,
    entities,
    segments,
    refMap: {
      people: Object.fromEntries(people.map((p) => [p.ref, p.id])),
      entities: Object.fromEntries(entities.map((e) => [e.ref, e.id])),
    },
    stats: {
      turnCount: turns.length,
      speakerCount: speakers.length,
      chars: turns.reduce((s, t) => s + t.text.length, 0),
      segmentCount: segments.length,
      durationSec: totalDur > 0 ? totalDur : null,
    },
  };
}

/** Direct speaker labels, verified identities and explicitly listed attendees are meeting evidence. */
export function hasAttendanceEvidence(source: Pick<Stage0Result, 'turns' | 'speakers'> & Partial<Pick<Stage0Result, 'people'>>, name: string): boolean {
  if (!name) return false;
  if (source.speakers.some(s => s.label === name || (s.personId && source.people?.some(p => p.id === s.personId && [p.name, ...p.aliases].includes(name))))) return true;
  return source.turns.some(t => t.text.split(/[。；;\n]/u).some(line => {
    const marker = /(?:参会(?:人(?:员)?)?|出席(?:人(?:员)?)?|与会(?:人(?:员)?)?|主持人|发言人|记录人)[：:]\s*/u.exec(line);
    if (marker && line.slice(marker.index + marker[0].length).split(/[、,，与和\s]/u).includes(name)) return true;
    return line.includes('我是' + name) || line.includes('我叫' + name);
  }));
}
