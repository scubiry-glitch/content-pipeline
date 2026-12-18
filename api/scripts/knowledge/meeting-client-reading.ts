import { classificationIdentity } from '../../src/modules/meeting-notes/scope/classificationIdentity.js';
import type { DeliveryScope } from '../../src/modules/meeting-notes/scope/deliveryGrowth.js';
import { generic, mentionIndex } from '../../src/modules/meeting-notes/scope/scopeEvidence.js';
import { eligibleSubject } from '../../src/modules/meeting-notes/scope/scopeDiscovery.js';
import { meetingHeading } from '../../src/modules/meeting-notes/scope/subjectGrowth.js';
import { veto } from '../../src/modules/meeting-notes/scope/projectProof.js';
import type { GapEvidence } from './meeting-project-gaps.js';
import type { freezeStack } from './meeting-stack.js';

type Input = Parameters<typeof freezeStack>[0];
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();
const counts = () => ({ meetings: 0, hit: 0, different: 0, unknown: 0, veto: 0 });

// A controlled comparison of the existing primary-name test only. Use
// the same original heading, run and catalog for all alternatives.
export function compareClientReading(
  workspace: string,
  docs: Input['docs'],
  catalog: Input['catalog'],
  first: boolean,
  evidence: GapEvidence,
  speech: ReadonlyMap<string, string>,
) {
  const { registry, intake } = evidence;
  const trials = docs.flatMap((d) => {
    if (!intake || !workspace || registry?.workspace !== workspace || d.workspace !== workspace || !d.when)
      return [];
    const runs = evidence.runs.filter(
      (r) => r.workspace === workspace && r.meeting === d.id && (first ? r.first : r.last),
    );
    const [r] = runs;
    if (runs.length !== 1 || !r.runId || !r.at || r.at < d.when) return [];
    const heading = norm(meetingHeading(intake.titles.get(d.id) ?? ''));
    if (!heading || veto.test(heading)) return [];
    const text = evidence.texts.get(d.id)?.text;
    if (!text) return [];
    const entries = catalog.filter(
      (s) => s.workspace === workspace && (!first || (s.createdAt && s.createdAt < d.when)),
    );
    const resolve = classificationIdentity(entries, {
      ...registry,
      manualProjects: new Map(),
      deny: new Set(),
      families: new Map(),
      cutoff: first ? d.when : undefined,
    });
    const agendas = (evidence.agendas ?? [])
      .filter(
        (g) =>
          g.meeting === d.id &&
          (!g.workspace || g.workspace === workspace) &&
          g.runId === r.runId &&
          g.at >= d.when &&
          g.at <= r.at,
      )
      .map((g) => g.title);
    // PostgreSQL left(content,16384) counts Unicode characters, not UTF-16 units.
    const prefix = Array.from(text).slice(0, 16384).join('');
    const short = mentionIndex(heading, prefix, agendas);
    const full = prefix === text ? short : mentionIndex(heading, text, agendas);
    const spoken = mentionIndex(heading, speech.get(d.id) ?? '', agendas);
    const claims = entries.flatMap((s: Input['catalog'][number] & DeliveryScope) => {
      if (
        s.kind !== 'client' ||
        s.classificationOrigin ||
        s.deliveryOrigin ||
        s.status !== 'active' ||
        resolve('client', s.name, d.id)?.id !== s.id
      )
        return [];
      const key = norm(s.name);
      if (generic.test(key) || !eligibleSubject(key, full.body)) return [];
      const title = full.headingTokens.has(key);
      const agenda = full.titles.some((t) => t.includes(key));
      const before = short.client(key, title, agenda);
      const after = full.client(key, title, agenda);
      if (!before && !after) return [];
      const described = !!s.description?.trim();
      const heard = after && spoken.client(key, title, agenda);
      const supported =
        heard &&
        (evidence.teams?.grounded?.[first ? 'first' : 'back'].get(d.id) ?? []).some(
          (p) => p.at === r.at && p.quote.includes(key) && p.statement.includes(key),
        );
      return [
        {
          id: s.id,
          speech: heard,
          action: supported,
          preview: before && described,
          full: after && described,
          noDescription: before,
          both: after,
          withoutAgenda: full.client(key, title, false),
        },
      ];
    });
    return [{ meeting: d.id, claims }];
  });
  return (frozen: ReadonlyMap<string, unknown>, refs: Input['refs'], deny: Input['deny']) => {
    const out = {
      preview: counts(),
      full: counts(),
      noDescription: counts(),
      both: counts(),
      speech: counts(),
      action: counts(),
      withoutAgenda: counts(),
    };
    for (const t of trials) {
      if (frozen.has(t.meeting)) continue;
      const truth = refs.filter((r) => r.meetingId === t.meeting && r.kind === 'client');
      for (const arm of [
        'preview',
        'full',
        'noDescription',
        'both',
        'speech',
        'action',
        'withoutAgenda',
      ] as const) {
        const choices = t.claims.filter((c) => c[arm]);
        if (choices.length) out[arm].meetings++;
        for (const { id } of choices)
          out[arm][
            deny.has(t.meeting + ':' + id)
              ? 'veto'
              : !truth.length
                ? 'unknown'
                : truth.some((r) => r.scopeId === id)
                  ? 'hit'
                  : 'different'
          ]++;
      }
    }
    return out;
  };
}
