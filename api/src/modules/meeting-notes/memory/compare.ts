import { backgroundLabels } from './continuity.js';
import type { Candidate } from './projection.js';
import { verifyPrediction, type Packet } from './understanding.js';

type Visible = Candidate & { closed: boolean; baseline: { status: string }[] };
type Group = { ids: string[]; turns: number[]; sources: number[]; packet: Packet };

// A neighbouring turn is context only. Select competitors before showing any model result.
export function competingTasks(items: Visible[]): Group | null {
  const eligible = items.filter(
    (x) =>
      !x.decisionReplaced &&
      !x.closed &&
      !x.baseline.length &&
      x.origin.some((l) => l.kind === 'source' && l.text.length >= 4),
  );
  for (const lead of eligible) {
    for (const n of lead.matchTurns ?? []) {
      const line = lead.current.find((l) => l.turn === n);
      if (!line) continue;
      const same = eligible.filter(
        (x) => x.matchTurns?.includes(n) && x.current.some((l) => l.turn === n && l.text === line.text),
      );
      if (same.length < 2 || same.length > 3) continue;
      const sources = same.map((x) => x.origin.find((l) => l.kind === 'source' && l.text.length >= 4)!);
      const excerpts = lead.current.filter((l) => l.turn === n || l.turn === n + 1);
      return {
        ids: same.map((x) => x.id),
        turns: excerpts.map((l) => l.turn),
        sources: sources.map((l) => l.turn),
        packet: {
          current: excerpts.map((l) => l.text),
          options: same.map((x, i) => ({
            project: null,
            source: sources[i].text,
            detail: [
              ...x.history
                .slice(-2)
                .reverse()
                .map((h) => '此前汇报 ' + h.quote.slice(0, 55)),
              ...(x.context ?? [])
                .filter((c) => c.kind !== 'supersedes')
                .slice(-1)
                .map((c) => '背景·' + backgroundLabels[c.kind] + ' ' + c.quote.slice(0, 65)),
              x.decision && '决策 ' + x.decision,
              '任务 ' + x.action,
            ]
              .filter(Boolean)
              .join(' ｜ ')
              .slice(0, 180),
          })),
        },
      };
    }
  }
  return null;
}
export function compareReading(group: Group, answer: unknown) {
  const p = verifyPrediction(group.packet, answer);
  const unsure = { change: 'uncertain' } as const;
  if (!p?.target) return p?.change === 'unrelated' ? { change: 'unrelated' } : unsure;
  const i = p.target - 1;
  // Do not let a nearby reply or a common phrase shared by multiple tickets serve as the sole proof.
  if (
    !group.packet.current[0].includes(p.current) ||
    group.packet.options.filter((x) => x.source.includes(p.origin)).length !== 1
  )
    return unsure;
  return {
    change: p.change,
    commitmentId: group.ids[i],
    origin: { turn: group.sources[i], quote: p.origin },
    report: { turn: group.turns[0], quote: p.current },
    next: p.next.length >= 4 && group.packet.current.some((t) => t.includes(p.next)) ? p.next : null,
  };
}
