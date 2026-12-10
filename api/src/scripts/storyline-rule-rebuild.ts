import 'dotenv/config';
import { parseArgs } from 'node:util';
import { closePool, getClient } from '../db/connection.js';
import { loadRoutingInputs, previewRouting } from '../modules/content-library/storylines/routingInputs.js';
import { prepareAggregation } from '../modules/content-library/storylines/aggregationRepository.js';
import { planSubjectRoutes } from '../modules/content-library/storylines/ruleRouting.js';
import { rebuildRuleStorylines } from '../modules/content-library/storylines/ruleRebuild.js';
import { SIGNAL_TYPES, isCandidateKind, isSignalType } from '../modules/content-library/storylines/signals.js';

async function main() {
  const { values } = parseArgs({ options: {
    workspace: { type: 'string' }, scope: { type: 'string' }, source: { type: 'string' }, 'signal-type': { type: 'string' },
    apply: { type: 'boolean' }, full: { type: 'boolean' },
  } });
  if (!values.workspace) throw new Error('请指定 --workspace <工作区 slug>');
  const source = values.source;
  if (source !== undefined && !isCandidateKind(source)) {
    throw new Error('--source 可选 document、meeting_question、discussion 或 meeting_signal');
  }
  const signalType = values['signal-type'];
  if (signalType !== undefined && (source !== 'meeting_signal' || !isSignalType(signalType))) {
    throw new Error('--signal-type 需配合 --source meeting_signal，可选 ' + SIGNAL_TYPES.join('、'));
  }
  if (values.apply && source !== undefined) throw new Error('--source 仅适用于只读预演；主体指纹需要完整输入');
  if (values.full && !values.apply) throw new Error('--full 需要 --apply');
  const scope = values.scope ?? null;
  const client = await getClient();
  let workspaceId: string;
  let discard = true;
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const result = await client.query('SELECT id FROM workspaces WHERE slug=$1', [values.workspace]);
    if (!result.rowCount) throw new Error('工作区不存在');
    workspaceId = result.rows[0].id;
    if (!values.apply) {
      await client.query("SELECT set_config('app.workspace_id',$1,true)", [workspaceId]);
      // 只读预演不受工作区开关限制：开关还没打开时也能先看各信号类型的量
      const { rules, candidates, gate } = await loadRoutingInputs(client, workspaceId, scope, source ? [source] : undefined, undefined,
        source === 'meeting_signal' ? { signalTypes: signalType ? [signalType] : SIGNAL_TYPES } : {});
      const { changed } = planSubjectRoutes(rules, candidates);
      const summary = previewRouting(rules, candidates, changed);
      const { summary: aggregation } = await prepareAggregation(
        client, workspaceId, scope, { rules, candidates }, changed.flatMap(subject => subject.lines),
      );
      await client.query('COMMIT');
      discard = false;
      console.log(JSON.stringify({ preview: true, workspace: values.workspace, scope, ...summary, aggregation, gate: { enabled: gate.enabled, kept: gate.kept, excluded: gate.excluded.length } }));
      return;
    }
    await client.query('COMMIT');
    discard = false;
  } finally {
    client.release(discard);
  }
  const summary = await rebuildRuleStorylines(workspaceId, scope, values.full);
  console.log(JSON.stringify({ preview: false, workspace: values.workspace, scope, ...summary }));
}
main().finally(closePool).catch(error => { console.error(error.message); process.exitCode = 1; });
