import type { SuggestDb } from '../../src/modules/meeting-notes/scope/suggestRepository.js';
import type { EvolutionInput, EvolutionPath } from '../../src/modules/meeting-notes/scope/evolutionGraph.js';
import { storyLogic } from '../../src/modules/meeting-notes/scope/storyLogic.js';
import { buildStage0 } from '../../src/modules/meeting-notes/runs/staged/stage0.js';
import { quoteMatches } from '../../src/modules/meeting-notes/runs/staged/stage4.js';
import { readEvolution } from './meeting-evolution.js';

type Tension = EvolutionInput['nodes'][number] & { moments: unknown; conflict?: string; evidence?: string };
export async function readLogic(db: SuggestDb, ws: string, ids: string[]) {
  const { nodes, edges } = await readEvolution(db, ws, ids, true);
  if (!ws || !ids.length) return { nodes, edges, tensions: [] };
  const tensions: Tension[] = (
    await db.query(
      `SELECT t.workspace_id::text AS workspace,a.id AS meeting,
 'mn.tension:'||t.id::text AS key,t.moments,t.meta->>'conflict' AS conflict,t.meta->>'evidence' AS evidence,
 to_char(t.computed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
 FROM mn_tensions t JOIN assets a ON a.workspace_id=$1 AND a.id=t.meeting_id::text
 WHERE t.workspace_id=$1 AND a.id=ANY($2::text[]) AND t.source='staged'
 AND a.is_deleted IS NOT TRUE AND a.is_hidden IS NOT TRUE AND a.confidentiality IN ('public','internal')
 AND a.metadata->>'archived' IS DISTINCT FROM 'true' ORDER BY t.id`,
      [ws, ids],
    )
  ).rows;
  return { nodes: [...nodes, ...tensions], edges, tensions };
}

// Both quoted positions must be recoverable. Still only evidence of disagreement at the earlier meeting.
function bilateral(row: Tension, body: string[]) {
  if (row.evidence !== 'stated' || !row.conflict?.trim() || !Array.isArray(row.moments)) return false;
  const voiced = row.moments.filter(
    (m) =>
      m &&
      typeof m.who === 'string' &&
      m.who.trim() &&
      Number.isInteger(m.turn) &&
      body[m.turn - 1] &&
      typeof m.quote === 'string' &&
      typeof m.stance === 'string' &&
      quoteMatches(m.quote, [body[m.turn - 1]]) &&
      quoteMatches(m.stance, [m.quote]),
  );
  return voiced.some((a) =>
    voiced.some(
      (b) => a.turn !== b.turn && a.who.trim() !== b.who.trim() && a.stance.trim() !== b.stance.trim(),
    ),
  );
}

export function logicStudy(input: EvolutionInput, tensions: Tension[]) {
  const logic = storyLogic(input);
  const docs = new Map(input.docs.filter((d) => d.workspace === input.workspace).map((d) => [d.id, d]));
  const verified = new Map(
    tensions.filter((t) => t.workspace === input.workspace && docs.has(t.meeting)).map((t) => [t.key, t]),
  );
  const bodies = new Map<string, string[]>();
  const both = logic.afterDissent.filter((p) => {
    const row = verified.get(p.end);
    if (!row || row.meeting !== p.prior) return false;
    if (!bodies.has(row.meeting))
      bodies.set(
        row.meeting,
        buildStage0({ content: docs.get(row.meeting)!.text }).turns.map((t) =>
          t.text.replace(/<!--[\s\S]*?-->/g, ' '),
        ),
      );
    return bilateral(row, bodies.get(row.meeting)!);
  });
  const count = (paths: EvolutionPath[]) => new Set(paths.map((p) => p.meeting)).size;
  function group(paths: EvolutionPath[]) {
    const kinds: Record<string, number> = {};
    for (const rel of new Set(paths.map((p) => p.relations[0])))
      kinds[rel] = count(paths.filter((p) => p.relations[0] === rel));
    return { paths: paths.length, meetings: count(paths), kinds };
  }
  return {
    total: docs.size,
    basis: group(logic.basis),
    replacements: group(logic.replacements),
    forks: logic.forks.length,
    joins: logic.joins.length,
    afterDissent: { ...group(logic.afterDissent), bilateral: count(both) },
    dependency: group(logic.dependency),
    execution: group(logic.execution),
    assumptions: group(logic.assumptions),
    alternatives: group(logic.alternatives),
  };
}
