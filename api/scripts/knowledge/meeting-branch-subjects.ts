import {
  branchSubjects,
  compareEndpoints,
  type SubjectInput,
} from '../../src/modules/meeting-notes/scope/branchSubjects.js';
import { storyLogic } from '../../src/modules/meeting-notes/scope/storyLogic.js';
import type { EvolutionInput, EvolutionPath } from '../../src/modules/meeting-notes/scope/evolutionGraph.js';
import type { SuggestDb } from '../../src/modules/meeting-notes/scope/suggestRepository.js';
import { freezeStack, type Proposal } from './meeting-stack.js';

export { readReservations } from '../../src/modules/meeting-notes/scope/deliveryGrowth.js';

export async function readAbout(
  db: SuggestDb,
  workspace: string,
  ids: string[],
): Promise<NonNullable<SubjectInput['about']>> {
  if (!workspace || !ids.length) return [];
  const { rows } = await db.query(
    `SELECT r.workspace_id::text AS workspace,a.id AS meeting,
 r.src_type||':'||r.src_id::text AS key,r.dst_id::text AS entity,r.evidence,
 to_char(greatest(r.created_at,r.updated_at) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
 FROM mn_relations r JOIN assets a ON a.workspace_id=$1 AND a.id=r.meeting_id::text
 WHERE r.workspace_id=$1 AND a.id=ANY($2::text[]) AND r.status='active' AND r.rel='about'
 AND r.layer='L1' AND r.dst_type='content.entity' AND r.src_type IN ('mn.decision','mn.commitment')
 AND a.is_hidden IS NOT TRUE AND a.is_deleted IS NOT TRUE AND a.metadata->>'archived' IS DISTINCT FROM 'true'
 AND a.confidentiality IN ('public','internal') ORDER BY r.id`,
    [workspace, ids],
  );
  return rows.flatMap(({ evidence, ...row }) => {
    if (!Array.isArray(evidence) || typeof evidence[0]?.quote !== 'string') return [];
    return [{ ...row, quote: evidence[0].quote, turns: evidence.map((x) => x?.turn) }];
  });
}

export function branchStudy(
  input: SubjectInput,
  graph: EvolutionInput,
  base: Record<'first' | 'back', Proposal[]>,
  refs: Parameters<typeof freezeStack>[0]['refs'],
) {
  if (graph.workspace !== input.workspace) throw Error('workspace mismatch');
  const r = branchSubjects(input);
  const logic = storyLogic(graph);
  const compare = (paths: EvolutionPath[]) => compareEndpoints(r.evidence, paths);
  const junction = (groups: typeof logic.forks) =>
    compare(logic.basis.filter((p) => groups.some((g) => g.edges.includes(p.ids[0]))));
  const paths = {
    basis: compare(logic.basis),
    forks: junction(logic.forks),
    joins: junction(logic.joins),
    replacements: compare(logic.replacements),
    // For contested decisions compare with the decision itself, not with its tension node.
    afterDissent: compare(
      logic.afterDissent.map((p) => ({
        ...p,
        end: graph.edges.find((e) => e.workspace === input.workspace && e.id === p.ids[0])!.to,
      })),
    ),
  };
  function grade() {
    return {
      workspace: input.workspace,
      docs: input.docs,
      catalog: input.catalog,
      deny: input.deny,
      roots: new Set<string>(),
      refs,
    };
  }
  // Optimistic limits, never proposals. A locatable action need not have a named
  // deliverable and a typed fact need not imply that the organization is involved.
  function opportunity(pass: 'first' | 'back') {
    const f = freezeStack(grade(), [{ name: 'baseline', rows: base[pass] }], pass === 'first');
    const actions = r.reachable[pass];
    const possible = new Set([...f.kept.keys(), ...actions]);
    const typed = r.evidence
      .filter((e) => {
        const cutoff = input.runs.get(e.meeting);
        return (
          pass === 'back' ||
          (cutoff && e.when && e.when <= cutoff && e.fact.createdAt && e.fact.createdAt <= cutoff)
        );
      })
      .map((e) => e.meeting);
    return {
      baseline: f.score(f.kept),
      action: actions.size,
      withAction: possible.size,
      withEither: new Set([...possible, ...typed]).size,
    };
  }
  function score(pass: 'first' | 'back') {
    const trial = (rows: Proposal[]) => {
      const f = freezeStack(
        grade(),
        [
          { name: 'baseline', rows: base[pass] },
          { name: 'subjects', rows },
        ],
        pass === 'first',
      );
      // Compare new names to later exact identities after selection. These remain novel in the first score.
      const later = { hit: 0, conflict: 0, unknown: 0, unresolved: 0 };
      const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();
      for (const [meeting, picks] of f.frozen[1].gain) {
        for (const p of picks) {
          if (!p.novel || p.kind !== 'client') continue;
          const matches = [...f.active.values()].filter(
            (s) => s.kind === p.kind && p.id === 'new:client:' + norm(s.name),
          );
          if (matches.length !== 1) {
            later.unresolved++;
            continue;
          }
          const expected = f.refs.filter((r) => r.kind === p.kind && r.meetingId === meeting);
          if (!expected.length) later.unknown++;
          else if (expected.some((r) => r.scopeId === matches[0].id)) later.hit++;
          else later.conflict++;
        }
      }
      return {
        standalone: f.score(f.admitted[1]),
        gain: f.score(f.frozen[1].gain),
        total: f.score(f.kept),
        later,
      };
    };
    const { mention, near, action, direct, linked, combined } = r[pass];
    return {
      mention: trial(mention),
      near: trial(near),
      action: trial(action),
      direct: trial(direct),
      linked: trial(linked),
      combined: trial(combined),
      actor: trial(r[pass].actor),
      repeatedActor: trial(r[pass].repeatedActor),
      repeatedObject: trial(r[pass].repeatedObject),
      repeatedBoth: trial(r[pass].repeatedBoth),
    };
  }
  return {
    total: input.docs.filter((d) => d.workspace === input.workspace).length,
    grounded: new Set(r.evidence.map((e) => e.meeting)).size,
    paths,
    opportunity: { first: opportunity('first'), back: opportunity('back') },
    first: score('first'),
    back: score('back'),
  };
}
