import { labelledSpeech } from '../../src/modules/meeting-notes/scope/activityTurns.js';
import type { Stage0Turn } from '../../src/modules/meeting-notes/runs/staged/stage0.js';
import {
  stagePartyDirectory,
  type PartyRegistry,
} from '../../src/modules/meeting-notes/scope/classificationIdentity.js';
import { tokenized } from '../../src/modules/meeting-notes/scope/projectAgenda.js';
import { veto } from '../../src/modules/meeting-notes/scope/projectProof.js';
import { eligibleSubject } from '../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import type { freezeStack } from './meeting-stack.js';

type Input = Parameters<typeof freezeStack>[0];
type Example = {
  id: string;
  when: string;
  at: string;
  subjects: { name: string; entity: string; quote: string }[];
};
type Sample = { example?: Example };
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();
const compact = (s: string) => norm(s).replace(/[\p{P}\p{S}\s]/gu, '');
const counts = () => ({
  meetings: 0,
  links: 0,
  confirmedSubject: 0,
  confirmedMissing: 0,
  missing: 0,
  stale: 0,
  hierarchy: 0,
  conflict: 0,
  hit: 0,
  different: 0,
  unknown: 0,
  veto: 0,
});
type Arm = 'mentioned' | 'single' | 'exchange' | 'self';
type Pick = {
  target: string;
  sources: string[];
  identity: ReturnType<ReturnType<typeof stagePartyDirectory>>;
  confirmed: boolean;
  arms: Arm[];
};

// Each source is an independent earliest upload, already filtered by workspace.
// Do not consult this meeting's Stage subjects to decide which names to test.
export function spokenParties(
  workspace: string,
  rows: Sample[],
  turns: ReadonlyMap<string, Stage0Turn[]>,
  catalog: Input['catalog'],
  registry: PartyRegistry,
  first: boolean,
) {
  const picks: Pick[] = [];
  const records = rows.flatMap((r) => r.example ?? []);
  const eligible = new Set(
    records.flatMap((s) =>
      s.subjects.filter(
        ({ name, quote }) =>
          eligibleSubject(name, quote, quote) && !veto.test(quote) && tokenized(quote).has(name),
      ),
    ),
  );
  for (const target of records) {
    const prior = records.filter(
      (s) => s.id !== target.id && (!first || (s.when < target.when && s.at < target.at)),
    );
    const witnesses = new Map<string, { entity: string; meeting: string; quote: string }[]>();
    for (const source of prior)
      for (const subject of source.subjects) {
        if (!eligible.has(subject)) continue;
        const { name, entity, quote } = subject;
        const items = witnesses.get(name) ?? [];
        items.push({ entity, meeting: source.id, quote: compact(quote) });
        witnesses.set(name, items);
      }
    const directory = stagePartyDirectory(workspace, catalog, registry, first ? target.when : undefined);
    const speech = (turns.get(target.id) ?? [])
      .flatMap(labelledSpeech)
      .filter((t) => !veto.test(t.text))
      .map((t) => ({ ...t, text: norm(t.text) }));
    for (const [name, sources] of witnesses) {
      const entity = sources[0].entity;
      if (sources.some((s) => s.entity !== entity)) continue;
      const seen = new Set<string>();
      const anchors = new Set<number>();
      const lines = speech.filter((t) => {
        if (!t.text.includes(name) || !tokenized(t.text).has(name)) return false;
        const key = compact(t.text);
        if (
          key.length < compact(name).length + 4 ||
          anchors.has(t.n) ||
          seen.has(key) ||
          sources.some((s) => s.quote.includes(key) || key.includes(s.quote))
        )
          return false;
        anchors.add(t.n);
        seen.add(key);
        return true;
      });
      if (!lines.length) continue;
      // Equal exposure: use the first three distinct named turns on both sides.
      const arms: Arm[] = ['mentioned'];
      if (lines.length >= 3) {
        const sample = lines.slice(0, 3);
        const speakers = new Set(sample.map((l) => l.speaker));
        arms.push(speakers.size > 1 ? 'exchange' : 'single');
        if (speakers.size > 1 && sample.some((l) => l.text.includes('我们' + name))) arms.push('self');
      }
      picks.push({
        target: target.id,
        sources: [...new Set(sources.map((s) => s.meeting))],
        identity: directory('client', name, entity, target.id),
        arms,
        confirmed: target.subjects.some((s) => s.entity === entity && s.name === name),
      });
    }
  }
  return (covered: ReadonlyMap<string, unknown>, refs: Input['refs'], deny: Input['deny']) => {
    const result = { mentioned: counts(), single: counts(), exchange: counts(), self: counts() };
    const seen = new Set<string>();
    for (const p of picks) {
      if (covered.has(p.target)) continue;
      for (const arm of p.arms) {
        const count = result[arm],
          key = arm + ':' + p.target;
        if (!seen.has(key)) count.meetings++;
        seen.add(key);
        count.links++;
        if (p.confirmed) count.confirmedSubject++;
        const identity = p.identity;
        if (p.confirmed && identity.state === 'missing') count.confirmedMissing++;
        if (identity.state !== 'canonical' && identity.state !== 'alias') {
          count[identity.state]++;
          continue;
        }
        const denied = (m: string) => deny.has(m + ':' + identity.id);
        if (denied(p.target) || p.sources.every(denied)) {
          count.veto++;
          continue;
        }
        const actual = refs.filter(
          (r) => r.meetingId === p.target && r.kind === 'client' && !deny.has(p.target + ':' + r.scopeId),
        );
        count[
          !actual.length ? 'unknown' : actual.some((r) => r.scopeId === identity.id) ? 'hit' : 'different'
        ]++;
      }
    }
    return result;
  };
}
