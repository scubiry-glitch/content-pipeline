import cron from 'node-cron';
import { withWorkspaceTx } from '../../../kernel/workspace/index.js';
import { routerLlm } from '../model/provider.js';
import type { StorylineQueryClient } from '../storylines/repository.js';
import type { LLMAdapter } from '../types.js';
import { discussionPage, healAsset, selfHealEnabled } from './repository.js';

/** Scan past terminal and protected nodes so they do not starve later pages. */
export async function runSelfHealPass(db: StorylineQueryClient, provider: LLMAdapter = routerLlm) {
  const tenants = await db.query(`SELECT id, settings->'contentLibraryModelJobs'->'self_heal' AS policy FROM workspaces
    WHERE settings->'contentLibraryModelJobs'->'self_heal'->'enabled'='true'::jsonb ORDER BY id`);
  const totals = { workspaces: 0, changed: 0, llmCalls: 0, errors: 0 };
  for (const { id, policy } of tenants.rows) {
    if (!selfHealEnabled(policy)) continue;
    totals.workspaces++;
    let after = '';
    let changed = 0;
    try {
      scan: while (changed < 20) {
        const ids = await withWorkspaceTx(id, tx => discussionPage(tx, id, after));
        if (!ids.length) break;
        for (const nodeId of ids) {
          after = nodeId;
          try {
            const result = await healAsset(id, nodeId, provider);
            if (!result) continue;
            totals.llmCalls += result.llmCalls;
            if (result.write) { changed++; totals.changed++; }
            if (changed >= 20 || result.status === 'limited' || result.status === 'disabled') break scan;
          } catch { totals.errors++; }
        }
      }
    } catch { totals.errors++; }
  }
  return totals;
}

export function startSelfHealScheduler(db: StorylineQueryClient) {
  let running = false;
  return cron.schedule('35 */6 * * *', async () => {
    if (running) return;
    running = true;
    try {
      const result = await runSelfHealPass(db);
      if (result.workspaces) console.info('[content-library] discussion self-heal', result);
    } catch (error) {
      console.warn('[content-library] discussion self-heal failed', (error as Error).message);
    } finally {
      running = false;
    }
  });
}
