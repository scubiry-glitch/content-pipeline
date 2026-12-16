import {
  prepareIntake,
  retrieveIntake,
  type IntakeCohort,
} from '../../src/modules/meeting-notes/scope/intakeRetrieval.js';
import { relationRecall } from './meeting-relation-recall.js';
import type { EvolutionInput } from '../../src/modules/meeting-notes/scope/evolutionGraph.js';
import { freezeStack, type Proposal } from './meeting-stack.js';

import type { SuggestDb } from '../../src/modules/meeting-notes/scope/suggestRepository.js';
import { deriveUploadTitle } from '../../src/modules/meeting-notes/ingest/uploadTitle.js';
export async function readIntakeSources(db: SuggestDb, workspace: string, ids: string[]) {
  const result = new Map<string, { title: string; text: string }>();
  if (!workspace || !ids.length) return result;
  const { rows } = await db.query(
    `SELECT a.id,a.metadata->>'originalTitle' AS original,a.metadata->>'filename' AS filename,a.content AS text
 FROM assets a WHERE a.workspace_id=$1 AND a.id=ANY($2::text[]) AND a.is_deleted IS NOT TRUE
 AND a.is_hidden IS NOT TRUE AND a.metadata->>'archived' IS DISTINCT FROM 'true'
 AND a.confidentiality IN ('public','internal')`,
    [workspace, ids],
  );
  for (const r of rows)
    result.set(r.id, {
      title: r.original?.trim() || deriveUploadTitle(r.filename ?? ''),
      text: r.text ?? '',
    });
  return result;
}

export async function intakeRetrievalStudy(
  input: IntakeCohort,
  base: Record<'first' | 'back', Proposal[]>,
  encode: Parameters<typeof prepareIntake>[1],
  graph?: EvolutionInput,
) {
  const index = await prepareIntake(input, encode);
  const grade = { ...input, roots: new Set<string>() };
  function pass(first: boolean, evidence = input) {
    const rows = retrieveIntake(evidence, index, first);
    const score = (method: Exclude<keyof (typeof rows)[number], 'meeting' | 'witnesses' | 'history'>) => {
      const labels = rows.flatMap((row) => row[method].map((scope) => ({ meeting: row.meeting, scope })));
      const f = freezeStack(
        grade,
        [
          { name: 'baseline', rows: base[first ? 'first' : 'back'] },
          { name: method, rows: labels },
        ],
        first,
      );
      return { alone: f.score(f.admitted[1]), gain: f.score(f.frozen[1].gain), total: f.score(f.kept) };
    };
    // The withheld reference is used only after retrieval and source selection.
    const { refs } = freezeStack(grade, [], first);
    const history = { known: 0, one: 0, two: 0 };
    for (const r of rows) {
      const projects = new Set(
        refs.filter((t) => t.meetingId === r.meeting && t.kind === 'project').map((t) => t.scopeId),
      );
      if (projects.size !== 1) continue;
      history.known++;
      const n = r.history.filter((id) => projects.has(id)).length;
      if (n >= 1) history.one++;
      if (n >= 2) history.two++;
    }
    return {
      history,
      overlap: score('overlap'),
      mutual: rows.filter((r) => r.witnesses.length).length,
      body: score('body'),
      heading: score('heading'),
      focus: score('focus'),
      reciprocal: score('reciprocal'),
      independent: score('independent'),
      corroborated: score('corroborated'),
      agreement: score('agreement'),
      distinct: score('distinct'),
    };
  }
  // Counterfactual only. Reveal the ultimate labels of earlier sources at
  // their ingestion, keeping the original directory clock and target holdout.
  const when = new Map(index.rows.map((r) => [r.id, r.when]));
  const immediate = pass(true, {
    ...input,
    refs: input.refs.map((r) => ({ ...r, boundAt: when.get(r.meetingId) })),
  });
  return {
    relations: graph ? await relationRecall(input, index, graph, encode) : undefined,
    immediate: { history: immediate.history, body: immediate.body.gain, agreement: immediate.agreement.gain },
    total: index.rows.length,
    titled: index.rows.filter((d) => d.title.length > 0).length,
    first: pass(true),
    back: pass(false),
  };
}
