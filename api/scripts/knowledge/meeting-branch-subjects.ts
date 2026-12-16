import {
  branchSubjects,
  compareEndpoints,
  type SubjectInput,
} from '../../src/modules/meeting-notes/scope/branchSubjects.js';
import { storyLogic } from '../../src/modules/meeting-notes/scope/storyLogic.js';
import type { EvolutionInput, EvolutionPath } from '../../src/modules/meeting-notes/scope/evolutionGraph.js';
import type { SuggestDb } from '../../src/modules/meeting-notes/scope/suggestRepository.js';
import { freezeStack, type Proposal } from './meeting-stack.js';

export async function readReservations(
  db: SuggestDb,
  workspace: string,
): Promise<SubjectInput['reservations']> {
  if (!workspace) throw Error('workspace required');
  const { rows } = await db.query(
    `WITH entries AS (
 SELECT e.id,e.name,CASE WHEN e.state='confirmed' AND left(e.external_key,9)='mn_scope:'
 THEN substr(e.external_key,10) END AS owner
 FROM kernel_registry_entries e WHERE e.workspace_id=$1 AND e.kind='scope' AND e.state IN ('merged','rejected','confirmed')
 )
 SELECT name,owner FROM entries
 UNION SELECT a.alias,e.owner FROM kernel_registry_aliases a JOIN entries e ON e.id=a.entry_id WHERE a.workspace_id=$1
 UNION SELECT unnest(array_prepend(canonical_name,aliases)),NULL FROM mn_people
 WHERE workspace_id=$1 AND metadata->>'is_person' IS DISTINCT FROM 'false'
 AND coalesce(metadata->>'person_kind','person')='person'`,
    [workspace],
  );
  return rows.filter((x) => x.name);
}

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
  function score(pass: 'first' | 'back') {
    const grade = {
      workspace: input.workspace,
      docs: input.docs,
      catalog: input.catalog,
      deny: input.deny,
      roots: new Set<string>(),
      refs,
    };
    const trial = (rows: Proposal[]) => {
      const f = freezeStack(
        grade,
        [
          { name: 'baseline', rows: base[pass] },
          { name: 'subjects', rows },
        ],
        pass === 'first',
      );
      return { standalone: f.score(f.admitted[1]), gain: f.score(f.frozen[1].gain), total: f.score(f.kept) };
    };
    const { mention, near, action, direct, linked, combined } = r[pass];
    return {
      mention: trial(mention),
      near: trial(near),
      action: trial(action),
      direct: trial(direct),
      linked: trial(linked),
      combined: trial(combined),
    };
  }
  return {
    total: input.docs.filter((d) => d.workspace === input.workspace).length,
    grounded: new Set(r.evidence.map((e) => e.meeting)).size,
    paths,
    first: score('first'),
    back: score('back'),
  };
}
