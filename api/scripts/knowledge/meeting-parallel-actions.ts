import { parallelActions, type ActionSample } from '../../src/modules/meeting-notes/scope/parallelActions.js';
import { evolutionGraph, type EvolutionInput } from '../../src/modules/meeting-notes/scope/evolutionGraph.js';
import { sourceActions, type WorkDoc } from '../../src/modules/meeting-notes/scope/stageWork.js';
import {
  sourceLocator,
  type readActionAnchors,
} from '../../src/modules/meeting-notes/scope/actionSources.js';
import type { SuggestDb } from '../../src/modules/meeting-notes/scope/suggestRepository.js';
import { freezeStack, type Proposal } from './meeting-stack.js';

type RecordRow = {
  workspace: string;
  meeting: string;
  first: boolean;
  last: boolean;
  at: string;
  outcome: string;
  candidates: number;
  logic?: unknown;
};
type Trial = Omit<EvolutionInput, 'docs'> &
  Pick<Parameters<typeof freezeStack>[0], 'catalog' | 'deny' | 'refs'> & {
    docs: (WorkDoc & { day: string })[];
    records: RecordRow[];
    base: Record<'first' | 'back', Proposal[]>;
    isolated: Proposal[];
    isolatedFirst?: Proposal[];
  };
export async function readAlignmentRuns(db: SuggestDb, ws: string, ids: string[]): Promise<RecordRow[]> {
  if (!ws || !ids.length) return [];
  return (
    await db.query(
      `WITH history AS (
 SELECT r.workspace_id::text AS workspace,a.id AS meeting,r.metadata#>'{staged,stage2}' AS s,
 to_char(r.finished_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at,
 row_number() OVER(PARTITION BY a.id ORDER BY r.finished_at,r.id)=1 AS first,
 row_number() OVER(PARTITION BY a.id ORDER BY r.finished_at DESC,r.id DESC)=1 AS last
 FROM mn_runs r JOIN assets a ON r.scope_id::text=a.id AND a.workspace_id=$1
 WHERE r.workspace_id=$1 AND r.module='mn' AND r.state='succeeded' AND r.scope_kind='meeting'
 AND a.id=ANY($2::text[]) AND a.is_hidden IS NOT TRUE AND a.is_deleted IS NOT TRUE
 AND a.confidentiality IN ('public','internal') AND a.metadata->>'archived' IS DISTINCT FROM 'true'
 AND r.finished_at>=a.created_at)
 SELECT workspace,meeting,at,first,last,coalesce((s->>'candidates')::int,0) AS candidates,
 CASE WHEN s->>'promptVersion'='stage2@v2' AND NOT (s?'error') AND s->'errors'='[]'::jsonb
 AND s->>'skipped' IS NULL AND jsonb_typeof(s->'logic')='array' THEN s->'logic' END AS logic,
 CASE WHEN s IS NULL OR jsonb_typeof(s)<>'object' THEN 'missingStage'
 WHEN s?'error' OR s->'errors'->>0 IS NOT NULL THEN 'failed'
 WHEN s->>'skipped' IS NOT NULL THEN 'skipped'
 WHEN (s->>'active')::int>0 THEN 'active'
 WHEN (s->>'proposed')::int>0 THEN 'proposed'
 WHEN (s->>'candidates')::int=0 THEN 'empty'
 WHEN (s->>'droppedItems')::int>0 THEN 'dropped'
 WHEN (s->>'calls')::int>0 THEN 'abstain' ELSE 'unknown' END AS outcome
 FROM history WHERE first OR last`,
      [ws, ids],
    )
  ).rows;
}

export async function actionVectors(
  ws: string,
  docs: WorkDoc[],
  anchors: Awaited<ReturnType<typeof readActionAnchors>>,
  encode: (texts: string[]) => Promise<number[][][]>,
) {
  if (!ws) throw Error('workspace required');
  const byKey = new Map(
    anchors.filter((a) => a.workspace === ws).map((a) => [JSON.stringify([a.meeting, a.key]), a]),
  );
  const clean = docs
    .filter((d) => d.workspace === ws)
    .flatMap((d) => {
      const locate = sourceLocator(d.text);
      return sourceActions(d).flatMap((f) => {
        const a = byKey.get(JSON.stringify([d.id, f.key]));
        const pos = a && locate(f.quote, a.turns);
        if (!a?.at || !pos) return [];
        return [
          {
            workspace: ws,
            meeting: d.id,
            turn: pos.turn,
            at: a.at,
            key: f.key,
            quote: f.quote,
            claim: f.claim,
            actor: f.actor,
          },
        ];
      });
    });
  if (!clean.length) return [];
  const raw = await encode(clean.map((a) => a.claim + '。' + a.quote));
  if (raw.length !== clean.length || raw.some((v) => !v[0]?.length)) throw Error('missing embedding');
  return clean.map((a, i) => ({ ...a, vector: raw[i][0] }));
}

export function parallelStudy(input: Trial, actions: (ActionSample & { actor?: string })[]) {
  const { workspace } = input;
  const docs = input.docs.filter((d) => d.workspace === workspace);
  const candidates = parallelActions(input, actions);
  const data = { ...input, roots: new Set<string>() };
  const blind = { ...data, refs: [] };
  const byId = new Map(docs.map((d) => [d.id, d]));
  const items = actions.filter((a) => a.workspace === workspace && byId.has(a.meeting));
  const actors = new Map(items.map((a) => [a.key, a.actor]));
  const { refs } = freezeStack(data, [], false);
  const truth = (id: string) =>
    new Set(refs.filter((r) => r.kind === 'project' && r.meetingId === id).map((r) => r.scopeId));
  function report(first: boolean) {
    const which = first ? 'first' : 'back';
    const valid = items.filter(
      (a) =>
        !first ||
        !!(
          a.at &&
          a.at <= (input.runs.get(a.meeting) ?? '') &&
          byId.get(a.meeting)!.when &&
          byId.get(a.meeting)!.when <= (input.runs.get(a.meeting) ?? '')
        ),
    );
    const base = { name: 'baseline', rows: input.base[which] };
    const prior = freezeStack(blind, [base], first);
    const isolated = first ? input.isolatedFirst ?? input.isolated : input.isolated;
    const single = freezeStack(blind, [{ name: 'single', rows: isolated }], first);
    const references = new Set<string>();
    const pair = (a: string, b: string) => JSON.stringify([a, b]);
    const contacts = new Map<string, Set<string>>();
    function add(id: string, other: string) {
      const s = contacts.get(id) ?? new Set<string>();
      s.add(other);
      contacts.set(id, s);
    }
    for (const p of evolutionGraph(input, first)) {
      if (p.ids.length !== 1) continue;
      if (p.relations[0] === 'reuses') {
        references.add(pair(p.meeting, p.prior));
        if (!first) references.add(pair(p.prior, p.meeting));
        continue;
      }
      add(p.meeting, p.prior);
      if (!first) add(p.prior, p.meeting);
    }
    const blank = docs.filter((d) => !prior.kept.has(d.id) && !contacts.has(d.id));
    const gaps = new Set(blank.map((d) => d.id));
    const runs = new Map(
      input.records
        .filter((r) => r.workspace === workspace && (first ? r.first : r.last))
        .map((r) => [r.meeting, r]),
    );
    function outcomes(rows: Trial['docs']) {
      const result: Record<string, number> = {};
      for (const d of rows) {
        const state = runs.get(d.id)?.outcome ?? 'missingRun';
        result[state] = (result[state] ?? 0) + 1;
      }
      return result;
    }
    function arm(count: number, requirePerson = false) {
      const rows: Proposal[] = [];
      const paired = { compared: 0, changed: 0, improved: 0, regressed: 0 };
      const agreement = { hit: 0, conflict: 0, unknown: 0, multiple: 0, missing: 0 };
      let targets = 0,
        novel = 0,
        linked = 0,
        same = 0;
      for (const link of candidates[which]) {
        const { meeting, pairs, competing } = link;
        if (count && (competing || pairs.length < count)) continue;
        if (
          requirePerson &&
          !pairs.some((p) => actors.get(p.current) && actors.get(p.current) === actors.get(p.previous))
        )
          continue;
        const source = count ? link.source : link.nearest;
        if (references.has(pair(meeting, source))) continue;
        targets++;
        if (gaps.has(meeting)) novel++;
        if (contacts.has(meeting)) linked++;
        if (contacts.get(meeting)?.has(source)) same++;
        const choice = single.kept.get(source)?.find((x) => x.kind === 'project' && !x.novel);
        if (choice && (!first || prior.kept.get(source)?.some((x) => x.id === choice.id)))
          rows.push({ meeting, scope: choice.id });
        // Diagnostic only: open archived identities after choosing the source.
        const other = truth(source),
          expected = truth(meeting);
        const alternative = truth(link.nearest);
        if (
          expected.size &&
          other.size === 1 &&
          alternative.size === 1 &&
          !references.has(pair(meeting, link.nearest))
        ) {
          paired.compared++;
          if (source !== link.nearest) paired.changed++;
          const oldHit = expected.has([...alternative][0]),
            newHit = expected.has([...other][0]);
          if (!oldHit && newHit) paired.improved++;
          if (oldHit && !newHit) paired.regressed++;
        }
        if (!other.size) agreement.missing++;
        else if (other.size > 1) agreement.multiple++;
        else if (!expected.size) agreement.unknown++;
        else if (expected.has([...other][0])) agreement.hit++;
        else agreement.conflict++;
      }
      const graded = freezeStack(data, [base, { name: 'paired', rows }], first);
      const added = graded.frozen[1].gain;
      const gapGain = graded.score(new Map([...added].filter(([id]) => gaps.has(id))));
      return { targets, novel, linked, same, paired, agreement, gain: graded.score(added), gapGain };
    }
    return {
      outcomes: outcomes(docs),
      baseline: prior.kept.size,
      actions: valid.length,
      meetings: new Set(valid.map((a) => a.meeting)).size,
      gaps: {
        total: blank.length,
        outcomes: outcomes(blank),
        multipleActions: blank.filter(
          (d) => new Set(valid.filter((a) => a.meeting === d.id).map((a) => a.turn)).size >= 2,
        ).length,
      },
      nearest: arm(0),
      two: arm(2),
      three: arm(3),
      withPerson: arm(2, true),
    };
  }
  return { total: docs.length, first: report(true), back: report(false) };
}
