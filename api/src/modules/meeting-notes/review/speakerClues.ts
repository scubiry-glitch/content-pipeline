import { checkMentions } from './speakerRounds.js';
import { dialogueClues, signedAccount } from './speakerDialogue.js';
import { looksLikeFullName } from '../parse/nameNormalize.js';
import type { readIdentitySource } from './identitySource.js';
import { key, turnsFor } from './speakerRetrieval.js';

type Attendance = {
  source_id?: string;
  canonical_name?: string;
  aliases?: string[];
  confirmed_person_id?: string;
  evidence?: { sourceHash?: string; personId?: string; lines?: number[] };
};
export type SpeakerClue = {
  name: string;
  personId?: string;
  kind: 'handoff' | 'attendance' | 'dialogue';
  reason?: string;
  related?: { name: string; meetingId: string; title: string; line: number; text: string; term: string };
  quotes: { line: number; text: string; target: boolean }[];
};

// 仅展示已有出席记录的出处和相邻点名，不据此确认整条声道。
export function speakerClues(
  doc: ReturnType<typeof readIdentitySource>,
  label: string,
  id: string,
  rows: Attendance[],
  showAccountHint = false,
) {
  const turns = turnsFor(doc, label);
  const isTarget = (t: { speaker: string }) => key(t.speaker) === key(label);
  const quotes = turns.map((t) => ({ line: t.line, text: t.text.slice(0, 220), target: isTarget(t) }));
  const clues: SpeakerClue[] = [];
  for (const row of rows) {
    const e = row.evidence;
    if (
      row.source_id !== id ||
      !row.canonical_name ||
      !row.confirmed_person_id ||
      e?.personId !== row.confirmed_person_id ||
      e.sourceHash !== doc.hash ||
      !Array.isArray(e.lines)
    )
      continue;
    const lines = new Set(e.lines);
    const cited = quotes.filter((q) => lines.has(q.line));
    if (!cited.some((q) => q.target)) continue;
    const name = row.canonical_name;
    const addresses = [name, ...(row.aliases ?? []), ...(name.length === 3 ? [name.slice(1)] : [])].filter(
      (n) => n.length >= 2,
    );
    if (
      turns.some(
        (t) =>
          isTarget(t) &&
          addresses.some((n) =>
            t.text
              .split(n)
              .slice(1)
              .some((rest) => /^[，, ]*(?:你|您|来讲|先说|那边|他们|她们)/.test(rest)),
          ),
      )
    )
      continue;
    clues.push({
      name: row.canonical_name,
      personId: row.confirmed_person_id,
      kind: 'attendance',
      quotes: cited.slice(0, 6),
    });
  }
  for (let i = 1; i < turns.length; i++) {
    const reply = quotes[i],
      call = quotes[i - 1];
    if (
      !reply.target ||
      call.target ||
      reply.line - call.line > 5 ||
      reply.text.replace(/[^\p{L}\d]/gu, '').length < 5
    )
      continue;
    const match =
      /(?:^|[，。！？,!?])\s*([\u4e00-\u9fa5]{2,3})[，,]\s*(?:那|要不|接下来)?你(?:来|先|说|讲|看|负责|训练|介绍|确认|觉得|能|把|这边|那边|准备|打算|做|考虑)/u.exec(
        turns[i - 1].text,
      );
    if (
      !match ||
      !looksLikeFullName(match[1]) ||
      !call.text.includes(match[1]) ||
      clues.some((c) => c.name === match[1])
    )
      continue;
    clues.push({ name: match[1], kind: 'handoff', quotes: [call, reply] });
  }
  const { full, addresses, hasAlias } = signedAccount(label);
  const conflict = addresses.length && checkMentions(turns.filter(isTarget), [addresses]).blocked.size;
  for (const c of dialogueClues(turns, label))
    if (!(conflict && c.name === full) && !clues.some((existing) => existing.name === c.name)) clues.push(c);
  // 仅供复核弹窗检索，不作为模型点名证据。
  if (showAccountHint && !conflict && !clues.length) {
    const quote = quotes.find((q) => q.target && q.text.trim());
    if (quote && hasAlias && addresses.length)
      clues.push({
        name: full,
        kind: 'dialogue',
        reason: '仅账号署名，未核实使用人，请核对后再新建',
        quotes: [quote],
      });
  }
  return clues;
}
