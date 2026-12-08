import cron from 'node-cron';
import { withWorkspaceTx } from '../../../kernel/workspace/index.js';
import type { StorylineQueryClient } from '../storylines/repository.js';
import { loadRoutingInputs } from '../storylines/routingInputs.js';
import type { LLMAdapter } from '../types.js';
import { analyzeWorkspaceDiscussion } from './repository.js';

export async function runDiscussionPass(db: StorylineQueryClient, provider?: LLMAdapter) {
  const workspaces =
    await db.query(`SELECT id,settings->'contentLibraryModelJobs'->'discussion_analysis' AS policy FROM workspaces
    WHERE settings->'contentLibraryModelJobs'->'discussion_analysis'->'enabled'='true'::jsonb ORDER BY id`);
  const totals = { workspaces: 0, calls: 0, errors: 0 };
  for (const { id: ws, policy } of workspaces.rows) {
    if (!Number.isSafeInteger(policy?.dailyLimit) || policy.dailyLimit <= 0 || policy.dailyLimit > 2147483647)
      continue;
    totals.workspaces++;
    try {
      const nodes = await withWorkspaceTx(ws, async (c) => {
        await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
        return (await loadRoutingInputs(c, ws, null, ['discussion'])).candidates.filter(
          (n) => n.pinned || n.signalTier === 'high',
        );
      });
      for (const node of nodes) {
        const result = await analyzeWorkspaceDiscussion(
          { workspaceId: ws, scopeId: null, id: node.id },
          'scheduled',
          provider,
          (count) => { totals.calls += count; },
        );
        if (!result) continue;
        if (result.jobStatus === 'failed') totals.errors++;
        if (result.jobStatus === 'limited' || result.jobStatus === 'disabled') break;
      }
    } catch {
      totals.errors++;
    }
  }
  return totals;
}
export function startDiscussionAnalysisScheduler(db: StorylineQueryClient) {
  let running = false;
  return cron.schedule('45 */6 * * *', async () => {
    if (running) return;
    running = true;
    try {
      const r = await runDiscussionPass(db);
      if (r.workspaces) console.info('[content-library] discussion analysis', r);
    } catch (e) {
      console.warn('[content-library] discussion analysis failed', e instanceof Error ? e.message : e);
    } finally {
      running = false;
    }
  });
}
