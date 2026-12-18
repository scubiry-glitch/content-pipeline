import { withWorkspaceTx } from '../../kernel/workspace/index.js';
import type { DatabaseAdapter } from './types.js';

type MeetingRun = { scope: { kind: string; id?: string | null } };

// 独立于分组建议及其按会议去重窗口。重投由生长日志按当前可见来源做幂等核对。
export function registerMeetingGrowth(
  bus: { subscribe(event: string, fn: (payload: any) => Promise<void>): unknown },
  db: DatabaseAdapter,
  getRun: (id: string) => Promise<MeetingRun | null | undefined>,
  deps: { tx?: DatabaseAdapter['withWorkspace']; logError(err: unknown, message: string): void },
) {
  bus.subscribe('mn.run.completed', async (payload) => {
    if (typeof payload?.runId !== 'string' || !payload.runId) return;
    try {
      const run = await getRun(payload.runId);
      if (run?.scope.kind !== 'meeting' || !run.scope.id) return;
      const meeting = run.scope.id;
      const { rows } = await db.query(
        `SELECT DISTINCT v.workspace_id::text AS ws,
          CASE WHEN coalesce(w.settings,'{}'::jsonb) ? 'storylineAutomation'
            THEN w.settings#>'{storylineAutomation,growth}' ELSE 'true'::jsonb END AS enabled
         FROM v_mn_meeting v JOIN workspaces w ON w.id=v.workspace_id WHERE v.id=$1`,
        [meeting],
      );
      if (rows.length !== 1 || rows[0].enabled !== true) return;
      const ws = rows[0].ws;
      const { recordStorylineGrowth } = await import('../content-library/index.js');
      const tx = deps.tx ?? withWorkspaceTx;
      await tx(ws, (client) => recordStorylineGrowth(client, ws, meeting));
    } catch (err) {
      deps.logError(err, '[storyline-growth] 会议完成后生长失败，夜间按当前证据补偿');
    }
  });
}
