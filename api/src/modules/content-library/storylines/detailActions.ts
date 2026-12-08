import { loadRoutingInputs } from './routingInputs.js';
import { planSubjectRoutes, type RoutingCandidate } from './ruleRouting.js';
import { prepareAggregation } from './aggregationRepository.js';
import { editorialReady, readConfirmedGoal } from './editorial.js';
import type { StorylineQueryClient } from './repository.js';
type Decision =
  | { text: string; revision: number; actor: string }
  | { kind: RoutingCandidate['kind']; id: string; included: boolean };

export async function editStoryline(
  db: StorylineQueryClient,
  ws: string,
  scope: string | null,
  key: string,
  edit: Decision,
) {
  if (!(await editorialReady(db)))
    throw Object.assign(new Error('当前库尚未启用故事线编辑'), { statusCode: 409 });
  if (
    scope &&
    !(await db.query('SELECT 1 FROM mn_scopes WHERE workspace_id=$1 AND id=$2 FOR SHARE', [ws, scope])).rows
      .length
  )
    return undefined;
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
    JSON.stringify(['storyline-rules', ws, scope]),
  ]);
  const inputs = await loadRoutingInputs(db, ws, scope);
  const matched = planSubjectRoutes(inputs.rules, inputs.candidates).changed.flatMap((s) => s.lines);
  const { view } = await prepareAggregation(db, ws, scope, inputs, matched);
  const line = view.lines.find((l) => l.key === key);
  if (!line) return undefined;
  if ('text' in edit) {
    const old = await readConfirmedGoal(db, ws, scope, key);
    if (old?.text === edit.text) return old;
    if ((old?.revision ?? 0) !== edit.revision)
      throw Object.assign(new Error('目标已变更，请刷新后核对'), { statusCode: 409 });
    return (
      await db.query(
        `INSERT INTO content_storyline_confirmed_goals(workspace_id,scope_id,line_key,goal,revision,confirmed_by)
      VALUES ($1,$2,$3,$4,1,$5) ON CONFLICT(workspace_id,scope_id,line_key) DO UPDATE SET goal=EXCLUDED.goal,
      revision=content_storyline_confirmed_goals.revision+1,confirmed_by=EXCLUDED.confirmed_by,confirmed_at=now()
      RETURNING goal AS text,revision,confirmed_at AS "confirmedAt"`,
        [ws, scope, key, edit.text, edit.actor],
      )
    ).rows[0];
  }
  if (!inputs.candidates.some((n) => n.id === edit.id && n.kind === edit.kind)) return undefined;
  const present = line.members.some((m) => m.kind === edit.kind && m.id === edit.id);
  if (!present && !edit.included) {
    const prior = await db.query(
      `SELECT included FROM content_storyline_member_decisions WHERE workspace_id=$1 AND scope_id IS NOT DISTINCT FROM $2::uuid
      AND line_key=$3 AND source_kind=$4 AND source_id=$5`,
      [ws, scope, key, edit.kind, edit.id],
    );
    return prior.rows[0]?.included === false ? edit : undefined;
  }
  await db.query(
    `INSERT INTO content_storyline_member_decisions(workspace_id,scope_id,line_key,source_kind,source_id,included)
    VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT(workspace_id,scope_id,line_key,source_kind,source_id) DO UPDATE SET included=EXCLUDED.included
    WHERE content_storyline_member_decisions.included<>EXCLUDED.included`,
    [ws, scope, key, edit.kind, edit.id, edit.included],
  );
  return edit;
}
