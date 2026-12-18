import type { StorylineQueryClient } from './repository.js';
import { prepareAggregation } from './aggregationRepository.js';
import { loadRoutingInputs } from './routingInputs.js';
import { planSubjectRoutes } from './ruleRouting.js';

// 仅由会议完成和夜间任务在工作区事务中调用。策略及范围从锁定的工作区取得。
export async function recordStorylineGrowth(db: StorylineQueryClient, ws: string, meetingId?: string) {
  const row = (
    await db.query(
      `SELECT settings->'storylineAutomation' AS policy,
        coalesce(settings,'{}'::jsonb) ? 'storylineAutomation' AS configured,
        to_regclass('cl_storyline_growth_events') IS NOT NULL AS installed
       FROM workspaces WHERE id=$1 FOR SHARE`,
      [ws],
    )
  ).rows[0];
  const policy = row?.policy;
  if (!row?.installed || (row.configured && policy?.growth !== true) || policy?.paused === true) return 0;
  const limited = Object.hasOwn(policy ?? {}, 'pilotScopeId');
  const scope = limited ? policy.pilotScopeId : null;
  if (limited && (typeof scope !== 'string' || !scope)) return 0;
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended('line-growth:'||$1::text,0))", [ws]);
  if (limited) {
    const { pilotMeetings } = await import('../../meeting-notes/index.js');
    const allowed = await pilotMeetings(db, ws, scope);
    if (!allowed.length || (meetingId && !allowed.includes(meetingId))) return 0;
  }
  const inputs = await loadRoutingInputs(db, ws, scope, ['meeting_question', 'meeting_signal']);
  if (!inputs.growth) return 0;
  const routes = planSubjectRoutes(inputs.rules, inputs.candidates).changed.flatMap((s) => s.lines);
  const { growthChanges } = await prepareAggregation(db, ws, scope, inputs, routes);
  if (!growthChanges.length) return 0;
  await db.query(
    `INSERT INTO cl_storyline_growth_events
 (workspace_id,scope_id,meeting_id,position,active,assignments,reason)
 SELECT $1,$2,x.meeting,x.pos,x.active,x.assignments,x.reason
 FROM jsonb_to_recordset($3::jsonb) AS x(meeting text,pos bigint,active boolean,assignments jsonb,reason text)`,
    [ws, scope, JSON.stringify(growthChanges.map((e) => ({ ...e, pos: e.position })))],
  );
  return growthChanges.length;
}
