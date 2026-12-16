import {
  stageParticipation,
  type Statement,
  type Sample,
} from '../../src/modules/meeting-notes/scope/stageParticipation.js';
import type { SuggestDb } from '../../src/modules/meeting-notes/scope/suggestRepository.js';
import { freezeStack, type Proposal } from './meeting-stack.js';
export async function readParticipation(
  db: SuggestDb,
  workspace: string,
  ids: string[],
): Promise<Statement[]> {
  if (!workspace || !ids.length) return [];
  const result = await db.query(
    `WITH items AS (
 SELECT d.meeting_id::text AS meeting,d.id,'decision' AS kind,d.anchor_turns,d.metadata->>'quote' AS quote,greatest(d.created_at,d.updated_at) AS written
 FROM mn_decisions d WHERE d.workspace_id=$1 AND d.meeting_id::text=ANY($2::text[]) AND d.source='staged'
 AND d.is_current AND d.superseded_by_id IS NULL AND d.node_status='active' AND d.retracted_at IS NULL AND d.confidentiality IN ('public','internal')
 AND d.metadata->>'origin' IS DISTINCT FROM 'summary' AND NOT(coalesce(d.metadata,'{}'::jsonb) ? 'summaryConflict')
 UNION ALL
 SELECT c.meeting_id::text,c.id,'commitment',c.anchor_turns,c.evidence_refs->0->>'quote',greatest(c.created_at,c.updated_at)
 FROM mn_commitments c WHERE c.workspace_id=$1 AND c.meeting_id::text=ANY($2::text[]) AND c.source='staged'
 AND c.node_status='active' AND c.retracted_at IS NULL AND c.confidentiality IN ('public','internal')
 AND c.evidence_refs->0->>'source' IS NULL AND NOT coalesce(c.evidence_refs,'[]'::jsonb) @> '[{"source":"summary_conflict"}]'::jsonb
 UNION ALL
 SELECT k.meeting_id::text,k.id,'claim',k.anchor_turns,k.quote,greatest(k.created_at,k.updated_at)
 FROM mn_claims k WHERE k.workspace_id=$1 AND k.meeting_id::text=ANY($2::text[]) AND k.source='staged'
 AND k.origin IS DISTINCT FROM 'summary' AND k.summary_conflict IS NULL
 )
 SELECT $1::text AS workspace,i.meeting,'mn.'||i.kind||':'||i.id::text AS key,i.kind,i.anchor_turns AS turns,i.quote,
 to_char(i.written AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
 FROM items i JOIN assets a ON a.workspace_id=$1 AND a.id=i.meeting
 WHERE a.is_hidden IS NOT TRUE AND a.is_deleted IS NOT TRUE AND a.confidentiality IN ('public','internal')
 AND a.metadata->>'archived' IS DISTINCT FROM 'true' AND i.quote IS NOT NULL ORDER BY i.meeting,i.id`,
    [workspace, ids],
  );
  return result.rows;
}
export async function participationStudy(
  input: Sample & { refs: Parameters<typeof freezeStack>[0]['refs'] },
  base: Record<'first' | 'back', Proposal[]>,
  encode: Parameters<typeof stageParticipation>[1],
) {
  const r = await stageParticipation(input, encode);
  function report(k: 'first' | 'back') {
    const { paired, rows } = r[k];
    // Upper bound with an oracle choosing among the same visible alternatives.
    // Use the held-out labels only after every prediction has been frozen.
    const { kept, docs, refs, active } = freezeStack(
      { ...input, roots: new Set<string>() },
      [{ name: 'baseline', rows: base[k] }],
      k === 'first',
    );
    const options = new Map(rows.map((r) => [r.meeting, r.candidates]));
    const opportunity = {
      baseline: kept.size,
      possible: kept.size,
      supported: 0,
      conflict: 0,
      unknown: 0,
      novelOnly: 0,
      noTrigger: 0,
      noCandidate: 0,
    };
    for (const id of docs.keys()) {
      if (kept.has(id)) continue;
      const proposals = options.get(id);
      if (!proposals) {
        opportunity.noTrigger++;
        continue;
      }
      const known = proposals.flatMap((p) =>
        'scope' in p && active.has(p.scope) ? [active.get(p.scope)!] : [],
      );
      const novel = proposals.filter((p) => !('scope' in p));
      if (!known.length && !novel.length) {
        opportunity.noCandidate++;
        continue;
      }
      opportunity.possible++;
      const actual = refs.filter((r) => r.meetingId === id);
      if (known.some((s) => actual.some((a) => a.scopeId === s.id))) opportunity.supported++;
      else if (!known.length) opportunity.novelOnly++;
      else if (novel.length || known.some((s) => !actual.some((a) => a.kind === s.kind)))
        opportunity.unknown++;
      else opportunity.conflict++;
    }
    const method = (name: Exclude<keyof (typeof rows)[number], 'meeting' | 'training' | 'candidates'>) => {
      const attempts = rows.flatMap((x) => x[name] ?? []);
      const f = freezeStack(
        { ...input, roots: new Set<string>() },
        [
          { name: 'baseline', rows: base[k] },
          { name, rows: attempts },
        ],
        k === 'first',
      );
      const g = f.score(f.frozen[1].gain);
      return {
        n: attempts.length,
        total: f.kept.size,
        gain: { covered: g.covered, project: g.project, client: g.client },
      };
    };
    return {
      paired,
      opportunity,
      withTraining: rows.filter((x) => x.training >= 2).length,
      focus: method('focus'),
      strong: method('strong'),
      other: method('other'),
      leading: method('leading'),
      direct: method('direct'),
      reported: method('reported'),
      active: method('active'),
      background: method('background'),
      repeated: method('repeated'),
      stage: method('stage'),
      agreement: method('agreement'),
    };
  }
  return {
    total: input.docs.filter((d) => d.workspace === input.workspace).length,
    focus: r.focus,
    focusTest: r.focusTest,
    projectTest: r.projectTest,
    first: report('first'),
    back: report('back'),
  };
}
