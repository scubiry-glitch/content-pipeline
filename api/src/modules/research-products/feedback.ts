import { buildViewMeta } from '../../kernel/contracts/index.js';
import { fail, type Topic } from './contracts.js';
import { getRun, type DB } from './store.js';

export async function recordFeedback(db: DB, ws: string, id: string, key: string,
  action: 'watch'|'dismiss'|'study', actor: string) {
  const run = await getRun(db,ws,id,true);
  if (run.kind !== 'topics' || run.state !== 'ready') fail(409,'仅可处置已完成的选题');
  const topic = run.result.topics?.find((t:Topic)=>t.key===key) as Topic | undefined;
  if (!topic) fail(404,'选题不存在');
  const previous = run.decisions.filter(d=>d.stage==='topic' && d.key===key).at(-1);
  const item = previous?.action===action ? previous :
    {stage:'topic',key,action,actor,at:new Date().toISOString()};
  if (item!==previous) await db.query(
    'UPDATE research_runs SET decisions=decisions||$3::jsonb WHERE workspace_id=$1 AND id=$2',
    [ws,id,JSON.stringify([item])]);
  return { action, meta:buildViewMeta([{ updated_at:item.at }]) };
}
