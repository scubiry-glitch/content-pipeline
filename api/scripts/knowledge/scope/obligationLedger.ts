import { meetingFamilies } from '../../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import { sourceActions, type WorkInput } from '../../../src/modules/meeting-notes/scope/stageWork.js';

type Change = {
  workspace: string;
  origin: string;
  meeting: string;
  key: string;
  quote: string;
  kind: 'progresses' | 'completes' | 'cancels';
  id: string;
  at: string;
  created?: string;
};
export type ObligationInput = WorkInput & {
  days: ReadonlyMap<string, string>;
  runs: ReadonlyMap<string, string>;
  written: ReadonlyMap<string, string>;
  changes: Change[];
};
const compact = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
const before = (t: string | undefined, end: string | undefined) => !!(end && t && t <= end);
const day = (s: string | undefined) =>
  !!s &&
  /^\d{4}-\d{2}-\d{2}$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s;

// A card identifies a commitment. A change to that commitment need not imply a common project.
export function obligations(input: ObligationInput, first: boolean) {
  const { workspace, days, runs, written } = input;
  if (!workspace) throw Error('workspace required');
  const docs = input.docs
    .filter((d) => d.workspace === workspace)
    .map((d) => ({ ...d, text: d.text.replace(/<!--[\s\S]*?-->/g, ' ') }));
  const families = meetingFamilies(
    docs,
    new Map(docs.flatMap((d) => (d.family ? [[d.id, d.family] as const] : []))),
  );
  const meetings = new Map(docs.map((d) => [d.id, d]));
  if (meetings.size !== docs.length) throw Error('duplicate meeting');
  const visible = (id: string, at?: string) => !first || before(meetings.get(id)?.when, at);
  const own = new Set<string>(),
    owners = new Set<string>();
  const available = (id: string, key: string, at?: string) =>
    visible(id, at) && (!first || before(written.get(key), at));
  const origins = docs.flatMap((d) =>
    sourceActions(d)
      .filter((f) => f.kind === 'mn.commitment')
      .map((f) => {
        if (available(d.id, f.key, runs.get(d.id))) {
          own.add(d.id);
          if (f.actor) owners.add(d.id);
        }
        return { doc: d, f };
      }),
  );
  const cards = origins.flatMap(({ doc, f }) => {
    const prior = days.get(doc.id);
    if (!day(prior)) return [];
    const updates = input.changes.filter((e) => {
      const d = meetings.get(e.meeting),
        date = days.get(e.meeting);
      return (
        e.workspace === workspace &&
        e.origin === doc.id &&
        e.key === f.key &&
        e.id &&
        d &&
        families.get(d.id) !== families.get(doc.id) &&
        day(date) &&
        date! > prior!
      );
    });
    const evidence: Change[] = [];
    for (const meeting of new Set(updates.map((e) => e.meeting))) {
      const at = runs.get(meeting);
      if (!visible(meeting, at) || !available(doc.id, f.key, at)) continue;
      const known = updates.filter((e) => !first || (visible(e.meeting, at) && before(e.at, at)));
      const current = known.filter((e) => e.meeting === meeting);
      const e = current[0];
      if (!e || e.kind === 'cancels' || new Set(current.map((t) => t.kind)).size !== 1) continue;
      // A terminal report cannot be followed by another update without a recorded reopening.
      if (
        known.some(
          (t) =>
            t.meeting !== meeting && t.kind !== 'progresses' && days.get(t.meeting)! <= days.get(meeting)!,
        )
      )
        continue;
      const body = compact(meetings.get(meeting)!.text);
      const proof = current.find(
        (t) => t.quote && compact(t.quote).length >= 6 && body.includes(compact(t.quote)),
      );
      if (proof) evidence.push(proof);
    }
    if (!evidence.length) return [];
    return [
      {
        origin: doc.id,
        key: f.key,
        quote: f.quote,
        actor: f.actor,
        targets: evidence.map((e) => e.meeting),
        evidence,
      },
    ];
  });
  return { cards, actions: own.size, owners: owners.size };
}
